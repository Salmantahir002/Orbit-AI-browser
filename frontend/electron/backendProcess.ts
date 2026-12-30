import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Owns the lifecycle of the local Node/Fastify backend for the packaged app and
 * for the e2e harness (both launch `dist-electron/main.js` directly, with no
 * `concurrently` wrapper to start a backend for them).
 *
 * In `npm run dev` the `concurrently` script already runs `npm run backend`, so
 * this module deliberately no-ops when PROMPT_DEFENSE_DEV=true to avoid two
 * backends fighting over port 8000.
 *
 * The backend is spawned with Electron's own bundled Node runtime via
 * ELECTRON_RUN_AS_NODE, so the installed application never needs a system
 * Node.js. Startup is best-effort: the renderer already degrades gracefully when
 * the backend is unreachable, so a failed spawn or health check is logged, not
 * fatal.
 */

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const BACKEND_PORT = 8000
const HEALTH_URL = `http://127.0.0.1:${BACKEND_PORT}/api/v1/health`
// Cold Windows boots can spend well over 15 s loading the DL model (antivirus scanning the
// bundled runtime and model weights), so wait long enough for the backend to listen.
const HEALTH_TIMEOUT_MS = 60_000
const HEALTH_POLL_INTERVAL_MS = 500
const MAX_UNEXPECTED_RESTARTS = 1

type BackendHealthyHandler = () => void | Promise<void>

let child: ChildProcess | null = null
let unexpectedRestartsLeft = MAX_UNEXPECTED_RESTARTS
// The child process whose /health has already triggered the healthy handler; identity
// comparison keeps concurrent health waits or a restarted process from syncing twice.
let healthyChild: ChildProcess | null = null
let onHealthy: BackendHealthyHandler | null = null

/** Resolves the compiled backend entrypoint for dev-unpackaged vs installed layouts. */
function resolveBackendEntry(): string {
  if (app.isPackaged) {
    // electron-builder copies backend-node/dist -> resources/backend/dist (see electron-builder.yml).
    return path.join(process.resourcesPath, 'backend', 'dist', 'server.js')
  }
  // __dirname === frontend/dist-electron ; backend lives at repo/backend-node.
  return path.join(__dirname, '..', '..', 'backend-node', 'dist', 'server.js')
}

async function waitForHealth(spawned: ChildProcess): Promise<boolean> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  while (Date.now() < deadline) {
    // The process died or was stopped/replaced; stop polling and let the caller decide.
    if (child !== spawned) return false
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), HEALTH_POLL_INTERVAL_MS)
    try {
      const response = await fetch(HEALTH_URL, { signal: controller.signal })
      if (response.ok) return true
    } catch {
      // not up yet
    } finally {
      clearTimeout(timeout)
    }
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_INTERVAL_MS))
  }
  return false
}

async function runHealthyHandler(): Promise<void> {
  if (!onHealthy) return
  try {
    await onHealthy()
  } catch (error) {
    console.warn('[backend] healthy handler failed:', error)
  }
}

async function waitUntilHealthy(spawned: ChildProcess): Promise<boolean> {
  const healthy = await waitForHealth(spawned)
  if (!healthy) {
    console.warn('[backend] did not answer /health in time — continuing anyway')
    return false
  }
  if (healthyChild !== spawned) {
    healthyChild = spawned
    console.log('[backend] healthy')
    await runHealthyHandler()
  }
  return true
}

function spawnBackend(): ChildProcess {
  const entry = resolveBackendEntry()
  console.log(`[backend] starting ${entry}`)

  const spawned = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      APP_ENV: 'production',
      PORT: String(BACKEND_PORT),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child = spawned

  spawned.stdout?.on('data', (buf: Buffer) => process.stdout.write(`[backend] ${buf}`))
  spawned.stderr?.on('data', (buf: Buffer) => process.stderr.write(`[backend] ${buf}`))

  // Without a listener a failed spawn (e.g. the entry file is missing) is an unhandled 'error'
  // event, which takes the whole main process down instead of degrading to "backend not reachable".
  spawned.on('error', (error) => {
    console.warn('[backend] failed to start:', error)
    if (child === spawned) child = null
  })

  // stopBackend lets go of the process before killing it, so a process still held here exited on
  // its own. Comparing identities also keeps a late exit from clearing a backend started since.
  spawned.on('exit', (code, signal) => {
    if (child !== spawned) return
    console.warn(`[backend] exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`)
    child = null
    if (healthyChild === spawned) healthyChild = null
    // Recover once from a crash mid-session; a second failure is left for the next launch.
    if (unexpectedRestartsLeft > 0) {
      unexpectedRestartsLeft -= 1
      console.warn('[backend] restarting backend once')
      const restarted = spawnBackend()
      // On success this re-runs the healthy handler (e.g. provider sync for the fresh process).
      void waitUntilHealthy(restarted)
    }
  })

  return spawned
}

/**
 * Starts the backend (packaged / e2e only) and waits up to HEALTH_TIMEOUT_MS for it to answer
 * /health. `onHealthyHandler` is invoked whenever a spawned backend becomes healthy, including
 * after the one automatic restart. Returns false if the backend has not answered /health yet.
 */
export async function startBackend(onHealthyHandler?: BackendHealthyHandler): Promise<boolean> {
  if (onHealthyHandler) onHealthy = onHealthyHandler
  if (process.env.PROMPT_DEFENSE_DEV === 'true') {
    console.log('[backend] dev mode — backend managed by the concurrently script, not spawning')
    await runHealthyHandler()
    return true
  }
  if (child) return waitUntilHealthy(child)
  return waitUntilHealthy(spawnBackend())
}

/**
 * Waits one more HEALTH_TIMEOUT_MS for the currently running backend to answer /health.
 * Does not spawn a new process; used by callers to keep retrying after an initial timeout.
 */
export async function waitForBackendHealthy(): Promise<boolean> {
  if (process.env.PROMPT_DEFENSE_DEV === 'true') return true
  const running = child
  return running ? waitUntilHealthy(running) : false
}

/**
 * Stops the backend on app shutdown. Safe to call more than once. The promise settles once the
 * process has exited (or after `timeoutMs`), which an update install waits for: the installer
 * replaces Orbit.exe and the backend's native modules, and Windows cannot replace a file in use.
 */
export function stopBackend(timeoutMs = 3_000): Promise<void> {
  const running = child
  child = null
  if (!running || running.exitCode !== null || running.signalCode !== null) return Promise.resolve()
  console.log('[backend] stopping')
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, timeoutMs)
    running.once('exit', () => { clearTimeout(timeout); resolve() })
    running.kill()
  })
}
