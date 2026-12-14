// Claude Code subscription provider: every call goes through the user's own
// installed Claude Code CLI (see services/claudeCode/claudeCodeCli.ts), so a
// Claude Pro/Max plan is used with no API key, no extra login and no proxy.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ProviderGateway, foldConversation, type ChatResult, type GatewayAttachment, type ModelInfo } from './base.js'
import {
  HEADLESS_FLAGS,
  claudeAuthStatus,
  claudeWorkDir,
  runClaudeCli,
  type ClaudeRunResult,
} from '../claudeCode/claudeCodeCli.js'

const NOT_SIGNED_IN =
  'Authentication failed (401): Claude Code is not signed in. Use "Sign in to Claude Code" in Settings, or run `claude auth login` in a terminal.'

const DEFAULT_SYSTEM_PROMPT = 'You are a helpful assistant.'

/** Shape of one entry in the CLI's `initialize` response (its /model picker). */
interface CliModelEntry {
  value?: unknown
  resolvedModel?: unknown
  displayName?: unknown
  description?: unknown
}

/** Map a failed run to an error whose wording PlannerProviderError can classify. */
export function claudeRunError(result: ClaudeRunResult): Error {
  const resultMessage = result.messages.find((message) => message.type === 'result')
  const assistantError = result.messages
    .filter((message) => message.type === 'assistant')
    .map((message) => message.error)
    .find((value) => typeof value === 'string') as string | undefined
  const text = String(resultMessage?.result ?? '').trim() || result.stderr.trim() || 'no output'
  const status = Number(resultMessage?.api_error_status ?? 0)

  if (result.timedOut) return new Error('Claude Code did not answer in time. Try again, or pick a faster model.')
  if (assistantError === 'authentication_failed' || status === 401 || /authenticat|not logged in|log in|oauth/i.test(text)) {
    return new Error(NOT_SIGNED_IN)
  }
  if (assistantError === 'rate_limit' || status === 429 || /rate.?limit|usage limit|limit reached|too many requests/i.test(text)) {
    return new Error(`Rate limit (429): Claude Code reports your plan's usage limit: ${text}`)
  }
  if (status === 529 || /overloaded/i.test(text)) return new Error(`Claude is overloaded (529): ${text}`)
  return new Error(`Claude Code error${status ? ` (${status})` : ''}: ${text.slice(0, 300)}`)
}

/** Fold prior turns into one prompt: a headless run accepts a single user turn. */
export const buildClaudePrompt = foldConversation

function imageBlocks(attachments: GatewayAttachment[] | undefined): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = []
  for (const att of attachments ?? []) {
    if (!att.isImage || !att.data) continue
    const match = att.data.match(/^data:([^;]+);base64,(.+)$/)
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: match ? match[1] : att.type || 'image/jpeg', data: match ? match[2] : att.data },
    })
  }
  return blocks
}

export class ClaudeCodeGateway extends ProviderGateway {
  /** The models Claude Code itself offers this account, read from its `initialize` handshake. */
  async listModels(): Promise<ModelInfo[]> {
    const status = await claudeAuthStatus()
    if (!status.installed) {
      throw new Error('Claude Code is not installed on this computer. Install it from https://claude.com/claude-code, then sign in.')
    }
    if (!status.loggedIn) throw new Error(NOT_SIGNED_IN)

    const result = await runClaudeCli(HEADLESS_FLAGS as string[], {
      stdinLines: [JSON.stringify({ type: 'control_request', request_id: 'orbit-models', request: { subtype: 'initialize' } })],
      timeoutMs: 45_000,
      stopWhen: (message) => message.type === 'control_response',
    })
    const response = result.messages.find((message) => message.type === 'control_response')?.response as
      | Record<string, unknown>
      | undefined
    const payload = response?.response as Record<string, unknown> | undefined
    if (!payload || response?.subtype !== 'success' || !Array.isArray(payload.models)) {
      throw new Error('Claude Code did not report its models. Update Claude Code (`claude update`) and try again.')
    }

    const models: ModelInfo[] = []
    const seen = new Set<string>()
    for (const entry of payload.models as CliModelEntry[]) {
      const id = typeof entry.value === 'string' ? entry.value.trim() : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      const display = typeof entry.displayName === 'string' && entry.displayName ? entry.displayName : id
      const resolved = typeof entry.resolvedModel === 'string' ? entry.resolvedModel : ''
      models.push({
        id,
        name: resolved && resolved !== id ? `${display} (${resolved})` : display,
        description: typeof entry.description === 'string' ? entry.description : undefined,
      })
    }
    if (models.length === 0) throw new Error('Claude Code reported no models for this account.')
    // Keep Claude Code's own order: it lists the recommended default first.
    return models
  }

  async chatCompletion(
    messages: Array<{ role: string; content: string }>,
    options: { model?: string | null; temperature?: number; maxTokens?: number; attachments?: GatewayAttachment[] } = {},
  ): Promise<ChatResult> {
    const model = options.model || this.config.selected_model || 'default'
    const { system, prompt } = buildClaudePrompt(messages)

    // The planner's system prompt is tens of KB: far past the Windows command-line
    // limit, so it always travels in a private file that is removed afterwards.
    const systemFile = path.join(claudeWorkDir(), `system-${randomUUID()}.txt`)
    fs.writeFileSync(systemFile, system || DEFAULT_SYSTEM_PROMPT, { encoding: 'utf8', mode: 0o600 })

    const userMessage = {
      type: 'user',
      message: { role: 'user', content: [...imageBlocks(options.attachments), { type: 'text', text: prompt }] },
      parent_tool_use_id: null,
      session_id: '',
    }

    let result: ClaudeRunResult
    try {
      result = await runClaudeCli([...HEADLESS_FLAGS, '--model', model, '--system-prompt-file', systemFile], {
        stdinLines: [JSON.stringify(userMessage)],
        timeoutMs: 240_000,
      })
    } finally {
      fs.rmSync(systemFile, { force: true })
    }

    const final = result.messages.find((message) => message.type === 'result')
    if (!final || final.is_error === true || result.timedOut) throw claudeRunError(result)

    let text = typeof final.result === 'string' ? final.result : ''
    if (!text) {
      text = result.messages
        .filter((message) => message.type === 'assistant')
        .flatMap((message) => ((message.message as Record<string, unknown> | undefined)?.content as Array<Record<string, unknown>>) ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => String(block.text ?? ''))
        .join('')
    }

    const init = result.messages.find((message) => message.type === 'system' && message.subtype === 'init')
    const usage = (final.usage as Record<string, unknown> | undefined) ?? {}
    const promptTokens =
      Number(usage.input_tokens ?? 0) + Number(usage.cache_creation_input_tokens ?? 0) + Number(usage.cache_read_input_tokens ?? 0)
    const completionTokens = Number(usage.output_tokens ?? 0)
    return {
      response: text,
      model: typeof init?.model === 'string' ? init.model : model,
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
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
