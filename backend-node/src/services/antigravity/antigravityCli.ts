// Drives the user's installed official Google Antigravity CLI (`agy`) in
// headless mode.
//
// Orbit never requests, reads, or stores Google OAuth tokens for Antigravity:
// every request is executed by the official `agy` binary using the user's own
// login (`agy login`), keeping all authentication and network traffic inside
// Google's official runtime.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface AgyBinary {
  /** Absolute path of the executable or Windows command shim. */
  command: string
  /** A Windows `.cmd`/`.bat` shim must be started through cmd.exe. */
  viaCmd: boolean
}

export interface AgyRunResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
}

/**
 * Strip parent-process API key / Vertex overrides that would hijack the user's
 * Antigravity CLI login when Orbit is launched from another environment.
 */
const INHERITED_ENV = /^(GEMINI_API_KEY$|GOOGLE_API_KEY$|GOOGLE_GENAI_USE_VERTEXAI$|ANTIGRAVITY_API_KEY$|AGY_PARENT_|AI_AGENT$)/

export function cleanAgyEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || INHERITED_ENV.test(key.toUpperCase())) continue
    env[key] = value
  }
  return env
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

function pathEntries(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATH ?? env.Path ?? env.path ?? ''
  return raw.split(path.delimiter).map((entry) => entry.trim().replace(/^"|"$/g, '')).filter(Boolean)
}

/** Ordered locations where the official Antigravity CLI (`agy`) is installed. */
export function agyBinaryCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const home = env.USERPROFILE || env.HOME || os.homedir()
  const explicit = env.ORBIT_ANTIGRAVITY_PATH?.trim()
  const candidates: string[] = explicit ? [explicit] : []
  const onPath = pathEntries(env)

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    // Official Windows installer places agy.exe under %LOCALAPPDATA%\agy\bin.
    candidates.push(path.join(localAppData, 'agy', 'bin', 'agy.exe'))
    candidates.push(path.join(home, '.local', 'bin', 'agy.exe'))
    candidates.push(path.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.exe'))
    for (const dir of onPath) candidates.push(path.join(dir, 'agy.exe'))
    for (const dir of onPath) candidates.push(path.join(dir, 'agy.cmd'))
  } else {
    candidates.push(path.join(home, '.local', 'bin', 'agy'))
    candidates.push(path.join(home, '.agy', 'bin', 'agy'))
    for (const dir of onPath) candidates.push(path.join(dir, 'agy'))
    candidates.push('/opt/homebrew/bin/agy', '/usr/local/bin/agy')
  }
  return [...new Set(candidates)]
}

let cachedBinary: AgyBinary | null = null

/** Locate the installed `agy` CLI binary, or null when not installed. */
export function resolveAgyBinary(env: NodeJS.ProcessEnv = process.env): AgyBinary | null {
  if (cachedBinary && isFile(cachedBinary.command)) return cachedBinary
  cachedBinary = null
  for (const candidate of agyBinaryCandidates(env)) {
    if (!isFile(candidate)) continue
    cachedBinary = {
      command: candidate,
      viaCmd: process.platform === 'win32' && /\.(cmd|bat)$/i.test(candidate),
    }
    return cachedBinary
  }
  return null
}

/** Test hook: forget a previously cached binary path. */
export function resetAgyBinaryCache(): void {
  cachedBinary = null
}

export class AgyCliNotInstalledError extends Error {
  constructor() {
    super(
      'Antigravity CLI (`agy`) is not installed on this computer. Install it from https://antigravity.google/docs/cli/reference (on Windows: `irm https://antigravity.google/cli/install.ps1 | iex`), then sign in.',
    )
    this.name = 'AgyCliNotInstalledError'
  }
}

function quoteForCmd(arg: string): string {
  // cmd.exe terminates a command line on CR/LF, so only .cmd shims flatten newlines.
  return `"${arg.replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`
}

/**
 * Isolated working directory so `agy` never reads arbitrary project
 * AGENTS.md / GEMINI.md files or touches the user's files. It holds only
 * Orbit's short-lived agent definitions and its session settings file.
 */
export function agyWorkDir(): string {
  const dir = path.join(os.tmpdir(), 'orbit-antigravity')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** Where `agy` discovers workspace custom agents (`.agents/agents/<name>.md`). */
function agyAgentsDir(): string {
  const dir = path.join(agyWorkDir(), '.agents', 'agents')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const AGENT_PREFIX = 'orbit-'
const STALE_AGENT_MS = 15 * 60_000

/**
 * Session-only settings: the classic Default agent mode instead of Auto, so
 * even a future `agy` that ignored the agent's empty tool list could not act
 * without approval (headless runs refuse anything that needs approval).
 */
export function agySettingsFile(): string {
  const file = path.join(agyWorkDir(), 'orbit-settings.json')
  fs.writeFileSync(file, JSON.stringify({ agentMode: '' }), { encoding: 'utf8', mode: 0o600 })
  return file
}

export interface AgyAgent {
  /** Name passed to `agy --agent`. */
  name: string
  file: string
}

/**
 * Write a one-request custom agent whose system prompt is Orbit's own.
 *
 * `excludeDefaultComponents` drops Antigravity's built-in coding-agent prompt
 * (~15K tokens) and every built-in tool (shell, file edits, browser, web);
 * the empty lists stop the user's global rules, skills, subagents, plugins
 * and MCP servers from being inherited. The model then sees exactly what an
 * API provider would: Orbit's system prompt and the user turn. This is the
 * `agy` counterpart of Claude Code's `--system-prompt-file` + `--tools ''`.
 */
export function writeAgyAgent(systemPrompt: string): AgyAgent {
  const dir = agyAgentsDir()
  removeStaleAgyAgents(dir)
  const name = `${AGENT_PREFIX}${randomUUID()}`
  const file = path.join(dir, `${name}.md`)
  const frontmatter = [
    '---',
    `name: ${name}`,
    'description: Orbit headless text-only assistant',
    'mainAgent: true',
    'hidden: true',
    'excludeDefaultComponents: true',
    'inheritMcp: false',
    'tools: []',
    'rules: []',
    'skills: []',
    'agents: []',
    'plugins: []',
    '---',
  ].join('\n')
  // The body after the first H1 is the agent's system prompt; Orbit's own
  // headings and `---` lines inside it are kept as-is.
  fs.writeFileSync(file, `${frontmatter}\n\n# Orbit\n\n${systemPrompt}\n`, { encoding: 'utf8', mode: 0o600 })
  return { name, file }
}

/** Remove agent files a crashed or killed backend left behind. */
function removeStaleAgyAgents(dir: string): void {
  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return
  }
  const cutoff = Date.now() - STALE_AGENT_MS
  for (const entry of entries) {
    if (!entry.startsWith(AGENT_PREFIX) || !entry.endsWith('.md')) continue
    const file = path.join(dir, entry)
    try {
      if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true })
    } catch {
      // Another request may have removed it already.
    }
  }
}

function spawnAgy(binary: AgyBinary, args: string[]) {
  const options = {
    cwd: agyWorkDir(),
    env: cleanAgyEnv(),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
  }
  if (!binary.viaCmd) return spawn(binary.command, args, options)
  const commandLine = `"${[binary.command, ...args].map(quoteForCmd).join(' ')}"`
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', commandLine], {
    ...options,
    windowsVerbatimArguments: true,
  })
}

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => child.kill())
    return
  }
  child.kill()
}

const MAX_STDOUT_BYTES = 32 * 1024 * 1024

/** Strip ANSI color/cursor escape sequences from CLI output. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

/** Run the official `agy` CLI once, optionally piping `stdinText` to stdin. */
export function runAgyCli(
  args: string[],
  options: {
    stdinText?: string
    timeoutMs: number
    binary?: AgyBinary | null
  },
): Promise<AgyRunResult> {
  const binary = options.binary === undefined ? resolveAgyBinary() : options.binary
  if (!binary) return Promise.reject(new AgyCliNotInstalledError())

  const child = spawnAgy(binary, args)

  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

    const finish = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ stdout, stderr: stderr.slice(-8000), exitCode, timedOut })
    }

    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
      finish(null)
    }, options.timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length + chunk.length > MAX_STDOUT_BYTES) {
        killTree(child)
        return
      }
      stdout += chunk
    })

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-8000)
    })

    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`Could not start Antigravity CLI (\`agy\`): ${error.message}`))
    })
    child.on('close', (code) => finish(code))

    child.stdin.on('error', () => {})
    if (options.stdinText !== undefined) {
      child.stdin.write(options.stdinText)
    }
    child.stdin.end()
  })
}

const CONVERSATION_ID = /^[A-Za-z0-9-]{8,64}$/

/**
 * Delete the conversation a headless run saved (about 0.5 MB each) so Orbit's
 * one-shot requests do not pile up in `agy conversations list` and on disk.
 * Best effort: a failure only leaves the conversation behind.
 */
export async function forgetAgyConversation(conversationId: string | undefined, binary: AgyBinary | null): Promise<void> {
  if (!binary || !conversationId || !CONVERSATION_ID.test(conversationId)) return
  try {
    await runAgyCli(['conversations', 'clean', '--yes', conversationId], { timeoutMs: 20_000, binary })
  } catch {
    // Ignored on purpose.
  }
}

export interface AgyAuthStatus {
  installed: boolean
  loggedIn: boolean
  email?: string
  subscriptionType?: string
  binary?: string
}

/** `agy login --status` checks the CLI's own authentication without exposing any token. */
export async function agyAuthStatus(binary: AgyBinary | null = resolveAgyBinary()): Promise<AgyAuthStatus> {
  if (!binary) return { installed: false, loggedIn: false }

  const result = await runAgyCli(['login', '--status'], { timeoutMs: 20_000, binary })
  const combined = stripAnsi(`${result.stdout}\n${result.stderr}`).trim()

  // Try JSON output first in case `agy login --status` emits JSON.
  const start = combined.indexOf('{')
  const end = combined.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(combined.slice(start, end + 1)) as Record<string, unknown>
      const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
      const loggedIn =
        parsed.loggedIn === true ||
        parsed.logged_in === true ||
        parsed.authenticated === true ||
        (result.exitCode === 0 && parsed.loggedIn !== false && parsed.logged_in !== false && parsed.authenticated !== false)
      return {
        installed: true,
        loggedIn,
        email: str(parsed.email) ?? str(parsed.account) ?? str(parsed.emailAddress),
        subscriptionType: str(parsed.plan) ?? str(parsed.tier) ?? str(parsed.subscriptionType),
        binary: binary.command,
      }
    } catch {
      // Fall through to plain-text parsing.
    }
  }

  const emailMatch = combined.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)
  const planMatch = combined.match(/\b(?:plan|tier|subscription)\s*[:=]\s*([A-Za-z0-9 _-]{2,32})/i)
  const explicitlyLoggedOut = /\b(not (logged|signed) in|logged out|unauthenticated|authentication required)\b/i.test(combined)
  const loggedIn = !result.timedOut && result.exitCode === 0 && !explicitlyLoggedOut

  return {
    installed: true,
    loggedIn,
    email: emailMatch?.[0],
    subscriptionType: planMatch?.[1]?.trim(),
    binary: binary.command,
  }
}
