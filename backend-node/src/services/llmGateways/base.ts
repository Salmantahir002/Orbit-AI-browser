// Port of backend/app/services/llm_gateways/base.py — shared types and the
// gateway contract every provider implementation follows.

export type ProviderType = 'openai_compatible' | 'anthropic' | 'gemini' | 'claude_code' | 'antigravity' | 'openai_codex'

/**
 * Subscription providers that sign in with the user's own account instead of
 * an API key. `claude_code` and `antigravity` keep no secret in Orbit at all
 * (the official `claude` and `agy` CLIs hold their own logins); `openai_codex`
 * carries its OAuth credentials in `api_key`, obtained by the Electron sign-in flow.
 */
export const KEYLESS_PROVIDER_TYPES: readonly ProviderType[] = ['claude_code', 'antigravity']

/** True when the configuration carries whatever credential its provider needs. */
export function providerHasCredentials(config: Pick<ProviderConfig, 'provider_type' | 'api_key'> | null | undefined): boolean {
  if (!config) return false
  return KEYLESS_PROVIDER_TYPES.includes(config.provider_type) || Boolean(config.api_key)
}

export interface ModelInfo {
  id: string
  name: string
  description?: string
}

export interface ProviderConfig {
  /** Unique identifier for the provider (e.g. openai, custom_ollama). */
  id: string
  /** Display name for the provider. */
  name: string
  provider_type: ProviderType
  /** Base API endpoint URL. */
  base_url?: string | null
  /** Provider API key. */
  api_key: string
  /** Whether to verify SSL certificates. */
  verify_ssl: boolean
  /** Currently selected model ID. */
  selected_model?: string | null
}

export interface ChatUsage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

export interface ChatResult {
  response: string
  model: string
  usage: ChatUsage
  raw_response?: Record<string, unknown> | null
}

export function defaultProviderConfig(partial: Pick<ProviderConfig, 'id' | 'name'> & Partial<ProviderConfig>): ProviderConfig {
  return {
    provider_type: 'openai_compatible',
    base_url: null,
    api_key: '',
    verify_ssl: true,
    selected_model: null,
    ...partial,
  }
}

export interface GatewayAttachment {
  name: string
  type: string
  data: string
  isImage: boolean
  size?: number
  textContent?: string
}

/**
 * Fold a chat into one system prompt and one user turn, for the headless
 * subscription CLIs (Claude Code, Antigravity) that accept a single turn.
 * Earlier turns travel as a `<conversation_history>` transcript ahead of the
 * latest user message, so both CLIs see a conversation the same way.
 */
export function foldConversation(messages: Array<{ role: string; content: string }>): { system: string; prompt: string } {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n').trim()
  const turns = messages.filter((m) => m.role !== 'system')
  let lastUser = -1
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role === 'user') {
      lastUser = i
      break
    }
  }
  const latest = lastUser === -1 ? '' : turns[lastUser]!.content
  const earlier = turns.filter((_, index) => index !== lastUser)
  if (earlier.length === 0) return { system, prompt: latest || 'Hello' }
  const transcript = earlier
    .map((m) => `${m.role === 'assistant' || m.role === 'model' ? 'Assistant' : 'User'}: ${m.content}`)
    .join('\n\n')
  return {
    system,
    prompt: `<conversation_history>\n${transcript}\n</conversation_history>\n\n${latest || 'Continue.'}`,
  }
}

/** Abstract interface that every LLM provider gateway must implement. */
export abstract class ProviderGateway {
  constructor(public readonly config: ProviderConfig) {}

  get id(): string {
    return this.config.id
  }

  get name(): string {
    return this.config.name
  }

  get providerType(): ProviderType {
    return this.config.provider_type
  }

  get selectedModel(): string | null | undefined {
    return this.config.selected_model
  }

  /** Fetch the live list of available models from the provider. */
  abstract listModels(): Promise<ModelInfo[]>

  /** Send a chat completion request to the provider. */
  abstract chatCompletion(
    messages: Array<{ role: string; content: string }>,
    options?: {
      model?: string | null
      temperature?: number
      maxTokens?: number
      attachments?: GatewayAttachment[]
    },
  ): Promise<ChatResult>

  /** Validate whether the credentials and endpoint are working. */
  abstract validateKey(): Promise<boolean>
}

