// Live ChatGPT / OpenAI Codex subscription usage and rate-limit windows.
// Queries https://chatgpt.com/backend-api/wham/usage using the user's OAuth
// session (Free monthly limit, Plus/Pro 5-hour & weekly windows, plus credits)
// and also records x-codex-* headers observed on /codex/responses as a fallback.
import {
  OPENAI_CODEX_ORIGINATOR,
  OpenAICodexAuthError,
  codexUserAgent,
  getCodexSession,
  invalidateCodexAccessToken,
  type CodexSession,
} from './openaiCodexAuth.js'

export const OPENAI_CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'

export interface CodexUsageWindow {
  id: string
  label: string
  used_percent: number
  remaining_percent: number
  window_seconds?: number
  reset_at?: number
  reset_after_seconds?: number
  limit_reached?: boolean
}

export interface CodexCreditsInfo {
  has_credits: boolean
  unlimited: boolean
  balance?: string
}

export interface CodexUsageSnapshot {
  plan_type?: string
  email?: string
  allowed: boolean
  limit_reached: boolean
  windows: CodexUsageWindow[]
  credits?: CodexCreditsInfo
  fetched_at: string
}

const headerFallbackSnapshots = new Map<string, CodexUsageSnapshot>()

/** Test hook. */
export function clearCodexUsageCache(): void {
  headerFallbackSnapshots.clear()
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function clampPercent(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)))
}

/** Human-readable window label derived from window duration in seconds. */
export function formatCodexWindowLabel(windowSeconds: number | undefined, fallback = 'Usage limit'): string {
  if (!windowSeconds || !Number.isFinite(windowSeconds) || windowSeconds <= 0) return fallback
  const hours = windowSeconds / 3600
  const days = windowSeconds / 86_400
  if (days >= 27) return 'Monthly limit'
  if (Math.abs(days - 7) <= 0.5) return 'Weekly limit'
  if (Math.abs(days - 1) <= 0.1) return 'Daily limit'
  if (days > 1.5) return `${Math.round(days)}-day limit`
  if (hours >= 1) {
    const rounded = Math.round(hours)
    return `${rounded}-hour limit`
  }
  const minutes = Math.max(1, Math.round(windowSeconds / 60))
  return `${minutes}-minute limit`
}

function parseWindow(
  raw: Record<string, unknown> | null,
  id: string,
  fallbackLabel: string,
  nowSec: number,
  prefixLabel?: string,
): CodexUsageWindow | null {
  if (!raw) return null
  const used = asNumber(raw.used_percent)
  if (used === undefined) return null
  const windowSeconds =
    asNumber(raw.limit_window_seconds) ??
    (asNumber(raw.window_minutes) !== undefined ? asNumber(raw.window_minutes)! * 60 : undefined)
  const resetAfter = asNumber(raw.reset_after_seconds)
  const resetAt =
    asNumber(raw.reset_at) ??
    asNumber(raw.resets_at) ??
    (resetAfter !== undefined ? Math.round(nowSec + resetAfter) : undefined)
  const clampedUsed = clampPercent(used)
  const baseLabel = formatCodexWindowLabel(windowSeconds, fallbackLabel)
  const label = prefixLabel ? `${prefixLabel} (${baseLabel.replace(/ limit$/i, '')})` : baseLabel
  return {
    id,
    label,
    used_percent: clampedUsed,
    remaining_percent: clampPercent(100 - clampedUsed),
    ...(windowSeconds !== undefined ? { window_seconds: Math.round(windowSeconds) } : {}),
    ...(resetAt !== undefined ? { reset_at: Math.round(resetAt) } : {}),
    ...(resetAfter !== undefined ? { reset_after_seconds: Math.round(resetAfter) } : {}),
    ...(clampedUsed >= 100 ? { limit_reached: true } : {}),
  }
}

/** Parse the JSON payload returned by `GET https://chatgpt.com/backend-api/wham/usage`. */
export function parseCodexUsageResponse(
  body: Record<string, unknown>,
  fallback: { planType?: string; email?: string } = {},
  nowMs = Date.now(),
): CodexUsageSnapshot {
  const nowSec = Math.floor(nowMs / 1000)
  const rateLimit = asRecord(body.rate_limit)
  const planType =
    (typeof body.plan_type === 'string' && body.plan_type.trim().toLowerCase()) ||
    fallback.planType
  const email =
    (typeof body.email === 'string' && body.email.trim()) ||
    fallback.email

  const windows: CodexUsageWindow[] = []
  const primary = parseWindow(asRecord(rateLimit?.primary_window), 'primary', 'Primary limit', nowSec)
  if (primary) windows.push(primary)
  const secondary = parseWindow(asRecord(rateLimit?.secondary_window), 'secondary', 'Secondary limit', nowSec)
  if (secondary) windows.push(secondary)

  // Include any additional plan/model-specific windows if reported.
  if (Array.isArray(body.additional_rate_limits)) {
    for (let index = 0; index < body.additional_rate_limits.length; index++) {
      const entry = asRecord(body.additional_rate_limits[index])
      if (!entry) continue
      const limitName = typeof entry.limit_name === 'string' && entry.limit_name.trim() ? entry.limit_name.trim() : undefined
      const nestedLimit = asRecord(entry.rate_limit)
      const extraPrimary = parseWindow(
        asRecord(nestedLimit?.primary_window),
        `additional_${index}_primary`,
        limitName || 'Additional limit',
        nowSec,
        limitName,
      )
      if (extraPrimary) windows.push(extraPrimary)
      const extraSecondary = parseWindow(
        asRecord(nestedLimit?.secondary_window),
        `additional_${index}_secondary`,
        limitName || 'Additional limit',
        nowSec,
        limitName,
      )
      if (extraSecondary) windows.push(extraSecondary)
    }
  }

  let credits: CodexCreditsInfo | undefined
  const rawCredits = asRecord(body.credits)
  if (rawCredits) {
    const hasCredits = rawCredits.has_credits === true
    const unlimited = rawCredits.unlimited === true
    const balance =
      typeof rawCredits.balance === 'string' && rawCredits.balance.trim()
        ? rawCredits.balance.trim()
        : typeof rawCredits.balance === 'number' && Number.isFinite(rawCredits.balance)
          ? String(rawCredits.balance)
          : undefined
    if (hasCredits || unlimited || balance !== undefined) {
      credits = { has_credits: hasCredits, unlimited, ...(balance !== undefined ? { balance } : {}) }
    }
  }

  const allowed = rateLimit?.allowed !== false
  const limitReached = rateLimit?.limit_reached === true || windows.some((w) => w.used_percent >= 100)

  return {
    ...(planType ? { plan_type: planType } : {}),
    ...(email ? { email } : {}),
    allowed,
    limit_reached: limitReached,
    windows,
    ...(credits ? { credits } : {}),
    fetched_at: new Date(nowMs).toISOString(),
  }
}

/** Capture live `x-codex-*` rate-limit headers from `/codex/responses` as a fallback cache. */
export function rememberCodexUsageFromHeaders(
  session: Pick<CodexSession, 'accountId' | 'email' | 'planType'>,
  headers: Headers,
  nowMs = Date.now(),
): CodexUsageSnapshot | null {
  const nowSec = Math.floor(nowMs / 1000)
  const primaryUsed = asNumber(headers.get('x-codex-primary-used-percent'))
  const secondaryUsed = asNumber(headers.get('x-codex-secondary-used-percent'))
  if (primaryUsed === undefined && secondaryUsed === undefined) return null

  const windows: CodexUsageWindow[] = []
  if (primaryUsed !== undefined) {
    const win = parseWindow(
      {
        used_percent: primaryUsed,
        window_minutes: asNumber(headers.get('x-codex-primary-window-minutes')),
        reset_at: asNumber(headers.get('x-codex-primary-reset-at')),
        reset_after_seconds: asNumber(headers.get('x-codex-primary-reset-after-seconds')),
      },
      'primary',
      'Primary limit',
      nowSec,
    )
    if (win) windows.push(win)
  }
  if (secondaryUsed !== undefined) {
    const win = parseWindow(
      {
        used_percent: secondaryUsed,
        window_minutes: asNumber(headers.get('x-codex-secondary-window-minutes')),
        reset_at: asNumber(headers.get('x-codex-secondary-reset-at')),
        reset_after_seconds: asNumber(headers.get('x-codex-secondary-reset-after-seconds')),
      },
      'secondary',
      'Secondary limit',
      nowSec,
    )
    if (win) windows.push(win)
  }

  const hasCreditsHeader = headers.get('x-codex-credits-has-credits')
  const unlimitedHeader = headers.get('x-codex-credits-unlimited')
  const balanceHeader = headers.get('x-codex-credits-balance')?.trim()
  const credits: CodexCreditsInfo | undefined =
    hasCreditsHeader === 'true' || unlimitedHeader === 'true' || balanceHeader
      ? {
          has_credits: hasCreditsHeader === 'true',
          unlimited: unlimitedHeader === 'true',
          ...(balanceHeader ? { balance: balanceHeader } : {}),
        }
      : undefined

  const snapshot: CodexUsageSnapshot = {
    ...(session.planType ? { plan_type: session.planType } : {}),
    ...(session.email ? { email: session.email } : {}),
    allowed: !windows.some((w) => w.used_percent >= 100),
    limit_reached: windows.some((w) => w.used_percent >= 100),
    windows,
    ...(credits ? { credits } : {}),
    fetched_at: new Date(nowMs).toISOString(),
  }

  const key = session.accountId || session.email || 'default'
  headerFallbackSnapshots.set(key, snapshot)
  return snapshot
}

/**
 * Fetch live remaining ChatGPT Codex usage windows from `GET /backend-api/wham/usage`.
 * Automatically refreshes once on 401 and falls back to recently observed
 * `x-codex-*` response headers if the usage endpoint is transiently unavailable.
 */
export async function fetchOpenAICodexUsage(rawCredential: string): Promise<CodexUsageSnapshot> {
  let refreshedOnce = false
  let lastError: Error | null = null
  let lastSession: CodexSession | null = null

  for (let attempt = 0; attempt < 2; attempt++) {
    const session = await getCodexSession(rawCredential, { forceRefresh: refreshedOnce })
    lastSession = session
    const headers: Record<string, string> = {
      Authorization: `Bearer ${session.accessToken}`,
      Accept: 'application/json',
      originator: OPENAI_CODEX_ORIGINATOR,
      'User-Agent': codexUserAgent(),
    }
    if (session.accountId) headers['chatgpt-account-id'] = session.accountId

    let response: Response
    try {
      response = await fetch(OPENAI_CODEX_USAGE_URL, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(15_000),
      })
    } catch (exc) {
      lastError = new Error(`Could not reach OpenAI to check Codex usage: ${exc instanceof Error ? exc.message : exc}`)
      break
    }

    if (response.status === 401 && !refreshedOnce) {
      refreshedOnce = true
      invalidateCodexAccessToken(rawCredential)
      continue
    }
    if (response.status === 401 || response.status === 403) {
      if (response.status === 401) invalidateCodexAccessToken(rawCredential)
      throw new OpenAICodexAuthError('OpenAI rejected the Codex sign-in while checking usage. Sign in again in Settings.')
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 240)
      lastError = new Error(`Could not load OpenAI Codex usage (${response.status}): ${detail || 'Request failed'}`)
      break
    }

    const body = (await response.json()) as Record<string, unknown>
    return parseCodexUsageResponse(body, { planType: session.planType, email: session.email })
  }

  const fallbackKey = lastSession?.accountId || lastSession?.email || 'default'
  const fallback = headerFallbackSnapshots.get(fallbackKey)
  if (fallback) return fallback
  throw lastError ?? new Error('Could not load OpenAI Codex usage.')
}
