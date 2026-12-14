// OpenAI Codex / ChatGPT subscription OAuth (authorization code + PKCE),
// JWT claim decoding (account ID, email, ChatGPT plan tier), and token
// refresh with rotation tracking.
//
// Uses the public Codex OAuth client directly over HTTP — no Codex CLI
// installation is required. Electron owns the PKCE verifier, state, loopback
// callback listener (http://localhost:1455/auth/callback), and encrypted
// credential storage; this module owns the OpenAI OAuth protocol.

export const OPENAI_CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
export const OPENAI_CODEX_REDIRECT_URI = 'http://localhost:1455/auth/callback'
export const OPENAI_CODEX_SCOPES = ['openid', 'profile', 'email', 'offline_access'] as const
export const OPENAI_CODEX_ORIGINATOR = 'codex_cli_rs'
export const OPENAI_CODEX_API_BASE = 'https://chatgpt.com/backend-api/codex'

const AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize'
const TOKEN_URL = 'https://auth.openai.com/oauth/token'
const OPENAI_AUTH_CLAIM = 'https://api.openai.com/auth'
const OPENAI_PROFILE_CLAIM = 'https://api.openai.com/profile'
const TOKEN_REFRESH_BUFFER_MS = 120_000

export function codexClientVersion(): string {
  return process.env.ORBIT_CODEX_CLIENT_VERSION?.trim() || '0.177.4'
}

export function codexUserAgent(version = codexClientVersion()): string {
  return `${OPENAI_CODEX_ORIGINATOR}/${version} (${process.platform}; ${process.arch})`
}

/** Authentication problems carry "(401)" so PlannerProviderError classifies them as auth. */
export class OpenAICodexAuthError extends Error {
  constructor(message: string) {
    super(`Authentication failed (401): ${message}`)
    this.name = 'OpenAICodexAuthError'
  }
}

export interface CodexCredentialBundle {
  refresh_token: string
  access_token?: string
  expires_at?: number
  account_id?: string
  email?: string
  plan_type?: string
}

export interface CodexSession {
  accessToken: string
  refreshToken: string
  expiresAt: number
  accountId?: string
  email?: string
  planType?: string
  /** True when an in-process refresh rotated the token relative to what Electron sent. */
  rotated: boolean
}

export function buildCodexAuthorizeUrl(params: {
  codeChallenge: string
  state: string
  redirectUri?: string
}): string {
  const url = new URL(AUTHORIZE_URL)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', OPENAI_CODEX_CLIENT_ID)
  url.searchParams.set('redirect_uri', params.redirectUri ?? OPENAI_CODEX_REDIRECT_URI)
  url.searchParams.set('scope', OPENAI_CODEX_SCOPES.join(' '))
  url.searchParams.set('code_challenge', params.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', params.state)
  url.searchParams.set('id_token_add_organizations', 'true')
  url.searchParams.set('codex_cli_simplified_flow', 'true')
  url.searchParams.set('originator', OPENAI_CODEX_ORIGINATOR)
  return url.toString()
}

/** Decode the middle JSON payload of a JWT without throwing on malformed input. */
export function decodeJwtPayload(token: string | undefined): Record<string, unknown> | null {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const json = Buffer.from(padded, 'base64').toString('utf8')
    const parsed = JSON.parse(json) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function stringField(record: Record<string, unknown> | null | undefined, key: string): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function recordField(record: Record<string, unknown> | null | undefined, key: string): Record<string, unknown> | null {
  const value = record?.[key]
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Extract ChatGPT account ID, subscription plan tier, email, and access token expiry from OAuth JWTs. */
export function extractCodexClaims(tokens: { accessToken?: string; idToken?: string }): {
  accountId?: string
  planType?: string
  email?: string
  expiresAt?: number
} {
  const idPayload = decodeJwtPayload(tokens.idToken)
  const accessPayload = decodeJwtPayload(tokens.accessToken)

  const idAuth = recordField(idPayload, OPENAI_AUTH_CLAIM)
  const accessAuth = recordField(accessPayload, OPENAI_AUTH_CLAIM)
  const idProfile = recordField(idPayload, OPENAI_PROFILE_CLAIM)
  const accessProfile = recordField(accessPayload, OPENAI_PROFILE_CLAIM)

  let accountId =
    stringField(accessAuth, 'chatgpt_account_id') ??
    stringField(idAuth, 'chatgpt_account_id') ??
    stringField(accessPayload, 'chatgpt_account_id') ??
    stringField(idPayload, 'chatgpt_account_id')

  if (!accountId) {
    const orgs = (accessAuth?.organizations ?? idAuth?.organizations) as unknown
    if (Array.isArray(orgs)) {
      const preferred =
        orgs.find((org) => org && typeof org === 'object' && (org as Record<string, unknown>).is_default === true) ??
        orgs[0]
      if (preferred && typeof preferred === 'object') {
        accountId = stringField(preferred as Record<string, unknown>, 'id')
      }
    }
  }

  const rawPlan =
    stringField(accessAuth, 'chatgpt_plan_type') ??
    stringField(idAuth, 'chatgpt_plan_type') ??
    stringField(accessPayload, 'chatgpt_plan_type') ??
    stringField(idPayload, 'chatgpt_plan_type')
  const planType = rawPlan?.toLowerCase()

  const email =
    stringField(idPayload, 'email') ??
    stringField(idProfile, 'email') ??
    stringField(accessPayload, 'email') ??
    stringField(accessProfile, 'email')

  const exp = typeof accessPayload?.exp === 'number' && Number.isFinite(accessPayload.exp)
    ? accessPayload.exp * 1000
    : undefined

  return { accountId, planType, email, expiresAt: exp }
}

export function formatCodexPlanLabel(planType: string | undefined): string | undefined {
  if (!planType) return undefined
  const norm = planType.trim().toLowerCase()
  if (!norm) return undefined
  const known: Record<string, string> = {
    free: 'Free',
    go: 'Go',
    plus: 'Plus',
    pro: 'Pro',
    team: 'Team',
    business: 'Business',
    enterprise: 'Enterprise',
    edu: 'Edu',
  }
  return known[norm] ?? norm.charAt(0).toUpperCase() + norm.slice(1)
}

export function serializeCodexCredential(bundle: CodexCredentialBundle): string {
  const clean: CodexCredentialBundle = { refresh_token: bundle.refresh_token }
  if (bundle.access_token) clean.access_token = bundle.access_token
  if (typeof bundle.expires_at === 'number' && Number.isFinite(bundle.expires_at)) clean.expires_at = bundle.expires_at
  if (bundle.account_id) clean.account_id = bundle.account_id
  if (bundle.email) clean.email = bundle.email
  if (bundle.plan_type) clean.plan_type = bundle.plan_type
  return JSON.stringify(clean)
}

export function parseCodexCredential(raw: string | undefined | null): CodexCredentialBundle | null {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return null
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const refreshToken = typeof parsed.refresh_token === 'string' ? parsed.refresh_token.trim() : ''
      const accessToken = typeof parsed.access_token === 'string' ? parsed.access_token.trim() : undefined
      if (!refreshToken && !accessToken) return null
      const claims = extractCodexClaims({ accessToken })
      return {
        refresh_token: refreshToken,
        access_token: accessToken,
        expires_at: typeof parsed.expires_at === 'number' && Number.isFinite(parsed.expires_at)
          ? parsed.expires_at
          : claims.expiresAt,
        account_id: typeof parsed.account_id === 'string' && parsed.account_id.trim()
          ? parsed.account_id.trim()
          : claims.accountId,
        email: typeof parsed.email === 'string' && parsed.email.trim() ? parsed.email.trim() : claims.email,
        plan_type: typeof parsed.plan_type === 'string' && parsed.plan_type.trim()
          ? parsed.plan_type.trim().toLowerCase()
          : claims.planType,
      }
    } catch {
      return null
    }
  }
  return { refresh_token: trimmed }
}

async function openAiOAuthError(response: Response): Promise<{ code: string; detail: string }> {
  const text = await response.text().catch(() => '')
  try {
    const body = JSON.parse(text) as Record<string, unknown>
    const nested = recordField(body, 'error')
    const code =
      (typeof body.error === 'string' ? body.error : '') ||
      stringField(nested, 'code') ||
      stringField(nested, 'type') ||
      ''
    const detail =
      (typeof body.error_description === 'string' ? body.error_description : '') ||
      stringField(nested, 'message') ||
      code ||
      text.slice(0, 240)
    return { code: code.toLowerCase(), detail }
  } catch {
    return { code: '', detail: text.slice(0, 240) }
  }
}

// --- Session cache with rotation tracking across calls in this process. ---

const sessions = new Map<string, CodexSession>()
/** Maps any older refresh token that was rotated in this process to the newest refresh token key. */
const rotatedAliases = new Map<string, string>()
const inflightRefresh = new Map<string, Promise<CodexSession>>()

function resolveKey(refreshToken: string): string {
  let current = refreshToken
  const visited = new Set<string>()
  while (rotatedAliases.has(current) && !visited.has(current)) {
    visited.add(current)
    current = rotatedAliases.get(current)!
  }
  return current
}

function rememberSession(session: CodexSession, previousRefreshToken?: string): void {
  if (previousRefreshToken && previousRefreshToken !== session.refreshToken) {
    rotatedAliases.set(previousRefreshToken, session.refreshToken)
    sessions.delete(previousRefreshToken)
  }
  sessions.set(session.refreshToken, session)
}

/** Test hook. */
export function clearCodexCaches(): void {
  sessions.clear()
  rotatedAliases.clear()
  inflightRefresh.clear()
}

/** Force the next call for this credential to refresh its access token. */
export function invalidateCodexAccessToken(rawCredential: string): void {
  const parsed = parseCodexCredential(rawCredential)
  if (!parsed?.refresh_token) return
  const key = resolveKey(parsed.refresh_token)
  const existing = sessions.get(key)
  if (existing) {
    existing.expiresAt = 0
  }
}

/**
 * Exchange the authorization code for OAuth tokens and decode the user's
 * ChatGPT account ID, email, and subscription tier.
 */
export async function exchangeCodexAuthorizationCode(params: {
  code: string
  codeVerifier: string
  redirectUri?: string
}): Promise<{
  credential: string
  refreshToken: string
  accessToken: string
  expiresAt: number
  accountId?: string
  email?: string
  planType?: string
}> {
  let response: Response
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: params.code,
        redirect_uri: params.redirectUri ?? OPENAI_CODEX_REDIRECT_URI,
        client_id: OPENAI_CODEX_CLIENT_ID,
        code_verifier: params.codeVerifier,
      }),
      signal: AbortSignal.timeout(20_000),
    })
  } catch (exc) {
    throw new Error(`Could not reach OpenAI to complete sign-in: ${exc instanceof Error ? exc.message : exc}`)
  }

  if (!response.ok) {
    const { detail } = await openAiOAuthError(response)
    throw new OpenAICodexAuthError(`OpenAI sign-in could not be completed: ${detail}`)
  }

  const body = (await response.json()) as Record<string, unknown>
  const accessToken = typeof body.access_token === 'string' ? body.access_token.trim() : ''
  const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token.trim() : ''
  const idToken = typeof body.id_token === 'string' ? body.id_token.trim() : undefined

  if (!accessToken || !refreshToken) {
    throw new OpenAICodexAuthError('OpenAI did not return a complete OAuth session. Sign in again.')
  }

  const claims = extractCodexClaims({ accessToken, idToken })
  const expiresInMs = Number(body.expires_in)
  const expiresAt =
    claims.expiresAt && claims.expiresAt > Date.now()
      ? claims.expiresAt
      : Date.now() + (Number.isFinite(expiresInMs) && expiresInMs > 0 ? expiresInMs : 3600) * 1000

  const session: CodexSession = {
    accessToken,
    refreshToken,
    expiresAt,
    accountId: claims.accountId,
    email: claims.email,
    planType: claims.planType,
    rotated: false,
  }
  rememberSession(session)

  const credential = serializeCodexCredential({
    refresh_token: refreshToken,
    access_token: accessToken,
    expires_at: expiresAt,
    account_id: claims.accountId,
    email: claims.email,
    plan_type: claims.planType,
  })

  return {
    credential,
    refreshToken,
    accessToken,
    expiresAt,
    accountId: claims.accountId,
    email: claims.email,
    planType: claims.planType,
  }
}

/**
 * Return a valid OpenAI Codex session (access token + account ID + plan tier),
 * automatically refreshing and tracking refresh-token rotation when needed.
 */
export async function getCodexSession(
  rawCredential: string,
  options: { forceRefresh?: boolean } = {},
): Promise<CodexSession> {
  const parsed = parseCodexCredential(rawCredential)
  if (!parsed) {
    throw new OpenAICodexAuthError('Sign in with OpenAI in Settings to use OpenAI Codex.')
  }

  const seedKey = parsed.refresh_token || parsed.access_token || ''
  const resolvedKey = resolveKey(seedKey)
  let cached = sessions.get(resolvedKey)

  // Hydrate the in-memory cache from a fresh serialized credential bundle (e.g. after app restart).
  if (!cached && parsed.access_token && parsed.expires_at && parsed.expires_at - Date.now() > TOKEN_REFRESH_BUFFER_MS) {
    cached = {
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token,
      expiresAt: parsed.expires_at,
      accountId: parsed.account_id,
      email: parsed.email,
      planType: parsed.plan_type,
      rotated: false,
    }
    if (parsed.refresh_token) sessions.set(parsed.refresh_token, cached)
  }

  if (!options.forceRefresh && cached && cached.accessToken && cached.expiresAt - Date.now() > TOKEN_REFRESH_BUFFER_MS) {
    return cached
  }

  const refreshToken = cached?.refreshToken || parsed.refresh_token
  if (!refreshToken) {
    throw new OpenAICodexAuthError('Your OpenAI Codex sign-in has expired. Sign in again in Settings.')
  }

  const pending = inflightRefresh.get(refreshToken)
  if (pending) return pending

  const refresh = (async (): Promise<CodexSession> => {
    let response: Response
    try {
      response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: OPENAI_CODEX_CLIENT_ID,
        }),
        signal: AbortSignal.timeout(20_000),
      })
    } catch (exc) {
      throw new Error(`Could not reach OpenAI to refresh the Codex sign-in: ${exc instanceof Error ? exc.message : exc}`)
    }

    if (!response.ok) {
      const { code, detail } = await openAiOAuthError(response)
      if (
        code === 'invalid_grant' ||
        code === 'refresh_token_expired' ||
        code === 'refresh_token_reused' ||
        code === 'refresh_token_invalidated' ||
        response.status === 400 ||
        response.status === 401
      ) {
        throw new OpenAICodexAuthError('Your OpenAI Codex sign-in has expired or was revoked. Sign in again in Settings.')
      }
      throw new Error(`OpenAI token refresh failed (${response.status}): ${detail}`)
    }

    const body = (await response.json()) as Record<string, unknown>
    const nextAccess = typeof body.access_token === 'string' ? body.access_token.trim() : ''
    const nextRefresh = typeof body.refresh_token === 'string' && body.refresh_token.trim()
      ? body.refresh_token.trim()
      : refreshToken
    const nextIdToken = typeof body.id_token === 'string' ? body.id_token.trim() : undefined

    if (!nextAccess) {
      throw new OpenAICodexAuthError('OpenAI returned no access token. Sign in again in Settings.')
    }

    const claims = extractCodexClaims({ accessToken: nextAccess, idToken: nextIdToken })
    const expiresInMs = Number(body.expires_in)
    const expiresAt =
      claims.expiresAt && claims.expiresAt > Date.now()
        ? claims.expiresAt
        : Date.now() + (Number.isFinite(expiresInMs) && expiresInMs > 0 ? expiresInMs : 3600) * 1000

    const nextSession: CodexSession = {
      accessToken: nextAccess,
      refreshToken: nextRefresh,
      expiresAt,
      accountId: claims.accountId ?? cached?.accountId ?? parsed.account_id,
      email: claims.email ?? cached?.email ?? parsed.email,
      planType: claims.planType ?? cached?.planType ?? parsed.plan_type,
      rotated: true,
    }
    rememberSession(nextSession, refreshToken)
    if (parsed.refresh_token && parsed.refresh_token !== refreshToken) {
      rotatedAliases.set(parsed.refresh_token, nextRefresh)
    }
    return nextSession
  })()

  inflightRefresh.set(refreshToken, refresh)
  try {
    return await refresh
  } finally {
    inflightRefresh.delete(refreshToken)
  }
}

/**
 * Proof-of-possession check for Electron main: given the currently stored
 * credential, return the updated serialized credential if an in-process token
 * refresh rotated the access or refresh token.
 */
export function getRotatedCodexCredential(rawCredential: string): {
  rotated: boolean
  credential?: string
  email?: string
  planType?: string
} {
  const parsed = parseCodexCredential(rawCredential)
  if (!parsed?.refresh_token) return { rotated: false }
  const resolvedKey = resolveKey(parsed.refresh_token)
  const live = sessions.get(resolvedKey)
  if (!live || !live.rotated) return { rotated: false }
  if (live.refreshToken === parsed.refresh_token && live.accessToken === parsed.access_token) {
    return { rotated: false }
  }
  return {
    rotated: true,
    credential: serializeCodexCredential({
      refresh_token: live.refreshToken,
      access_token: live.accessToken,
      expires_at: live.expiresAt,
      account_id: live.accountId,
      email: live.email,
      plan_type: live.planType,
    }),
    email: live.email,
    planType: live.planType,
  }
}
