// OpenAI Codex / ChatGPT subscription provider (pure OAuth PKCE — no CLI required).
// `config.api_key` holds the encrypted OAuth credential bundle from Orbit's sign-in.
import { randomUUID } from 'node:crypto'
import { ProviderGateway, type ChatResult, type GatewayAttachment, type ModelInfo } from './base.js'
import {
  OPENAI_CODEX_API_BASE,
  OPENAI_CODEX_ORIGINATOR,
  OpenAICodexAuthError,
  codexClientVersion,
  codexUserAgent,
  formatCodexPlanLabel,
  getCodexSession,
  invalidateCodexAccessToken,
  type CodexSession,
} from '../openaiCodex/openaiCodexAuth.js'
import { rememberCodexUsageFromHeaders } from '../openaiCodex/openaiCodexUsage.js'

const DEFAULT_INSTRUCTIONS = 'You are a helpful AI assistant.'
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface CodexModelEntry {
  slug?: unknown
  id?: unknown
  display_name?: unknown
  name?: unknown
  description?: unknown
  visibility?: unknown
  supported_in_api?: unknown
  priority?: unknown
  max_context_window?: unknown
  context_window?: unknown
}

function isHiddenVisibility(visibility: unknown): boolean {
  if (typeof visibility !== 'string') return false
  const norm = visibility.trim().toLowerCase()
  return norm === 'hide' || norm === 'hidden' || norm === 'none'
}

/**
 * Turn a `/backend-api/codex/models` payload into the selectable model list for
 * the signed-in ChatGPT plan (Free, Go, Plus, Pro, Team, Enterprise).
 */
export function parseCodexModels(body: Record<string, unknown>): ModelInfo[] {
  const rawList = Array.isArray(body.models)
    ? (body.models as CodexModelEntry[])
    : Array.isArray(body.data)
      ? (body.data as CodexModelEntry[])
      : []

  const indexed = rawList
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => {
      if (!entry || typeof entry !== 'object') return false
      if (entry.supported_in_api === false) return false
      const slug = typeof entry.slug === 'string' ? entry.slug.trim() : typeof entry.id === 'string' ? entry.id.trim() : ''
      if (!slug) return false
      // Exclude internal harness pseudo-models (e.g. codex-auto-review) and non-chat endpoints.
      if (/(^|-)(embedding|whisper|tts|dall-e|moderation|auto-review)(-|$)/i.test(slug)) return false
      return true
    })

  const visible = indexed.filter(({ entry }) => !isHiddenVisibility(entry.visibility))
  const chosen = visible.length > 0 ? visible : indexed

  chosen.sort((a, b) => {
    const pa = typeof a.entry.priority === 'number' && Number.isFinite(a.entry.priority) ? a.entry.priority : Number.MAX_SAFE_INTEGER
    const pb = typeof b.entry.priority === 'number' && Number.isFinite(b.entry.priority) ? b.entry.priority : Number.MAX_SAFE_INTEGER
    if (pa !== pb) return pa - pb
    return a.index - b.index
  })

  const models: ModelInfo[] = []
  const seen = new Set<string>()
  for (const { entry } of chosen) {
    const id = (typeof entry.slug === 'string' ? entry.slug : String(entry.id)).trim()
    if (seen.has(id)) continue
    seen.add(id)
    const displayName =
      typeof entry.display_name === 'string' && entry.display_name.trim()
        ? entry.display_name.trim()
        : typeof entry.name === 'string' && entry.name.trim()
          ? entry.name.trim()
          : id
    const description =
      typeof entry.description === 'string' && entry.description.trim()
        ? entry.description.trim()
        : undefined
    models.push({ id, name: displayName, description })
  }
  return models
}

type CodexInputContent =
  | { type: 'input_text'; text: string }
  | { type: 'output_text'; text: string }
  | { type: 'input_image'; image_url: string }

export interface CodexInputMessage {
  type: 'message'
  role: 'user' | 'assistant'
  content: CodexInputContent[]
}

/**
 * Build OpenAI Codex Responses API payload fields:
 * - System prompts fold into top-level `instructions` (Codex rejects empty instructions).
 * - User / assistant turns become Responses API `message` items with `input_text` / `output_text` / `input_image`.
 */
export function buildCodexResponsesRequest(
  messages: Array<{ role: string; content: string }>,
  attachments: GatewayAttachment[] | undefined,
): { instructions: string; input: CodexInputMessage[] } {
  const instructions =
    messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n')
      .trim() || DEFAULT_INSTRUCTIONS

  const turns = messages.filter((m) => m.role !== 'system')
  let lastUser = -1
  turns.forEach((m, index) => {
    if (m.role === 'user') lastUser = index
  })

  const input: CodexInputMessage[] = []
  turns.forEach((m, index) => {
    const isAssistant = m.role === 'assistant' || m.role === 'model'
    if (isAssistant) {
      input.push({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: m.content }],
      })
      return
    }

    const content: CodexInputContent[] = []
    if (index === lastUser) {
      for (const att of attachments ?? []) {
        if (!att.isImage || !att.data) continue
        const imageUrl = att.data.startsWith('data:')
          ? att.data
          : `data:${att.type || 'image/jpeg'};base64,${att.data}`
        content.push({ type: 'input_image', image_url: imageUrl })
      }
    }
    content.push({ type: 'input_text', text: m.content })
    input.push({ type: 'message', role: 'user', content })
  })

  if (input.length === 0) {
    input.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] })
  }

  return { instructions, input }
}

function extractOutputTextFromItems(output: unknown): string {
  if (!Array.isArray(output)) return ''
  let combined = ''
  for (const item of output) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (record.type !== 'message') continue
    const content = Array.isArray(record.content) ? record.content : []
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const partRecord = part as Record<string, unknown>
      if ((partRecord.type === 'output_text' || partRecord.type === 'text') && typeof partRecord.text === 'string') {
        combined += partRecord.text
      }
    }
  }
  return combined
}

/** Collect answer text, model, and usage from a Codex Responses SSE stream (or plain JSON). */
export function parseCodexResponsesStream(raw: string): {
  text: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  model?: string
} {
  const events: Array<Record<string, unknown>> = []
  const lines = raw.split(/\r?\n/)
  for (const line of lines) {
    if (!line.startsWith('data:')) continue
    const json = line.slice(5).trim()
    if (!json || json === '[DONE]') continue
    try {
      const parsed = JSON.parse(json) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        events.push(parsed as Record<string, unknown>)
      }
    } catch {
      // Partial or keep-alive line.
    }
  }
  if (events.length === 0 && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        events.push(parsed as Record<string, unknown>)
      }
    } catch {
      // Not JSON either; handled as empty below.
    }
  }

  let deltaText = ''
  let fallbackText = ''
  let promptTokens = 0
  let completionTokens = 0
  let totalTokens = 0
  let model: string | undefined

  for (const event of events) {
    const type = typeof event.type === 'string' ? event.type : ''

    if (type === 'error') {
      const errObj = event.error && typeof event.error === 'object' ? (event.error as Record<string, unknown>) : null
      const msg =
        (typeof errObj?.message === 'string' && errObj.message) ||
        (typeof event.message === 'string' && event.message) ||
        'OpenAI Codex returned a stream error.'
      throw new Error(msg)
    }

    if (type === 'response.failed') {
      const resp = event.response && typeof event.response === 'object' ? (event.response as Record<string, unknown>) : null
      const errObj = resp?.error && typeof resp.error === 'object' ? (resp.error as Record<string, unknown>) : null
      const msg =
        (typeof errObj?.message === 'string' && errObj.message) ||
        'OpenAI Codex response failed.'
      throw new Error(msg)
    }

    if ((type === 'response.output_text.delta' || type === 'response.text.delta') && typeof event.delta === 'string') {
      deltaText += event.delta
      continue
    }

    if ((type === 'response.output_text.done' || type === 'response.text.done') && typeof event.text === 'string' && !deltaText) {
      fallbackText += event.text
      continue
    }

    if (type === 'response.output_item.done' && !deltaText && !fallbackText) {
      const extracted = extractOutputTextFromItems([event.item])
      if (extracted) fallbackText += extracted
      continue
    }

    // Completed / done envelope (or a plain non-SSE response object).
    const responseObj =
      (type === 'response.completed' || type === 'response.done' || type === 'response.incomplete') &&
      event.response &&
      typeof event.response === 'object'
        ? (event.response as Record<string, unknown>)
        : !type && (Array.isArray(event.output) || typeof event.output_text === 'string')
          ? event
          : null

    if (responseObj) {
      if (responseObj.status === 'failed') {
        const errObj = responseObj.error && typeof responseObj.error === 'object' ? (responseObj.error as Record<string, unknown>) : null
        throw new Error(typeof errObj?.message === 'string' ? errObj.message : 'OpenAI Codex response failed.')
      }
      if (typeof responseObj.model === 'string' && responseObj.model.trim()) {
        model = responseObj.model.trim()
      }
      const usage = responseObj.usage && typeof responseObj.usage === 'object' ? (responseObj.usage as Record<string, unknown>) : null
      if (usage) {
        promptTokens = Number(usage.input_tokens ?? usage.prompt_tokens ?? promptTokens) || promptTokens
        completionTokens = Number(usage.output_tokens ?? usage.completion_tokens ?? completionTokens) || completionTokens
        totalTokens = Number(usage.total_tokens ?? promptTokens + completionTokens) || promptTokens + completionTokens
      }
      if (!deltaText && !fallbackText) {
        if (typeof responseObj.output_text === 'string' && responseObj.output_text) {
          fallbackText = responseObj.output_text
        } else {
          const extracted = extractOutputTextFromItems(responseObj.output)
          if (extracted) fallbackText = extracted
        }
      }
    }
  }

  const text = deltaText || fallbackText
  return {
    text,
    promptTokens,
    completionTokens,
    totalTokens: totalTokens || promptTokens + completionTokens,
    model,
  }
}

async function codexErrorDetail(response: Response): Promise<{ detail: string; isUsageLimit: boolean; resetsAt?: string }> {
  const text = await response.text().catch(() => '')
  try {
    const body = JSON.parse(text) as Record<string, unknown>
    const err = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : null
    const code = String(err?.code ?? err?.type ?? body.code ?? '').toLowerCase()
    const message =
      (typeof err?.message === 'string' && err.message) ||
      (typeof body.detail === 'string' && body.detail) ||
      (typeof body.message === 'string' && body.message) ||
      text.slice(0, 300)

    const resetsAtRaw = err?.resets_at ?? body.resets_at
    let resetsAt: string | undefined
    if (typeof resetsAtRaw === 'number' && Number.isFinite(resetsAtRaw)) {
      resetsAt = new Date(resetsAtRaw * 1000).toLocaleString()
    } else if (typeof resetsAtRaw === 'string' && resetsAtRaw.trim()) {
      resetsAt = resetsAtRaw.trim()
    }
    const isUsageLimit =
      response.status === 429 ||
      /usage_limit|rate_limit|quota|too_many_requests/i.test(code) ||
      /usage limit|rate limit|quota/i.test(message)

    return { detail: message.slice(0, 300), isUsageLimit, resetsAt }
  } catch {
    return {
      detail: text.slice(0, 300),
      isUsageLimit: response.status === 429 || /rate.?limit|usage.?limit/i.test(text),
    }
  }
}

function buildCodexHeaders(session: CodexSession, accept: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.accessToken}`,
    Accept: accept,
    originator: OPENAI_CODEX_ORIGINATOR,
    'User-Agent': codexUserAgent(),
    ...extra,
  }
  if (session.accountId) {
    headers['chatgpt-account-id'] = session.accountId
  }
  return headers
}

export class OpenAICodexGateway extends ProviderGateway {
  private get credential(): string {
    const raw = (this.config.api_key ?? '').trim()
    if (!raw) throw new OpenAICodexAuthError('Sign in with OpenAI in Settings to use OpenAI Codex.')
    return raw
  }

  async listModels(): Promise<ModelInfo[]> {
    const credential = this.credential
    const url = `${OPENAI_CODEX_API_BASE}/models?client_version=${encodeURIComponent(codexClientVersion())}`

    let refreshedOnce = false
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await getCodexSession(credential, { forceRefresh: refreshedOnce })
      let response: Response
      try {
        response = await fetch(url, {
          method: 'GET',
          headers: buildCodexHeaders(session, 'application/json'),
          signal: AbortSignal.timeout(20_000),
        })
      } catch (exc) {
        throw new Error(`Could not reach OpenAI Codex: ${exc instanceof Error ? exc.message : exc}`)
      }

      if (response.status === 401 && !refreshedOnce) {
        refreshedOnce = true
        invalidateCodexAccessToken(credential)
        continue
      }
      if (response.status === 401) {
        invalidateCodexAccessToken(credential)
        throw new OpenAICodexAuthError('OpenAI rejected the Codex sign-in. Sign in again in Settings.')
      }
      if (response.status === 403) {
        const { detail } = await codexErrorDetail(response)
        const plan = formatCodexPlanLabel(session.planType)
        throw new OpenAICodexAuthError(
          `OpenAI refused Codex model access${plan ? ` for this ${plan} plan` : ''}: ${detail}`,
        )
      }
      if (response.status === 429) {
        const { detail, resetsAt } = await codexErrorDetail(response)
        throw new Error(`Rate limit (429): OpenAI Codex rate limit reached${resetsAt ? ` (resets ${resetsAt})` : ''}: ${detail}`)
      }
      if (!response.ok) {
        const { detail } = await codexErrorDetail(response)
        throw new Error(`Failed to fetch OpenAI Codex models (${response.status}): ${detail}`)
      }

      const body = (await response.json()) as Record<string, unknown>
      const models = parseCodexModels(body)
      if (models.length === 0) {
        const plan = formatCodexPlanLabel(session.planType)
        throw new Error(
          `OpenAI Codex reported no available models${plan ? ` for your ChatGPT ${plan} plan` : ' for this account'}.`,
        )
      }
      return models
    }

    throw new OpenAICodexAuthError('OpenAI rejected the Codex sign-in. Sign in again in Settings.')
  }

  async chatCompletion(
    messages: Array<{ role: string; content: string }>,
    options: { model?: string | null; temperature?: number; maxTokens?: number; attachments?: GatewayAttachment[] } = {},
  ): Promise<ChatResult> {
    const model = options.model || this.config.selected_model
    if (!model) throw new Error('Choose an OpenAI Codex model in Settings.')
    const credential = this.credential
    const { instructions, input } = buildCodexResponsesRequest(messages, options.attachments)

    // Codex backend requires store:false, stream:true, non-empty instructions,
    // and rejects temperature / max_output_tokens on subscription routes.
    const payload = {
      model,
      instructions,
      input,
      store: false,
      stream: true,
    }

    let lastError: Error | null = null
    let refreshedOnce = false
    const sessionId = randomUUID()

    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await getCodexSession(credential, { forceRefresh: refreshedOnce })
      let response: Response
      try {
        response = await fetch(`${OPENAI_CODEX_API_BASE}/responses`, {
          method: 'POST',
          headers: buildCodexHeaders(session, 'text/event-stream', {
            'Content-Type': 'application/json',
            'OpenAI-Beta': 'responses=experimental',
            session_id: sessionId,
          }),
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(180_000),
        })
      } catch (exc) {
        lastError = new Error(`OpenAI Codex is unreachable: ${exc instanceof Error ? exc.message : exc}`)
        continue
      }

      if (response.status === 401 && !refreshedOnce) {
        refreshedOnce = true
        invalidateCodexAccessToken(credential)
        attempt--
        continue
      }
      rememberCodexUsageFromHeaders(session, response.headers)
      if (response.status === 401 || response.status === 403) {
        const { detail } = await codexErrorDetail(response)
        throw new OpenAICodexAuthError(`OpenAI refused the Codex request (${response.status}): ${detail}`)
      }
      if (response.status === 429) {
        const { detail, resetsAt } = await codexErrorDetail(response)
        const plan = formatCodexPlanLabel(session.planType)
        throw new Error(
          `Rate limit (429): ChatGPT${plan ? ` ${plan}` : ''} Codex usage or rate limit reached for ${model}${resetsAt ? ` (resets ${resetsAt})` : ''}: ${detail}`,
        )
      }
      if (!response.ok) {
        const { detail, isUsageLimit, resetsAt } = await codexErrorDetail(response)
        if (isUsageLimit) {
          const plan = formatCodexPlanLabel(session.planType)
          throw new Error(
            `Rate limit (429): ChatGPT${plan ? ` ${plan}` : ''} Codex usage limit reached for ${model}${resetsAt ? ` (resets ${resetsAt})` : ''}: ${detail}`,
          )
        }
        lastError = new Error(`OpenAI Codex error (${response.status}): ${detail}`)
        if (response.status >= 500 && attempt === 0) {
          await sleep(1000)
          continue
        }
        throw lastError
      }

      const parsed = parseCodexResponsesStream(await response.text())
      if (!parsed.text.trim()) {
        lastError = new Error(`OpenAI Codex returned an empty answer from ${model}.`)
        continue
      }
      return {
        response: parsed.text,
        model: parsed.model || model,
        usage: {
          prompt_tokens: parsed.promptTokens,
          completion_tokens: parsed.completionTokens,
          total_tokens: parsed.totalTokens,
        },
        raw_response: null,
      }
    }

    throw lastError ?? new Error('OpenAI Codex request failed.')
  }

  async validateKey(): Promise<boolean> {
    try {
      return (await this.listModels()).length > 0
    } catch {
      return false
    }
  }
}
