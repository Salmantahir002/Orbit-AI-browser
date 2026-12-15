// Google Antigravity OAuth and Cloud Code session management.
//
// The browser performs the Google consent step.  Orbit keeps the resulting
// refresh token in the Electron safe-storage bundle and the backend talks to
// Google's Cloud Code endpoints directly; the optional `agy` executable is not
// part of this provider anymore.

export const ANTIGRAVITY_OAUTH_CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com'
export const ANTIGRAVITY_OAUTH_CLIENT_SECRET = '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'
export const ANTIGRAVITY_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const ANTIGRAVITY_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const ANTIGRAVITY_USERINFO_URL = 'https://www.googleapis.com/oauth2/v1/userinfo?alt=json'
export const ANTIGRAVITY_REDIRECT_URI = 'http://localhost:51121/oauth-callback'
export const ANTIGRAVITY_API_BASE = 'https://daily-cloudcode-pa.googleapis.com'
export const ANTIGRAVITY_ADMIN_BASE = 'https://cloudcode-pa.googleapis.com'
export const ANTIGRAVITY_BASE_URLS = [
  ANTIGRAVITY_API_BASE,
  ANTIGRAVITY_ADMIN_BASE,
  'https://daily-cloudcode-pa.sandbox.googleapis.com',
  'https://autopush-cloudcode-pa.sandbox.googleapis.com',
] as const
export const ANTIGRAVITY_SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/aicode',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
] as const
const ANTIGRAVITY_OS = process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : 'windows'
const ANTIGRAVITY_ARCH = process.arch === 'arm64' ? 'arm64' : 'amd64'
export const ANTIGRAVITY_USER_AGENT = `antigravity/hub/2.24.0 (aidev_client; os_type=${ANTIGRAVITY_OS}; arch=${ANTIGRAVITY_ARCH})`
export const ANTIGRAVITY_API_CLIENT = 'google-cloud-sdk vscode_cloudshelleditor/0.1'

const REFRESH_BUFFER_MS = 120_000

export interface AntigravityCredentialBundle {
  refresh_token: string
  access_token?: string
  expires_at?: number
  email?: string
  plan_type?: string
  project_id?: string
}

export interface AntigravitySession {
  accessToken: string
  refreshToken: string
  expiresAt: number
  email?: string
  planType?: string
  projectId?: string
  apiBase?: string
  rotated: boolean
}

export class AntigravityAuthError extends Error {
  constructor(message: string) {
    super(`Authentication failed (401): ${message}`)
    this.name = 'AntigravityAuthError'
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function serializeAntigravityCredential(bundle: AntigravityCredentialBundle): string {
  return JSON.stringify(bundle)
}

export function parseAntigravityCredential(raw: string): AntigravityCredentialBundle {
  try {
    const parsed = JSON.parse(raw) as unknown
    const record = asRecord(parsed)
    if (!record || !text(record.refresh_token)) throw new Error()
    return {
      refresh_token: text(record.refresh_token)!,
      access_token: text(record.access_token),
      expires_at: typeof record.expires_at === 'number' ? record.expires_at : undefined,
      email: text(record.email),
      plan_type: text(record.plan_type),
      project_id: text(record.project_id),
    }
  } catch {
    throw new AntigravityAuthError('The saved Antigravity sign-in is invalid. Sign in again in Settings.')
  }
}

export function buildAntigravityAuthorizeUrl(params: { codeChallenge: string; state: string }): string {
  const url = new URL(ANTIGRAVITY_AUTHORIZE_URL)
  url.searchParams.set('access_type', 'offline')
  url.searchParams.set('client_id', ANTIGRAVITY_OAUTH_CLIENT_ID)
  url.searchParams.set('code_challenge', params.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('prompt', 'consent')
  url.searchParams.set('redirect_uri', ANTIGRAVITY_REDIRECT_URI)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', ANTIGRAVITY_SCOPES.join(' '))
  url.searchParams.set('state', params.state)
  return url.toString()
}

async function responseDetail(response: Response): Promise<string> {
  const raw = await response.text().catch(() => '')
  try {
    const body = asRecord(JSON.parse(raw))
    const error = asRecord(body?.error)
    return (text(error?.message) ?? text(body?.error_description) ?? text(body?.message) ?? raw).slice(0, 400)
  } catch {
    return raw.slice(0, 400)
  }
}

async function exchangeToken(body: URLSearchParams): Promise<Record<string, unknown>> {
  body.set('client_secret', ANTIGRAVITY_OAUTH_CLIENT_SECRET)
  const response = await fetch(ANTIGRAVITY_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new AntigravityAuthError(`Google token exchange failed: ${await responseDetail(response)}`)
  const parsed = asRecord(await response.json().catch(() => null))
  if (!parsed || !text(parsed.access_token)) throw new AntigravityAuthError('Google returned no Antigravity access token.')
  return parsed
}

export async function exchangeAntigravityAuthorizationCode(params: {
  code: string
  codeVerifier: string
}): Promise<{ credential: string; email?: string }> {
  const tokens = await exchangeToken(new URLSearchParams({
    client_id: ANTIGRAVITY_OAUTH_CLIENT_ID,
    code: params.code,
    code_verifier: params.codeVerifier,
    grant_type: 'authorization_code',
    redirect_uri: ANTIGRAVITY_REDIRECT_URI,
  }))
  const accessToken = text(tokens.access_token)!
  const email = await fetchAntigravityEmail(accessToken)
  const credential: AntigravityCredentialBundle = {
    refresh_token: text(tokens.refresh_token) ?? '',
    access_token: accessToken,
    expires_at: Date.now() + Math.max(60, Number(tokens.expires_in) || 3600) * 1000,
    email,
  }
  if (!credential.refresh_token) throw new AntigravityAuthError('Google returned no refresh token. Sign in again and approve offline access.')
  return { credential: serializeAntigravityCredential(credential), email }
}

async function fetchAntigravityEmail(accessToken: string): Promise<string | undefined> {
  try {
    const response = await fetch(ANTIGRAVITY_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return undefined
    return text(asRecord(await response.json().catch(() => null))?.email)
  } catch {
    return undefined
  }
}

const sessions = new Map<string, AntigravitySession>()
const updatedCredentials = new Map<string, string>()

export function invalidateAntigravityAccessToken(credential: string): void {
  sessions.delete(credential)
}

export function getRotatedAntigravityCredential(credential: string): { rotated: boolean; credential?: string; email?: string; planType?: string; projectId?: string } {
  const updated = updatedCredentials.get(credential)
  if (!updated) return { rotated: false }
  const bundle = parseAntigravityCredential(updated)
  updatedCredentials.delete(credential)
  return { rotated: true, credential: updated, email: bundle.email, planType: bundle.plan_type, projectId: bundle.project_id }
}

export async function getAntigravitySession(credential: string, options: { forceRefresh?: boolean } = {}): Promise<AntigravitySession> {
  const bundle = parseAntigravityCredential(credential)
  const cached = sessions.get(credential)
  if (!options.forceRefresh && cached && cached.expiresAt > Date.now() + REFRESH_BUFFER_MS) return cached
  if (!options.forceRefresh && bundle.access_token && bundle.expires_at && bundle.expires_at > Date.now() + REFRESH_BUFFER_MS) {
    const session: AntigravitySession = {
      accessToken: bundle.access_token,
      refreshToken: bundle.refresh_token,
      expiresAt: bundle.expires_at,
      email: bundle.email,
      planType: bundle.plan_type,
      projectId: bundle.project_id,
      rotated: false,
    }
    sessions.set(credential, session)
    return session
  }

  const tokens = await exchangeToken(new URLSearchParams({
    client_id: ANTIGRAVITY_OAUTH_CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: bundle.refresh_token,
  }))
  const accessToken = text(tokens.access_token)!
  const refreshToken = text(tokens.refresh_token) ?? bundle.refresh_token
  const session: AntigravitySession = {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + Math.max(60, Number(tokens.expires_in) || 3600) * 1000,
    email: bundle.email,
    planType: bundle.plan_type,
    projectId: bundle.project_id,
    rotated: refreshToken !== bundle.refresh_token,
  }
  sessions.set(credential, session)
  updatedCredentials.set(credential, serializeAntigravityCredential({
    refresh_token: refreshToken,
    access_token: accessToken,
    expires_at: session.expiresAt,
    email: session.email,
    plan_type: session.planType,
    project_id: session.projectId,
  }))
  return session
}

export function noteAntigravitySessionUpdate(originalCredential: string, session: AntigravitySession): void {
  updatedCredentials.set(originalCredential, serializeAntigravityCredential({
    refresh_token: session.refreshToken,
    access_token: session.accessToken,
    expires_at: session.expiresAt,
    email: session.email,
    plan_type: session.planType,
    project_id: session.projectId,
  }))
}

export function antigravityHeaders(session: AntigravitySession): Record<string, string> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': ANTIGRAVITY_USER_AGENT,
    'X-Goog-Api-Client': ANTIGRAVITY_API_CLIENT,
    'Client-Metadata': JSON.stringify({ ideType: 'ANTIGRAVITY', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' }),
    'Accept-Encoding': 'gzip',
  }
}


