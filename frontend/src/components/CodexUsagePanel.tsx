/**
 * Live ChatGPT / OpenAI Codex subscription usage panel.
 * Displays remaining capacity for every active rate-limit window returned by
 * OpenAI (e.g. Monthly limit on Free, 5-hour & Weekly limits on Plus/Pro/Team)
 * plus optional credit balances, with reset countdowns.
 */
import { useCallback, useEffect, useState } from 'react'
import type { CodexUsageSnapshot, CodexUsageWindow } from '../types/providerTypes'
import { getOpenAICodexUsage } from '../services/providerApiClient'

function formatPlanBadge(plan: string | undefined): string {
  if (!plan) return ''
  const norm = plan.trim().toLowerCase()
  if (!norm) return ''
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

function formatResetText(window: CodexUsageWindow): string {
  const nowSec = Math.floor(Date.now() / 1000)
  const resetAt =
    typeof window.reset_at === 'number' && Number.isFinite(window.reset_at)
      ? window.reset_at
      : typeof window.reset_after_seconds === 'number' && Number.isFinite(window.reset_after_seconds)
        ? nowSec + window.reset_after_seconds
        : undefined
  if (!resetAt) return ''

  const diffSec = Math.max(0, Math.round(resetAt - nowSec))
  if (diffSec === 0) return 'Resets soon'

  const resetDate = new Date(resetAt * 1000)
  if (diffSec < 3600) {
    const mins = Math.max(1, Math.ceil(diffSec / 60))
    return `Resets in ${mins}m`
  }
  if (diffSec < 86_400) {
    const hours = Math.floor(diffSec / 3600)
    const mins = Math.floor((diffSec % 3600) / 60)
    const timeStr = resetDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    return `Resets in ${hours}h${mins > 0 ? ` ${mins}m` : ''} (${timeStr})`
  }
  const days = Math.floor(diffSec / 86_400)
  const hours = Math.floor((diffSec % 86_400) / 3600)
  const dateStr = resetDate.toLocaleDateString([], { month: 'short', day: 'numeric' })
  if (days >= 7) {
    return `Resets ${dateStr} (in ${days}d)`
  }
  return `Resets in ${days}d${hours > 0 ? ` ${hours}h` : ''} (${dateStr})`
}

function remainingTone(remaining: number): 'ok' | 'warn' | 'low' {
  if (remaining <= 15) return 'low'
  if (remaining <= 35) return 'warn'
  return 'ok'
}

function cleanError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

interface CodexUsagePanelProps {
  /** Compact layout for the composer model picker dropdown. */
  compact?: boolean
  /** Bump to force a reload (e.g. right after signing in again). */
  refreshKey?: number
}

export function CodexUsagePanel({ compact = false, refreshKey = 0 }: CodexUsagePanelProps) {
  const [usage, setUsage] = useState<CodexUsageSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [seenRefreshKey, setSeenRefreshKey] = useState(refreshKey)

  if (refreshKey !== seenRefreshKey) {
    setSeenRefreshKey(refreshKey)
    setLoading(true)
    setError('')
  }

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const next = await getOpenAICodexUsage()
      setUsage(next)
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let live = true
    getOpenAICodexUsage().then(
      (next) => {
        if (live) {
          setUsage(next)
          setError('')
          setLoading(false)
        }
      },
      (err: unknown) => {
        if (live) {
          setError(cleanError(err))
          setLoading(false)
        }
      },
    )
    return () => {
      live = false
    }
  }, [refreshKey])

  const planBadge = formatPlanBadge(usage?.plan_type)

  return (
    <div className={`oc-usage-card ${compact ? 'oc-usage-card--compact' : ''}`} role="region" aria-label="ChatGPT plan usage">
      <div className="oc-usage-card__header">
        <div className="oc-usage-card__title-group">
          <span className="oc-usage-card__title">Remaining usage</span>
          {planBadge ? <span className="oc-usage-plan-pill">{planBadge}</span> : null}
        </div>
        <button
          type="button"
          className="oc-usage-refresh-btn"
          onClick={() => { void load() }}
          disabled={loading}
          title="Refresh ChatGPT usage"
          aria-label="Refresh ChatGPT usage"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={loading ? 'oc-spin' : ''}
            aria-hidden="true"
          >
            <polyline points="23 4 23 10 17 10" />
            <polyline points="1 20 1 14 7 14" />
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
          </svg>
          {!compact ? <span>{loading ? 'Checking…' : 'Refresh'}</span> : null}
        </button>
      </div>

      {loading && !usage ? (
        <div className="oc-usage-empty">Checking ChatGPT plan usage…</div>
      ) : error && !usage ? (
        <div className="oc-usage-error" role="status">{error}</div>
      ) : usage && usage.windows.length > 0 ? (
        <div className="oc-usage-windows">
          {usage.windows.map((win) => {
            const tone = remainingTone(win.remaining_percent)
            const resetText = formatResetText(win)
            return (
              <div key={win.id} className="oc-usage-row">
                <div className="oc-usage-row__top">
                  <span className="oc-usage-row__label">{win.label}</span>
                  <span className={`oc-usage-row__value oc-usage-row__value--${tone}`}>
                    {win.remaining_percent <= 0 ? 'Limit reached' : `${win.remaining_percent}% left`}
                  </span>
                </div>
                <div className="oc-usage-bar" role="progressbar" aria-valuenow={win.remaining_percent} aria-valuemin={0} aria-valuemax={100} aria-label={`${win.label} remaining`}>
                  <div
                    className={`oc-usage-bar__fill oc-usage-bar__fill--${tone}`}
                    style={{ width: `${Math.max(0, Math.min(100, win.remaining_percent))}%` }}
                  />
                </div>
                {resetText ? <div className="oc-usage-row__meta">{resetText}</div> : null}
              </div>
            )
          })}
          {usage.credits && (usage.credits.unlimited || usage.credits.has_credits || usage.credits.balance) ? (
            <div className="oc-usage-credits">
              <span>Extra credits</span>
              <span>
                {usage.credits.unlimited
                  ? 'Unlimited'
                  : usage.credits.balance
                    ? usage.credits.balance
                    : 'Available'}
              </span>
            </div>
          ) : null}
        </div>
      ) : usage ? (
        <div className="oc-usage-empty">
          {usage.limit_reached ? 'Usage limit reached for this account.' : 'Usage available (no active cap reported).'}
        </div>
      ) : null}
    </div>
  )
}
