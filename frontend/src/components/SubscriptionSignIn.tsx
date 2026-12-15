/**
 * Account panel for subscription providers in the Providers dialog. Replaces
 * the API-key field: Claude Code still uses its official CLI, while Google
 * Antigravity and OpenAI Codex use browser OAuth. No token reaches the page.
 */
import { useEffect, useRef, useState } from 'react'
import type { ClaudeCodeStatus, ClientProviderConfig } from '../types/providerTypes'
import {
  cancelAntigravitySignIn,
  cancelOpenAICodexSignIn,
  copyOpenAICodexSignInLink,
  getClaudeCodeStatus,
  startAntigravitySignIn,
  startClaudeCodeSignIn,
  startOpenAICodexSignIn,
  waitForAntigravitySignIn,
  waitForOpenAICodexSignIn,
} from '../services/providerApiClient'
import { LiquidGlass } from './LiquidGlass'
import { CodexUsagePanel } from './CodexUsagePanel'

function PillGlass() {
  return <LiquidGlass refraction={0} blur={5} elasticity={0.16} />
}

/** Electron prefixes errors thrown in main with the IPC channel; users need only the reason. */
function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function formatPlanName(plan: string | undefined): string {
  if (!plan) return ''
  const norm = plan.trim().toLowerCase()
  if (!norm) return ''
  const known: Record<string, string> = {
    free: 'Free',
    'free-tier': 'Free',
    go: 'Go',
    plus: 'Plus',
    pro: 'Pro',
    'g1-pro-tier': 'AI Pro',
    ultra: 'AI Ultra',
    'g1-ultra-tier': 'AI Ultra',
    'standard-tier': 'Standard',
    'legacy-tier': 'Legacy',
    team: 'Team',
    business: 'Business',
    enterprise: 'Enterprise',
    'enterprise-tier': 'Enterprise',
    edu: 'Edu',
  }
  if (known[norm]) return known[norm]
  const cleaned = norm.replace(/^g1-/, '').replace(/-tier$/, '').replace(/[-_]+/g, ' ').trim()
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : norm
}

interface SubscriptionSignInProps {
  providerType: 'claude_code' | 'antigravity' | 'openai_codex'
  /** The saved provider, if any (OAuth sign-in state lives on it). */
  provider?: ClientProviderConfig
  /** Called once the account is ready, so the dialog can load its live models. */
  onReady: () => void | Promise<void>
}

export function SubscriptionSignIn({ providerType, provider, onReady }: SubscriptionSignInProps) {
  if (providerType === 'claude_code') return <ClaudeCodeAccount onReady={onReady} />
  if (providerType === 'openai_codex') return <OpenAICodexAccount provider={provider} onReady={onReady} />
  return <AntigravityAccount provider={provider} onReady={onReady} />
}

function ClaudeCodeAccount({ onReady }: { onReady: () => void | Promise<void> }) {
  const [status, setStatus] = useState<ClaudeCodeStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  // Re-read the login state; once signed in, let the dialog load the live models.
  const check = async () => {
    setChecking(true)
    setError('')
    try {
      const next = await getClaudeCodeStatus()
      setStatus(next)
      if (next.logged_in) {
        setMessage('')
        await onReady()
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setChecking(false)
    }
  }

  // Read the CLI's login state when the panel opens; the result arrives asynchronously.
  useEffect(() => {
    let live = true
    getClaudeCodeStatus().then(
      (next) => { if (live) { setStatus(next); setChecking(false) } },
      (err: unknown) => { if (live) { setError(errorText(err)); setChecking(false) } },
    )
    return () => { live = false }
  }, [])

  const signIn = async () => {
    setError('')
    try {
      const result = await startClaudeCodeSignIn()
      if (result.ok) setMessage(result.message || '')
      else setError(result.message || 'Could not start the Claude Code sign-in.')
    } catch (err) {
      setError(errorText(err))
    }
  }

  const plan = status?.subscription_type ? ` · ${status.subscription_type.charAt(0).toUpperCase()}${status.subscription_type.slice(1)} plan` : ''
  return (
    <div className="oc-form-group oc-account-panel">
      <label className="oc-label">Claude account</label>
      <div className="oc-account-status" role="status">
        <span className={`oc-account-dot ${status?.logged_in ? 'oc-account-dot--ok' : checking ? 'oc-account-dot--pending' : ''}`} aria-hidden="true" />
        <span>
          {checking && !status
            ? 'Checking Claude Code…'
            : !status
              ? 'Could not check Claude Code.'
              : !status.installed
              ? 'Claude Code is not installed on this computer.'
              : status.logged_in
                ? `Signed in to Claude Code${status.email ? ` as ${status.email}` : ''}${plan}`
                : 'Claude Code is installed but not signed in.'}
        </span>
      </div>
      <p className="oc-hint-text">
        Orbit sends requests through your own Claude Code (the official CLI), so your Claude Pro/Max plan is used.
        No API key is needed and Orbit never stores a Claude token.
      </p>
      {status && !status.installed ? (
        <p className="oc-hint-text">
          Install it from{' '}
          <a href="https://claude.com/claude-code" target="_blank" rel="noreferrer" style={{ color: '#38bdf8' }}>claude.com/claude-code</a>
          , then press “Check sign-in”.
        </p>
      ) : null}
      <div className="oc-account-actions">
        {status?.installed && !status.logged_in ? (
          <button type="button" className="oc-btn-secondary lg-host" onClick={signIn}>
            <PillGlass />
            <span>Sign in to Claude Code</span>
          </button>
        ) : null}
        <button type="button" className="oc-btn-secondary lg-host" onClick={check} disabled={checking}>
          <PillGlass />
          <span>{checking ? 'Checking…' : status?.logged_in ? 'Refresh models' : 'Check sign-in'}</span>
        </button>
      </div>
      {message ? <div className="oc-alert" role="status">{message}</div> : null}
      {error ? <div className="oc-alert oc-alert--error" role="alert">{error}</div> : null}
    </div>
  )
}

function AntigravityAccount({ provider, onReady }: { provider?: ClientProviderConfig; onReady: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [signInUrl, setSignInUrl] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const signIn = async () => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await startAntigravitySignIn()
      if (!result.ok || !result.url) {
        setError(result.message || 'Could not start the Google sign-in.')
        return
      }
      setSignInUrl(result.url)
      setMessage(result.message || 'Waiting for Google to return to Orbit…')
      const completed = await waitForAntigravitySignIn()
      if (completed.ok) {
        setMessage(completed.message || 'Google Antigravity is now connected.')
        await onReady()
      } else setError(completed.message || 'Could not complete the Google sign-in.')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
      setSignInUrl('')
    }
  }

  const cancel = async () => {
    await cancelAntigravitySignIn().catch(() => {})
    setBusy(false)
    setSignInUrl('')
  }

  const signedIn = Boolean(provider?.has_key)
  const plan = provider?.plan ? ` · ${formatPlanName(provider.plan)} plan` : ''
  return (
    <div className="oc-form-group oc-account-panel">
      <label className="oc-label">Antigravity account</label>
      <div className="oc-account-status" role="status">
        <span className={`oc-account-dot ${signedIn ? 'oc-account-dot--ok' : busy ? 'oc-account-dot--pending' : ''}`} aria-hidden="true" />
        <span>
          {busy
            ? 'Waiting for you to finish signing in with Google in your browser…'
            : signedIn
              ? `Signed in to Antigravity${provider?.account ? ` as ${provider.account}` : ''}${plan}`
              : 'Not signed in'}
        </span>
      </div>
      <p className="oc-hint-text">
        Sign in with your Google account in the browser. Orbit stores the OAuth credential encrypted in the desktop
        app and sends requests directly to Google Cloud Code. No Antigravity CLI installation is needed.
      </p>
      {busy && signInUrl ? (
        <div className="oc-signin-link">
          <p className="oc-hint-text">
            Google will return to Orbit automatically at the localhost callback. Keep this window open while you finish signing in.
          </p>
          <div className="oc-account-actions">
            <button type="button" className="oc-btn-secondary lg-host" onClick={() => { void cancel() }}>
              <PillGlass />
              <span>Cancel sign-in</span>
            </button>
          </div>
        </div>
      ) : null}
      <div className="oc-account-actions">
        {!busy ? <button type="button" className="oc-btn-secondary lg-host" onClick={signIn}>
          <PillGlass />
          <span>{signedIn ? 'Sign in again' : 'Sign in with Google'}</span>
        </button> : null}
      </div>
      {message ? <div className="oc-alert" role="status">{message}</div> : null}
      {error ? <div className="oc-alert oc-alert--error" role="alert">{error}</div> : null}
    </div>
  )
}

function OpenAICodexAccount({ provider, onReady }: { provider?: ClientProviderConfig; onReady: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [signInUrl, setSignInUrl] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const [usageRefreshKey, setUsageRefreshKey] = useState(0)
  const linkRef = useRef<HTMLInputElement>(null)
  const signedIn = Boolean(provider?.has_key)

  const signIn = async () => {
    setBusy(true)
    setError('')
    setCopied(false)
    try {
      const started = await startOpenAICodexSignIn()
      if (!started.ok || !started.url) {
        setError(started.message || 'Could not start the OpenAI sign-in.')
        return
      }
      setSignInUrl(started.url)
      const result = await waitForOpenAICodexSignIn()
      if (result.ok) {
        setUsageRefreshKey((prev) => prev + 1)
        await onReady()
      } else if (result.message) setError(result.message)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
      setSignInUrl('')
    }
  }

  const copyLink = async () => {
    const ok = await copyOpenAICodexSignInLink().catch(() => false)
    if (ok) setCopied(true)
    else linkRef.current?.select()
  }

  const planName = formatPlanName(provider?.plan)
  const planSuffix = planName ? ` · ${planName} plan` : ''

  return (
    <div className="oc-form-group oc-account-panel">
      <label className="oc-label">ChatGPT account</label>
      <div className="oc-account-status" role="status">
        <span className={`oc-account-dot ${signedIn ? 'oc-account-dot--ok' : busy ? 'oc-account-dot--pending' : ''}`} aria-hidden="true" />
        <span>
          {busy
            ? 'Waiting for you to finish signing in with OpenAI in your browser…'
            : signedIn
              ? `Signed in${provider?.account ? ` as ${provider.account}` : ''}${planSuffix}`
              : 'Not signed in'}
        </span>
      </div>
      <p className="oc-hint-text">
        Sign in directly with your ChatGPT account (Free, Plus, Pro, Team, or Enterprise) using OpenAI OAuth.
        No API key or Codex CLI is required; Orbit fetches the models enabled for your plan.
      </p>
      {signedIn && !busy ? <CodexUsagePanel refreshKey={usageRefreshKey} /> : null}
      {provider?.storage_message ? <p className="oc-hint-text" role="status">{provider.storage_message}</p> : null}
      {busy && signInUrl ? (
        <div className="oc-signin-link">
          <label className="oc-hint-text" htmlFor="openai-codex-signin-url">
            Your default browser opened this sign-in page. To use another browser where your ChatGPT account is
            signed in, copy the link and open it there on this computer.
          </label>
          <div className="oc-signin-link__row">
            <input
              id="openai-codex-signin-url"
              ref={linkRef}
              className="oc-input oc-input--mono"
              value={signInUrl}
              readOnly
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button type="button" className="oc-btn-secondary lg-host" onClick={copyLink}>
              <PillGlass />
              <span>{copied ? 'Copied' : 'Copy link'}</span>
            </button>
          </div>
        </div>
      ) : null}
      <div className="oc-account-actions">
        {busy ? (
          <button type="button" className="oc-btn-secondary lg-host" onClick={() => { void cancelOpenAICodexSignIn() }}>
            <PillGlass />
            <span>Cancel sign-in</span>
          </button>
        ) : (
          <button type="button" className="oc-btn-secondary lg-host" onClick={signIn}>
            <PillGlass />
            <span>{signedIn ? 'Sign in again' : 'Sign in with OpenAI'}</span>
          </button>
        )}
      </div>
      {error ? <div className="oc-alert oc-alert--error" role="alert">{error}</div> : null}
    </div>
  )
}
