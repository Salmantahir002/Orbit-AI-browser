// Drives the user's installed Claude Code CLI (`claude`) in headless mode.
//
// Orbit never reads or sends Claude Code's OAuth tokens itself: every request
// is made by the official CLI with the user's own login, so a Pro/Max
// subscription works without an API key and without a local proxy server.
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface ClaudeBinary {
  /** Absolute path of the executable or Windows command shim. */
  command: string
  /** A Windows `.cmd`/`.bat` shim (npm install) must be started through cmd.exe. */
  viaCmd: boolean
}

export interface ClaudeRunResult {
  /** Every stdout line that parsed as a JSON object, in order. */
  messages: Array<Record<string, unknown>>
  stderr: string
  exitCode: number | null
  timedOut: boolean
}

/**
 * Environment variables a parent Claude Code / Agent SDK session sets for its
 * own children. Inherited, they switch the CLI into host-managed or minimal
 * modes (CLAUDE_CODE_SIMPLE ignores the OAuth login entirely), so they are
 * removed. ANTHROPIC_* goes too: an inherited API key or base URL would bypass
 * the subscription this provider exists to use. CLAUDE_CONFIG_DIR is kept.
 */
const INHERITED_ENV = /^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|ANTHROPIC_|CLAUDE_PID$|CLAUDE_EFFORT$|CLAUDE_PREVIEW_|AI_AGENT$)/

export function cleanClaudeEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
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

/** Ordered places the CLI is installed by its native installer, npm, or Homebrew. */
export function claudeBinaryCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const home = env.USERPROFILE || env.HOME || os.homedir()
  const explicit = env.ORBIT_CLAUDE_PATH?.trim()
  const candidates: string[] = explicit ? [explicit] : []
  const onPath = pathEntries(env)
  if (platform === 'win32') {
    candidates.push(path.join(home, '.local', 'bin', 'claude.exe'))
    for (const dir of onPath) candidates.push(path.join(dir, 'claude.exe'))
    // npm global installs leave a command shim; native executables are preferred above.
    if (env.APPDATA) candidates.push(path.join(env.APPDATA, 'npm', 'claude.cmd'))
    for (const dir of onPath) candidates.push(path.join(dir, 'claude.cmd'))
  } else {
    candidates.push(path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'))
    for (const dir of onPath) candidates.push(path.join(dir, 'claude'))
    candidates.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude')
  }
  return [...new Set(candidates)]
}

let cachedBinary: ClaudeBinary | null = null

/** Locate the Claude Code CLI, or null when it is not installed. */
export function resolveClaudeBinary(env: NodeJS.ProcessEnv = process.env): ClaudeBinary | null {
  if (cachedBinary && isFile(cachedBinary.command)) return cachedBinary
  cachedBinary = null
  for (const candidate of claudeBinaryCandidates(env)) {
    if (!isFile(candidate)) continue
    cachedBinary = { command: candidate, viaCmd: process.platform === 'win32' && /\.(cmd|bat)$/i.test(candidate) }
    return cachedBinary
  }
  return null
}

/** Test hook: forget a previously found binary. */
export function resetClaudeBinaryCache(): void {
  cachedBinary = null
}

export class ClaudeCliNotInstalledError extends Error {
  constructor() {
    super('Claude Code is not installed. Install it from https://claude.com/claude-code (or `npm install -g @anthropic-ai/claude-code`), then sign in.')
    this.name = 'ClaudeCliNotInstalledError'
  }
}

/** Quote one argument for a cmd.exe command line (used only for npm `.cmd` shims). */
function quoteForCmd(arg: string): string {
  return `"${arg.replace(/"/g, '""')}"`
}

/**
 * Directory the CLI runs in. It is empty apart from short-lived system-prompt
 * files, so no project CLAUDE.md or settings can be picked up from the cwd.
 */
export function claudeWorkDir(): string {
  const dir = path.join(os.tmpdir(), 'orbit-claude-code')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** Start the CLI with a scrubbed environment in Orbit's empty work directory. */
function spawnClaude(binary: ClaudeBinary, args: string[]) {
  const options = { cwd: claudeWorkDir(), env: cleanClaudeEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'] }
  if (!binary.viaCmd) return spawn(binary.command, args, options)
  const commandLine = `"${[binary.command, ...args].map(quoteForCmd).join(' ')}"`
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', commandLine], { ...options, windowsVerbatimArguments: true })
}

/**
 * Stop a run and everything it started. Through an npm `.cmd` shim the child
 * is cmd.exe, and killing only it would leave the real CLI running.
 */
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

/**
 * Run the CLI once, write `stdinLines` (newline-delimited JSON) and close
 * stdin, then collect stream-json output until the process exits.
 * `stopWhen` ends the run early (the process is killed) once it returns true.
 */
export function runClaudeCli(
  args: string[],
  options: {
    stdinLines?: string[]
    timeoutMs: number
    stopWhen?: (message: Record<string, unknown>) => boolean
    binary?: ClaudeBinary | null
  },
): Promise<ClaudeRunResult> {
  const binary = options.binary === undefined ? resolveClaudeBinary() : options.binary
  if (!binary) return Promise.reject(new ClaudeCliNotInstalledError())

  const child = spawnClaude(binary, args)

  return new Promise((resolve, reject) => {
    const messages: Array<Record<string, unknown>> = []
    let buffer = ''
    let stdoutBytes = 0
    let stderr = ''
    let timedOut = false
    let settled = false

    const finish = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (buffer.trim()) parseLine(buffer)
      resolve({ messages, stderr: stderr.slice(-4000), exitCode, timedOut })
    }

    const parseLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) return
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const message = parsed as Record<string, unknown>
          messages.push(message)
          if (options.stopWhen?.(message)) {
            killTree(child)
            finish(0)
          }
        }
      } catch {
        // Non-JSON diagnostics are ignored; errors arrive as JSON result messages.
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
      finish(null)
    }, options.timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        killTree(child)
        return
      }
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1 && !settled) {
        parseLine(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-8000)
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`Could not start Claude Code: ${error.message}`))
    })
    child.on('close', (code) => finish(code))

    // EPIPE when the CLI exits before reading stdin is reported through 'close'.
    child.stdin.on('error', () => {})
    for (const line of options.stdinLines ?? []) child.stdin.write(line + '\n')
    child.stdin.end()
  })
}

/** Flags shared by every headless run: no tools, no user/project customisation, nothing saved. */
export const HEADLESS_FLAGS: readonly string[] = [
  '-p',
  '--safe-mode',
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--verbose',
  '--tools', '',
  '--strict-mcp-config',
  '--setting-sources', '',
  '--no-session-persistence',
  '--disable-slash-commands',
]

export interface ClaudeAuthStatus {
  installed: boolean
  loggedIn: boolean
  authMethod?: string
  email?: string
  subscriptionType?: string
  binary?: string
}

/** `claude auth status` reports the CLI's own login without exposing any token. */
export async function claudeAuthStatus(binary: ClaudeBinary | null = resolveClaudeBinary()): Promise<ClaudeAuthStatus> {
  if (!binary) return { installed: false, loggedIn: false }
  const result = await runRaw(binary, ['auth', 'status'], 20_000)
  const start = result.indexOf('{')
  const end = result.lastIndexOf('}')
  let parsed: Record<string, unknown> = {}
  if (start !== -1 && end > start) {
    try {
      parsed = JSON.parse(result.slice(start, end + 1)) as Record<string, unknown>
    } catch {
      parsed = {}
    }
  }
  const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  return {
    installed: true,
    loggedIn: parsed.loggedIn === true,
    authMethod: str(parsed.authMethod),
    email: str(parsed.email) ?? str(parsed.emailAddress),
    subscriptionType: str(parsed.subscriptionType),
    binary: binary.command,
  }
}

/** Run a short non-JSON-lines command and return its stdout. */
function runRaw(binary: ClaudeBinary, args: string[], timeoutMs: number): Promise<string> {
  const child = spawnClaude(binary, args)
  return new Promise((resolve, reject) => {
    let stdout = ''
    const timer = setTimeout(() => killTree(child), timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-64_000)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new Error(`Could not start Claude Code: ${error.message}`))
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(stdout)
    })
    child.stdin.end()
  })
}
