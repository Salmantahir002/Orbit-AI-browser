// Google Antigravity subscription provider: every call goes through the user's
// installed official Antigravity CLI (`agy`, see services/antigravity/antigravityCli.ts),
// so Orbit never reads, stores, or transmits Google OAuth tokens directly.
//
// Each request runs as a one-shot custom agent that carries Orbit's own system
// prompt and has no tools, with the conversation sent as one stream-json
// message on stdin. The model therefore answers exactly as it would through an
// API provider (or Claude Code): no Antigravity coding-agent prompt, no shell
// or file tools, and no command-line length limit on page content.
import fs from 'node:fs'
import { ProviderGateway, foldConversation, type ChatResult, type GatewayAttachment, type ModelInfo } from './base.js'
import {
  agyAuthStatus,
  agySettingsFile,
  forgetAgyConversation,
  resolveAgyBinary,
  runAgyCli,
  stripAnsi,
  writeAgyAgent,
  type AgyRunResult,
} from '../antigravity/antigravityCli.js'

const NOT_SIGNED_IN =
  'Authentication failed (401): Antigravity CLI is not signed in. Use "Sign in to Antigravity" in Settings, or run `agy login` in a terminal.'

const NOT_INSTALLED =
  'Antigravity CLI (`agy`) is not installed on this computer. Install it from https://antigravity.google/docs/cli/reference (on Windows: `irm https://antigravity.google/cli/install.ps1 | iex`), then sign in.'

const DEFAULT_SYSTEM_PROMPT = 'You are a helpful assistant.'

/**
 * Fold the chat into Orbit's system prompt plus one user turn, exactly as the
 * Claude Code provider does. Text files are already inside the user turn
 * (LlmProviderManager folds them in); `agy` accepts text only in headless
 * mode, so an attached image is named rather than silently dropped.
 */
export function buildAgyPrompt(
  messages: Array<{ role: string; content: string }>,
  attachments?: GatewayAttachment[],
): { system: string; prompt: string } {
  const { system, prompt } = foldConversation(messages)
  const images = (attachments ?? []).filter((att) => att.isImage).map((att) => att.name || 'image')
  if (images.length === 0) return { system, prompt }
  const note =
    `[The user attached ${images.length === 1 ? 'an image' : `${images.length} images`} (${images.join(', ')}), ` +
    'but this model is connected through the Antigravity CLI, which cannot pass images. ' +
    'If the request depends on the image, say you cannot see it and ask the user to describe it or switch to a provider that accepts images.]'
  return { system, prompt: `${note}\n\n${prompt}` }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Parse output from `agy models` into selectable ModelInfo entries.
 * Supports both JSON output (array or `{ models: [...] }`) and formatted
 * terminal tables / bulleted model lists emitted by `agy models`.
 */
export function parseAgyModelsOutput(raw: string): ModelInfo[] {
  const clean = stripAnsi(raw).trim()
  if (!clean) return []

  const models: ModelInfo[] = []
  const seen = new Set<string>()
  const add = (id: string, name?: string, description?: string) => {
    const slug = id.trim()
    if (!slug || seen.has(slug)) return
    if (/(^|-)(image|embedding)(-|$)/i.test(slug)) return
    seen.add(slug)
    models.push({
      id: slug,
      name: name?.trim() || slug,
      ...(description?.trim() ? { description: description.trim() } : {}),
    })
  }

  // 1. Try JSON payload first.
  const firstBracket = clean.search(/[{[]/)
  if (firstBracket !== -1) {
    try {
      const parsed = JSON.parse(clean.slice(firstBracket)) as unknown
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(asRecord(parsed)?.models)
          ? (asRecord(parsed)!.models as unknown[])
          : null
      if (list) {
        for (const item of list) {
          if (typeof item === 'string') {
            add(item)
            continue
          }
          const rec = asRecord(item)
          if (!rec) continue
          if (rec.disabled === true) continue
          const id =
            (typeof rec.id === 'string' && rec.id) ||
            (typeof rec.slug === 'string' && rec.slug) ||
            (typeof rec.model === 'string' && rec.model) ||
            (typeof rec.value === 'string' && rec.value) ||
            (typeof rec.name === 'string' && rec.name) ||
            ''
          const name =
            (typeof rec.displayName === 'string' && rec.displayName) ||
            (typeof rec.display_name === 'string' && rec.display_name) ||
            (typeof rec.label === 'string' && rec.label) ||
            (typeof rec.name === 'string' && rec.name) ||
            id
          const description = typeof rec.description === 'string' ? rec.description : undefined
          add(id, name, description)
        }
        return models
      }
    } catch {
      // Not JSON; parse plain text below.
    }
  }

  // 2. Parse formatted CLI text (lines like `* gemini-4-neon  Gemini 4 Neon (default)` or `gemini-4-neon - description`).
  const lines = clean.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    // Skip table borders, section headings, and CLI usage hints.
    if (/^[-─═_=+|]+$/.test(line)) continue
    if (/^(available models|models|model\s+name|usage:|run\s+`?agy|note:|tip:)/i.test(line)) continue

    // Strip leading bullets / default markers (`*`, `•`, `-`, `>`, `✓`, `●`).
    const stripped = line.replace(/^[*•\-–>✓✔●○]\s*/, '').trim()
    if (!stripped) continue

    // Match model slug (must contain at least one letter and digit or hyphen, e.g. `gemini-4-neon`, `claude-sonnet-4-6`).
    const match = stripped.match(/^([a-zA-Z][a-zA-Z0-9._:/-]*[a-zA-Z0-9])(?:\s+(?:[-–—|:]\s*)?(.*))?$/)
    if (!match) continue
    const id = match[1]!
    // Avoid mistaking single prose words without hyphens/digits/slashes for model IDs unless explicitly known aliases.
    if (!/[-._/:0-9]/.test(id) && !/^(default|auto|pro|flash|sonnet|opus|haiku)$/i.test(id)) continue
    const rest = (match[2] ?? '').trim()
    let displayName = id
    let description: string | undefined
    if (rest) {
      const split = rest.split(/\s+[-–—|]\s+|\s{2,}/)
      if (split.length >= 2) {
        displayName = split[0]!.trim() || id
        description = split
          .slice(1)
          .map((part) => part.replace(/^[-–—|:]\s*/, '').trim())
          .filter(Boolean)
          .join(' · ') || undefined
      } else if (rest.length <= 48 && !/[.!?]$/.test(rest)) {
        displayName = rest
      } else {
        description = rest
      }
    }
    add(id, displayName, description)
  }

  return models
}

export interface AgyOutput {
  text: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  conversationId?: string
  model?: string
  status?: string
  error?: string
}

/**
 * Parse `agy -p --output-format stream-json` (NDJSON `init`, `step_update`
 * and a terminal `result` event) or the single object `--output-format json`
 * prints. The `result` event's `response` is the answer; streamed
 * `agent_response` deltas are the fallback when a run ends without one.
 */
export function parseAgyOutput(raw: string): AgyOutput {
  const out: AgyOutput = { text: '', promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  const clean = stripAnsi(raw).trim()
  if (!clean) return out

  const objects: Array<Record<string, unknown>> = []
  for (const line of clean.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const rec = asRecord(JSON.parse(trimmed))
      if (rec) objects.push(rec)
    } catch {
      // Non-JSON diagnostic line.
    }
  }
  if (objects.length === 0) {
    // A pretty-printed single object, or plain text from an older `agy`.
    const first = clean.indexOf('{')
    const last = clean.lastIndexOf('}')
    let rec: Record<string, unknown> | null = null
    if (first !== -1 && last > first) {
      try {
        rec = asRecord(JSON.parse(clean.slice(first, last + 1)))
      } catch {
        rec = null
      }
    }
    if (!rec) return { ...out, text: clean }
    objects.push(rec)
  }

  let response: string | undefined
  let deltas = ''
  const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
  const readError = (value: unknown) => str(value) ?? str(asRecord(value)?.message)
  const readUsage = (usage: Record<string, unknown> | null) => {
    if (!usage) return
    const num = (...values: unknown[]) => {
      for (const value of values) if (Number.isFinite(Number(value)) && value !== undefined && value !== null) return Number(value)
      return undefined
    }
    out.promptTokens = num(usage.input_tokens, usage.prompt_tokens, usage.promptTokenCount) ?? out.promptTokens
    out.completionTokens = num(usage.output_tokens, usage.completion_tokens, usage.candidatesTokenCount) ?? out.completionTokens
    out.totalTokens = num(usage.total_tokens, usage.totalTokenCount) ?? out.promptTokens + out.completionTokens
  }

  for (const obj of objects) {
    const event = typeof obj.event === 'string' ? obj.event : typeof obj.type === 'string' ? obj.type : ''
    const init = asRecord(obj.init)
    const step = asRecord(obj.step_update)
    // stream-json nests the terminal payload in `result`; `--output-format json` prints it bare.
    const result = asRecord(obj.result) ?? (event ? null : obj)

    out.conversationId = str(obj.conversation_id) ?? str(init?.conversation_id) ?? str(result?.conversation_id) ?? out.conversationId
    out.model = str(init?.model) ?? str(result?.model) ?? str(obj.model) ?? out.model

    if (step && step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
      deltas += step.text_delta
    }
    if (result) {
      if (typeof result.status === 'string') out.status = result.status
      if (typeof result.response === 'string' && result.response) response = result.response
      out.error = readError(result.error) ?? out.error
      readUsage(asRecord(result.usage))
    } else if (typeof obj.result === 'string' && obj.result) {
      response = obj.result
    }
    if (event === 'error') out.error = readError(obj.error) ?? str(obj.message) ?? out.error
  }

  // `agy` ends every answer with a newline that an API provider would not send.
  out.text = (response ?? deltas).replace(/\s+$/, '')
  if (!out.totalTokens) out.totalTokens = out.promptTokens + out.completionTokens
  return out
}

/** Map a failed `agy` run to an error whose wording PlannerProviderError can classify. */
export function agyRunError(result: AgyRunResult, parsedError?: string): Error {
  if (result.timedOut) {
    return new Error('Antigravity CLI did not answer in time. Try again, or pick a faster model.')
  }
  const stderr = stripAnsi(result.stderr).trim().replace(/^error:\s*/i, '')
  const detail = (parsedError || stderr || 'no output').slice(0, 400)
  if (/not (logged|signed) in|unauthenticated|authentication|login required|sign in again|\b401\b|\b403\b|permission_denied|permission denied|disabled in this account|account (is )?(disabled|suspended)/i.test(detail)) {
    return new Error(`Authentication failed (401): Antigravity CLI: ${detail}`)
  }
  if (/\b429\b|rate.?limit|quota|resource.?exhausted|too many requests|usage limit|weekly limit|limit (reached|exceeded)/i.test(detail)) {
    return new Error(`Rate limit (429): Antigravity CLI reports your plan's usage limit: ${detail}`)
  }
  if (/invalid model selection|not recognized as a known model/i.test(detail)) {
    return new Error(
      `Antigravity CLI does not offer the selected model for this account. Open Settings, press "Fetch Models" and pick one again. (${detail.split('\n')[0]})`,
    )
  }
  return new Error(`Antigravity CLI error: ${detail}`)
}

export class AntigravityGateway extends ProviderGateway {
  /** The models `agy models` reports for the signed-in account, in its order. */
  async listModels(): Promise<ModelInfo[]> {
    const status = await agyAuthStatus()
    if (!status.installed) throw new Error(NOT_INSTALLED)
    if (!status.loggedIn) throw new Error(NOT_SIGNED_IN)

    const result = await runAgyCli(['models'], { timeoutMs: 30_000 })
    if (result.timedOut || (result.exitCode !== 0 && !result.stdout.trim())) {
      throw agyRunError(result)
    }

    const models = parseAgyModelsOutput(result.stdout)
    if (models.length === 0) {
      if (result.exitCode !== 0) throw agyRunError(result)
      throw new Error('Antigravity CLI (`agy models`) reported no available models for this account.')
    }
    return models
  }

  async chatCompletion(
    messages: Array<{ role: string; content: string }>,
    options: { model?: string | null; temperature?: number; maxTokens?: number; attachments?: GatewayAttachment[] } = {},
  ): Promise<ChatResult> {
    const binary = resolveAgyBinary()
    if (!binary) throw new Error(NOT_INSTALLED)
    const model = options.model || this.config.selected_model || undefined
    const { system, prompt } = buildAgyPrompt(messages, options.attachments)

    // The system prompt (tens of KB for the agent planner) lives in a private
    // agent file; the user turn goes over stdin. Nothing large touches the
    // command line, so Windows' 32K limit never truncates page content.
    const agent = writeAgyAgent(system || DEFAULT_SYSTEM_PROMPT)
    const args = [
      '--agent', agent.name,
      '--disable-slash-commands',
      '--settings', agySettingsFile(),
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
    ]
    if (model && model !== 'default') args.push('--model', model)
    // `-p` takes a value; the prompt itself arrives on stdin.
    args.push('-p=')

    let result: AgyRunResult
    try {
      result = await runAgyCli(args, {
        stdinText: `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`,
        timeoutMs: 240_000,
        binary,
      })
    } finally {
      fs.rmSync(agent.file, { force: true })
    }

    const parsed = parseAgyOutput(result.stdout)
    void forgetAgyConversation(parsed.conversationId, binary)

    const failedStatus = parsed.status !== undefined && !/^(success|ok|completed)$/i.test(parsed.status)
    if (result.timedOut || result.exitCode !== 0 || failedStatus || parsed.error) {
      throw agyRunError(result, parsed.error)
    }
    if (!parsed.text.trim()) {
      throw new Error('Antigravity CLI error: the model returned an empty response. Try again, or pick another model.')
    }

    return {
      response: parsed.text,
      model: parsed.model || model || 'antigravity',
      usage: {
        prompt_tokens: parsed.promptTokens,
        completion_tokens: parsed.completionTokens,
        total_tokens: parsed.totalTokens,
      },
      raw_response: null,
    }
  }

  async validateKey(): Promise<boolean> {
    try {
      return (await this.listModels()).length > 0
    } catch {
      return false
    }
  }
}
