/**
 * Sign-in for subscription providers. Runs in main only.
 *
 * - Claude Code: Orbit never handles Claude tokens. It opens the official
 *   `claude auth login` in a terminal window; the backend later drives the
 *   same CLI, which uses that login.
 * - Google Antigravity: OAuth authorization code + PKCE through a localhost
 *   callback listener. The resulting credential bundle stays encrypted in
 *   main and the backend talks directly to Cloud Code; no `agy` CLI is needed.
 * - OpenAI Codex (OAuth): OAuth authorization code + PKCE through the system
 *   browser and a loopback listener on http://localhost:1455/auth/callback.
 *   No Codex CLI is required; tokens and plan metadata stay encrypted in main.
 */
import { clipboard, shell } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { providerSecureStore } from './providerSecureStore.js'

const BACKEND = 'http://127.0.0.1:8000/api/v1'
const CODEX_CALLBACK_PORT = 1455
const CODEX_CALLBACK_PATH = '/auth/callback'
const ANTIGRAVITY_CALLBACK_PORT = 51121
const ANTIGRAVITY_CALLBACK_PATH = '/oauth-callback'
const SIGN_IN_TIMEOUT_MS = 5 * 60_000

export const OPENAI_CODEX_PROVIDER = { id: 'openai-codex', name: 'OpenAI Codex (subscription)', provider_type: 'openai_codex' as const }
export const ANTIGRAVITY_PROVIDER = { id: 'antigravity', name: 'Google Antigravity (subscription)', provider_type: 'antigravity' as const }

export interface ClaudeCodeStatus {
  installed: boolean
  logged_in: boolean
  auth_method?: string
  email?: string
  subscription_type?: string
  binary?: string
}

export interface SignInResult {
  ok: boolean
  account?: string
  plan?: string
  message?: string
}

/** Variables a parent CLI / Agent SDK session sets that would hijack a child CLI login. */
const INHERITED_ENV =
  /^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|ANTHROPIC_|CLAUDE_PID$|CLAUDE_EFFORT$|CLAUDE_PREVIEW_|GEMINI_API_KEY$|GOOGLE_API_KEY$|GOOGLE_GENAI_USE_VERTEXAI$|ANTIGRAVITY_API_KEY$|AGY_PARENT_|AI_AGENT$)/

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !INHERITED_ENV.test(key.toUpperCase())) env[key] = value
  }
  return env
}

async function backendJson<T>(path: string, init?: RequestInit): Promise<T> {
  // The backend starts alongside the window, so a dialog opened right after
  // launch may arrive first: retry refused connections for a short while.
  let response: Response | undefined
  const deadline = Date.now() + 25_000
  while (!response) {
    try {
      response = await fetch(BACKEND + path, { ...init, signal: AbortSignal.timeout(60_000) })
    } catch {
      if (Date.now() > deadline) throw new Error('Orbit could not reach its local backend. Restart Orbit and try again.')
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) throw new Error(typeof body.detail === 'string' ? body.detail : `Request failed (${response.status}).`)
  return body as T
}

/** Open an official CLI login command in a visible OS terminal window. */
async function openCliLoginTerminal(title: string, binary: string, args: string[], manualCommand: string): Promise<SignInResult> {
  try {
    if (process.platform === 'win32') {
      const argStr = args.join(' ')
      const command = `/d /c start "${title}" cmd.exe /k ""${binary}" ${argStr}"`
      spawn(process.env.ComSpec || 'cmd.exe', [command], {
        env: cleanEnv(), detached: true, stdio: 'ignore', windowsVerbatimArguments: true, windowsHide: true,
      }).unref()
    } else if (process.platform === 'darwin') {
      const script = `'${binary.replace(/'/g, `'\\''`)}' ${args.join(' ')}`
      const escaped = script.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      spawn('osascript', ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'], {
        detached: true, stdio: 'ignore',
      }).unref()
    } else {
      const child = spawn('x-terminal-emulator', ['-e', binary, ...args], {
        env: cleanEnv(), detached: true, stdio: 'ignore',
      })
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.once('spawn', () => resolve())
      })
      child.unref()
    }
  } catch {
    return { ok: false, message: `Orbit could not open a terminal. Run \`${manualCommand}\` in a terminal, then press "Check sign-in".` }
  }
  return { ok: true, message: 'Finish signing in in the terminal window that opened, then press "Check sign-in".' }
}

// ------------------------------------------------------------------ Claude Code

export function claudeCodeStatus(): Promise<ClaudeCodeStatus> {
  return backendJson<ClaudeCodeStatus>('/providers/claude-code/status')
}

/** Open the official Claude Code subscription login in a visible terminal window. */
export async function launchClaudeCodeSignIn(): Promise<SignInResult> {
  const status = await claudeCodeStatus()
  if (!status.installed || !status.binary) {
    return {
      ok: false,
      message: 'Claude Code is not installed. Install it from https://claude.com/claude-code (or run `npm install -g @anthropic-ai/claude-code`), then try again.',
    }
  }
  if (status.logged_in) return { ok: true, account: status.email, message: 'Claude Code is already signed in.' }
  return openCliLoginTerminal('Claude Code sign-in', status.binary, ['auth', 'login', '--claudeai'], 'claude auth login')
}

// ------------------------------------------------------------------ Antigravity OAuth

interface AntigravitySignInSession {
  url: string
  done: boolean
  cancel: (reason: string) => void
  result: Promise<SignInResult>
}

let currentAntigravitySignIn: AntigravitySignInSession | null = null

function saveAntigravityCredential(credential: string, email?: string): void {
  const existing = providerSecureStore.getAllProviders().find((provider) => provider.provider_type === 'antigravity')
  providerSecureStore.saveProvider({
    ...ANTIGRAVITY_PROVIDER,
    name: existing?.name || ANTIGRAVITY_PROVIDER.name,
    api_key: credential,
    account: email,
    plan: existing?.plan,
    selected_model: existing?.selected_model,
    models: existing?.models,
  })
}

/** Start Google OAuth and receive the callback automatically on localhost. */
export async function beginAntigravitySignIn(): Promise<SignInStart> {
  if (currentAntigravitySignIn && !currentAntigravitySignIn.done) {
    currentAntigravitySignIn.cancel('A new sign-in was started.')
    await currentAntigravitySignIn.result
  }

  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(createHash('sha256').update(verifier).digest())
  const state = base64Url(randomBytes(24))
  let settle!: (result: { code?: string; error?: string }) => void
  const callback = new Promise<{ code?: string; error?: string }>((resolve) => { settle = resolve })

  const onCallback: http.RequestListener = (request, response) => {
    const callbackUrl = new URL(request.url ?? '/', `http://localhost:${ANTIGRAVITY_CALLBACK_PORT}`)
    if (callbackUrl.pathname !== ANTIGRAVITY_CALLBACK_PATH) {
      response.writeHead(404).end()
      return
    }
    const send = (status: number, title: string, detail: string) => {
      response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      response.end(RESULT_PAGE(title, detail))
    }
    if (callbackUrl.searchParams.get('state') !== state) {
      send(400, 'Sign-in link expired', 'Start the sign-in again from Orbit\'s Settings.')
      return
    }
    const error = callbackUrl.searchParams.get('error')
    const errorDescription = callbackUrl.searchParams.get('error_description')
    const code = callbackUrl.searchParams.get('code')
    if (error || !code) {
      send(400, 'Sign-in was not completed', 'You can close this tab and try again from Orbit.')
      settle({ error: error === 'access_denied' ? 'Google sign-in was declined.' : errorDescription || 'Google sign-in was not completed.' })
      return
    }
    send(200, 'Connected to Orbit', 'Google Antigravity is now connected. You can close this tab.')
    settle({ code })
  }

  let servers: http.Server[]
  try {
    servers = await listenOnLoopback(
      ANTIGRAVITY_CALLBACK_PORT,
      `Port ${ANTIGRAVITY_CALLBACK_PORT} is in use. Close another Antigravity sign-in and try again.`,
      onCallback,
    )
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Google sign-in failed.' }
  }

  const timer = setTimeout(() => settle({ error: 'Google sign-in timed out. Try again.' }), SIGN_IN_TIMEOUT_MS)
  const cleanUp = async () => {
    clearTimeout(timer)
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })))
  }

  let url: string
  try {
    const callbackPort = (servers[0]!.address() as AddressInfo).port
    if (callbackPort !== ANTIGRAVITY_CALLBACK_PORT) throw new Error('Orbit could not start the Google sign-in listener.')
    url = (await backendJson<{ url: string }>('/providers/oauth/antigravity/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code_challenge: challenge, state }),
    })).url
    if (!url.startsWith('https://accounts.google.com/')) throw new Error('Unexpected Google sign-in address.')
  } catch (error) {
    await cleanUp()
    return { ok: false, message: error instanceof Error ? error.message : 'Google sign-in failed.' }
  }

  const session: AntigravitySignInSession = { url, done: false, cancel: (reason) => settle({ error: reason }), result: Promise.resolve({ ok: false }) }
  session.result = (async (): Promise<SignInResult> => {
    try {
      const returned = await callback
      if (!returned.code) return { ok: false, message: returned.error }
      const result = await backendJson<{ credential: string; email?: string }>('/providers/oauth/antigravity/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: returned.code, code_verifier: verifier }),
      })
      saveAntigravityCredential(result.credential, result.email)
      await providerSecureStore.syncWithBackend()
      return { ok: true, account: result.email, message: 'Google Antigravity is now connected.' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Google sign-in failed.' }
    } finally {
      await cleanUp()
      session.done = true
      if (currentAntigravitySignIn === session) currentAntigravitySignIn = null
    }
  })()
  currentAntigravitySignIn = session
  shell.openExternal(url).catch(() => {})
  return { ok: true, url, message: 'Finish signing in with Google in your browser. Orbit will connect automatically.' }
}

export function awaitAntigravitySignIn(): Promise<SignInResult> {
  return currentAntigravitySignIn?.result ?? Promise.resolve({ ok: false, message: 'No Google sign-in is in progress.' })
}

export function cancelAntigravitySignIn(): void {
  currentAntigravitySignIn?.cancel('Sign-in was cancelled.')
}

// ------------------------------------------------------------------ OpenAI Codex (OAuth PKCE)

function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const RESULT_PAGE = (title: string, detail: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#0f1115;color:#e8eaed}
main{text-align:center;max-width:420px}h1{font-size:20px;margin:0 0 8px}p{opacity:.75;line-height:1.5}</style></head>
<body><main><h1>${title}</h1><p>${detail}</p></main></body></html>`

interface SignInSession {
  url: string
  done: boolean
  cancel: (reason: string) => void
  result: Promise<SignInResult>
}

export interface SignInStart {
  ok: boolean
  /** The OAuth sign-in address; it works in any browser on this computer. */
  url?: string
  message?: string
}

/** Listen on the loopback redirect for IPv4 and (when available) IPv6 "localhost". */
async function listenOnLoopback(port: number, busyMessage: string, handler: http.RequestListener): Promise<http.Server[]> {
  const servers: http.Server[] = []
  for (const host of ['127.0.0.1', '::1']) {
    const server = http.createServer(handler)
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => resolve())
      })
      servers.push(server)
    } catch (error) {
      if (host === '127.0.0.1') {
        for (const open of servers) open.close()
        const code = (error as NodeJS.ErrnoException).code
        throw new Error(code === 'EADDRINUSE' ? busyMessage : 'Orbit could not start the sign-in listener.', { cause: error })
      }
      // No IPv6 loopback on this machine: IPv4 alone is enough.
    }
  }
  return servers
}

let currentCodexSignIn: SignInSession | null = null

export function cancelOpenAICodexSignIn(): void {
  currentCodexSignIn?.cancel('Sign-in was cancelled.')
}

/**
 * Copy the pending OpenAI sign-in link. Main copies the address it generated
 * itself, so this channel cannot put arbitrary renderer text on the clipboard.
 */
export function copyOpenAICodexSignInLink(): { ok: boolean } {
  if (!currentCodexSignIn || currentCodexSignIn.done) return { ok: false }
  clipboard.writeText(currentCodexSignIn.url)
  return { ok: true }
}

/**
 * Start an OpenAI OAuth PKCE sign-in for Codex (ChatGPT Free / Plus / Pro):
 * listen on http://localhost:1455/auth/callback, open the sign-in page in the
 * default browser, and return its link immediately so the user can paste it
 * into another browser if needed. The PKCE verifier and tokens never leave main.
 */
export async function beginOpenAICodexSignIn(): Promise<SignInStart> {
  if (currentCodexSignIn && !currentCodexSignIn.done) {
    currentCodexSignIn.cancel('A new sign-in was started.')
    await currentCodexSignIn.result
  }

  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(createHash('sha256').update(verifier).digest())
  const state = base64Url(randomBytes(24))

  let settle!: (result: { code?: string; error?: string }) => void
  const callback = new Promise<{ code?: string; error?: string }>((resolve) => { settle = resolve })

  const onCallback: http.RequestListener = (request, response) => {
    const url = new URL(request.url ?? '/', `http://localhost:${CODEX_CALLBACK_PORT}`)
    if (url.pathname !== CODEX_CALLBACK_PATH) {
      response.writeHead(404).end()
      return
    }
    const send = (status: number, title: string, detail: string) => {
      response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      response.end(RESULT_PAGE(title, detail))
    }
    if (url.searchParams.get('state') !== state) {
      send(400, 'Sign-in link expired', 'Start the sign-in again from Orbit\'s Settings.')
      return
    }
    const error = url.searchParams.get('error')
    const errorDesc = url.searchParams.get('error_description')
    const code = url.searchParams.get('code')
    if (error || !code) {
      send(400, 'Sign-in was not completed', 'You can close this tab and try again from Orbit.')
      settle({
        error:
          error === 'access_denied'
            ? 'OpenAI sign-in was declined.'
            : errorDesc || 'OpenAI sign-in was not completed.',
      })
      return
    }
    send(200, 'Signed in to Orbit', 'Your ChatGPT account is now connected. You can close this tab and return to Orbit.')
    settle({ code })
  }

  let servers: http.Server[]
  try {
    servers = await listenOnLoopback(
      CODEX_CALLBACK_PORT,
      `Port ${CODEX_CALLBACK_PORT} is in use (is Codex CLI or another OpenAI sign-in open?). Close it and try again.`,
      onCallback,
    )
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'OpenAI sign-in failed.' }
  }
  const timer = setTimeout(() => settle({ error: 'OpenAI sign-in timed out. Try again.' }), SIGN_IN_TIMEOUT_MS)
  const cleanUp = async () => {
    clearTimeout(timer)
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })))
  }

  let url: string
  try {
    const port = (servers[0]!.address() as AddressInfo).port
    if (port !== CODEX_CALLBACK_PORT) throw new Error('Orbit could not start the sign-in listener.')
    url = (await backendJson<{ url: string }>('/providers/oauth/openai-codex/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code_challenge: challenge, state }),
    })).url
    if (!url.startsWith('https://auth.openai.com/')) throw new Error('Unexpected sign-in address.')
  } catch (error) {
    await cleanUp()
    return { ok: false, message: error instanceof Error ? error.message : 'OpenAI sign-in failed.' }
  }

  const session: SignInSession = { url, done: false, cancel: (reason) => settle({ error: reason }), result: Promise.resolve({ ok: false }) }
  session.result = (async (): Promise<SignInResult> => {
    try {
      const returned = await callback
      if (!returned.code) return { ok: false, message: returned.error }
      const { credential, email, plan_type: planType } = await backendJson<{
        credential: string
        email?: string
        plan_type?: string
        account_id?: string
      }>('/providers/oauth/openai-codex/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: returned.code, code_verifier: verifier }),
      })
      const existing = providerSecureStore.getAllProviders().find((provider) => provider.id === OPENAI_CODEX_PROVIDER.id)
      providerSecureStore.saveProvider({
        ...OPENAI_CODEX_PROVIDER,
        name: existing?.name || OPENAI_CODEX_PROVIDER.name,
        api_key: credential,
        account: email,
        plan: planType,
        selected_model: existing?.selected_model,
        models: existing?.models,
      })
      await providerSecureStore.syncWithBackend()
      return { ok: true, account: email, plan: planType }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'OpenAI sign-in failed.' }
    } finally {
      await cleanUp()
      session.done = true
    }
  })()
  currentCodexSignIn = session

  shell.openExternal(url).catch(() => {})
  return { ok: true, url }
}

/** The outcome of the latest sign-in started with beginOpenAICodexSignIn(). */
export async function awaitOpenAICodexSignIn(): Promise<SignInResult> {
  if (!currentCodexSignIn) return { ok: false, message: 'No OpenAI sign-in is in progress.' }
  return currentCodexSignIn.result
}
