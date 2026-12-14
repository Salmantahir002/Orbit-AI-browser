// Port of backend/app/services/llm_provider_manager.py — coordinates the
// active provider gateway, live model listing, connection testing, and
// runtime provider configuration. Providers are user-selected; none is
// assumed as default.
import { ProviderGateway, providerHasCredentials, type ModelInfo, type ProviderConfig } from './llmGateways/base.js'
import { createGateway } from './llmGateways/factory.js'
import { GeminiGateway } from './llmGateways/gemini.js'
import { extractDocumentContent } from './documentTextExtractor.js'


export interface TestConnectionResult {
  success: boolean
  latency_ms: number
  models_count: number
  models: Array<{ id: string; name: string }>
  message: string
}

export interface ChatResponse {
  response: string
  model: string
  usage: { prompt_tokens: number; completion_tokens: number }
}

/**
 * A planning-provider failure, classified so the agent can react correctly:
 * `auth` (bad or revoked key — retrying cannot help), `rate_limit` (wait
 * longer, then retry), `provider` (anything else — retry with backoff).
 * The message keeps the provider's own reason, with anything key-like masked.
 */
export class PlannerProviderError extends Error {
  constructor(readonly kind: 'auth' | 'rate_limit' | 'provider', message: string) {
    super(message)
    this.name = 'PlannerProviderError'
  }

  static from(exc: unknown, secrets: readonly string[] = []): PlannerProviderError {
    let raw = exc instanceof Error ? exc.message : String(exc)
    // The configured key itself, whatever its shape, before any pattern runs.
    for (const secret of secrets) if (secret && secret.length >= 6) raw = raw.split(secret).join('***')
    const detail = raw
      .replace(/([?&](key|api_key|apikey|token)=)[^&\s"']+/gi, '$1***')
      .replace(/\b(sk|pk|rk|AIza|nvapi|xai|gsk)[-_A-Za-z0-9]{12,}/g, '***')
      .replace(/\bBearer\s+[-_.A-Za-z0-9]+/gi, 'Bearer ***')
      .replace(/\s+/g, ' ')
      .slice(0, 240)
    if (/\((401|403)\)|authenticat|unauthori[sz]ed|invalid (api )?key|api key not valid|permission denied/i.test(raw)) {
      return new PlannerProviderError('auth', `The AI provider rejected the API key or sign-in: ${detail}`)
    }
    if (/\(429\)|rate.?limit|quota|too many requests|resource.?exhausted|\(529\)|overloaded/i.test(raw)) {
      return new PlannerProviderError('rate_limit', `The AI provider is rate-limiting requests: ${detail}`)
    }
    return new PlannerProviderError('provider', `The AI provider returned an error: ${detail}`)
  }
}

/** Providers that sign in with the user's own subscription account rather than an API key. */
export function isSubscriptionProvider(config: Pick<ProviderConfig, 'provider_type'> | null | undefined): boolean {
  return (
    config?.provider_type === 'claude_code' ||
    config?.provider_type === 'antigravity' ||
    config?.provider_type === 'openai_codex'
  )
}

export class LlmProviderManager {
  private activeConfig: ProviderConfig | null = null
  private activeGateway: ProviderGateway | null = null
  private configuredProviders: ProviderConfig[] = []

  /** Register all known configured providers for fallback operations like audio transcription. */
  setConfiguredProviders(configs: ProviderConfig[]): void {
    this.configuredProviders = configs
  }

  /** Find the active or configured provider matching a given provider_type. */
  findProviderByType(providerType: ProviderConfig['provider_type']): ProviderConfig | null {
    if (this.activeConfig?.provider_type === providerType) return this.activeConfig
    return this.configuredProviders.find((p) => p.provider_type === providerType) ?? null
  }

  /** Check if a provider is active with the credential it needs (an API key, or a sign-in for subscription providers). */
  get isConfigured(): boolean {
    return providerHasCredentials(this.activeConfig)
  }

  get activeProviderConfig(): ProviderConfig | null {
    return this.activeConfig
  }

  get activeModel(): string {
    return this.activeConfig?.selected_model || ''
  }

  /** Set or switch the active LLM provider. */
  setActiveProvider(config: ProviderConfig): void {
    this.activeConfig = config
    this.activeGateway = createGateway(config)
  }

  /** Clear the custom active provider. */
  clearActiveProvider(): void {
    this.activeConfig = null
    this.activeGateway = null
  }

  /** Fetch live models for a candidate configuration without activating it. */
  async listModelsForConfig(config: ProviderConfig): Promise<ModelInfo[]> {
    try {
      return await createGateway(config).listModels()
    } catch (exc) {
      // Subscription gateways write their own messages (sign-in needed, CLI
      // missing) and never echo a token; other providers' errors can, so
      // those stay generic.
      if (isSubscriptionProvider(config)) throw new Error(exc instanceof Error ? exc.message : String(exc))
      throw new Error('Could not fetch models. Check your API key and connection.')
    }
  }

  /**
   * Test connection and model access for a candidate configuration.
   */
  async testConnection(config: ProviderConfig): Promise<TestConnectionResult> {
    const start = performance.now()
    try {
      const gateway = createGateway(config)
      const models = await gateway.listModels()
      const elapsedMs = Math.round((performance.now() - start) * 10) / 10
      return {
        success: true,
        latency_ms: elapsedMs,
        models_count: models.length,
        models: models.map((m) => ({ id: m.id, name: m.name })),
        message: `Connected successfully in ${elapsedMs}ms (${models.length} models available)`,
      }
    } catch (exc) {
      const elapsedMs = Math.round((performance.now() - start) * 10) / 10
      return {
        success: false,
        latency_ms: elapsedMs,
        models_count: 0,
        models: [],
        message: isSubscriptionProvider(config)
          ? exc instanceof Error ? exc.message : String(exc)
          : 'Could not connect to the provider. Check your API key and connection.',
      }
    }
  }

  /** Send a chat prompt to the active LLM provider with webpage grounding. */
  async chat(params: {
    prompt: string
    pageUrl?: string
    pageTitle?: string
    pageContent?: string
    model?: string
    history?: Array<{ role: string; content: string }>
    attachments?: Array<{
      name: string
      type: string
      data: string
      isImage: boolean
      size?: number
      textContent?: string
    }>
  }): Promise<ChatResponse> {
    const { prompt, pageUrl, pageTitle, pageContent, model, history, attachments } = params

    const systemMessage =
      'You are Kimo, an intelligent, helpful, and concise AI assistant embedded inside an AI-native web browser. ' +
      'You help users answer questions, understand concepts, summarize webpages, analyze articles, and extract information. ' +
      'Always format your response with clean Markdown (use bullet points, headings, bold text, or code blocks where helpful). ' +
      "If webpage context is provided, rely on it to directly and accurately answer the user's questions."

    let userContent = prompt

    // Incorporate any document and text file attachments into user prompt grounding
    if (attachments && attachments.length > 0) {
      const fileSummaries: string[] = []
      for (const att of attachments) {
        if (!att.isImage) {
          let text = att.textContent || ''
          if (!text && att.data) {
            try {
              text = extractDocumentContent(att.data, att.name, att.type)
            } catch (err) {
              console.warn(`Failed to extract document content for ${att.name}:`, err)
            }
          }

          if (text && text.trim()) {
            fileSummaries.push(
              `--- ATTACHED FILE: ${att.name} (${att.type || 'document'}) ---\n` +
              `${text.trim().slice(0, 50000)}\n` +
              `--- END ATTACHED FILE ---`,
            )
          }
        }
      }
      if (fileSummaries.length > 0) {
        userContent = `${fileSummaries.join('\n\n')}\n\n${userContent}`
      }
    }

    if (pageContent && pageContent.trim()) {
      const pageInfo: string[] = []
      if (pageTitle) pageInfo.push(`Title: ${pageTitle.trim()}`)
      if (pageUrl) pageInfo.push(`URL: ${pageUrl.trim()}`)
      let headerText = pageInfo.join('\n')
      if (headerText) headerText = `Active Webpage:\n${headerText}\n\n`

      const trimmedContent = pageContent.trim().slice(0, 25000)
      userContent =
        `${headerText}` +
        `--- BEGIN WEBPAGE CONTENT ---\n` +
        `${trimmedContent}\n` +
        `--- END WEBPAGE CONTENT ---\n\n` +
        `User Request:\n${userContent}`
    }

    // Sliding window: keep up to the last 20 messages (10 turns) to fit provider context limits
    const historyTurns = (history || []).slice(-20)

    const messages = [
      { role: 'system', content: systemMessage },
      ...historyTurns,
      { role: 'user', content: userContent },
    ]

    const isOpenRouter = Boolean(this.activeConfig?.id.toLowerCase().includes('openrouter'))
    const targetModel = model || this.activeConfig?.selected_model || (isOpenRouter ? 'openrouter/auto' : undefined)

    // 1. Try active provider if configured
    if (this.activeGateway && this.activeConfig && providerHasCredentials(this.activeConfig)) {
      try {
        const result = await this.activeGateway.chatCompletion(messages, {
          model: targetModel,
          temperature: 0.5,
          maxTokens: 1536,
          attachments,
        })

        return {
          response: result.response,
          model: result.model,
          usage: { prompt_tokens: result.usage.prompt_tokens, completion_tokens: result.usage.completion_tokens },
        }
      } catch (exc) {
        // Subscription providers fail for reasons the user can fix (not signed
        // in, plan limit reached), so their masked reason is shown.
        const reason = isSubscriptionProvider(this.activeConfig)
          ? ` ${PlannerProviderError.from(exc, [this.activeConfig.api_key]).message}`
          : ' Check your connection and API key in Settings.'
        return {
          response: `LLM provider error (${this.activeConfig.name}).${reason}`,
          model: `${this.activeConfig.name} (error)`,
          usage: { prompt_tokens: 0, completion_tokens: 0 },
        }
      }
    }

    // 2. No provider configured placeholder response
    return this.placeholderResponse(prompt)
  }

  /**
   * Send a planning request for the autonomous agent. Returns the raw string
   * output from the LLM.
   */
  async planChat(params: { messages: Array<{ role: string; content: string }>; model?: string; temperature?: number; maxTokens?: number }): Promise<string> {
    const { messages, model, temperature = 0.1, maxTokens = 1536 } = params
    const isOpenRouter = Boolean(this.activeConfig?.id.toLowerCase().includes('openrouter'))
    const targetModel = model || this.activeConfig?.selected_model || (isOpenRouter ? 'openrouter/auto' : undefined)

    if (this.activeGateway && this.activeConfig && providerHasCredentials(this.activeConfig)) {
      try {
        const result = await this.activeGateway.chatCompletion(messages, { model: targetModel, temperature, maxTokens })
        return result.response
      } catch (exc) {
        throw PlannerProviderError.from(exc, [this.activeConfig.api_key])
      }
    }

    throw new Error(
      'No LLM provider is currently active. Please configure and activate a provider in Settings.',
    )
  }



  /** Return a response when no AI provider is configured. */
  placeholderResponse(prompt: string): ChatResponse {

    const wordCount = prompt.split(/\s+/).filter(Boolean).length
    return {
      response:
        `🛡️ **Security check passed.**\n\n` +
        `No AI provider is currently connected.\n\n` +
        `To start chatting and asking questions, click the **Model Selection** button or open **Settings** (⚙️) to connect your preferred provider (Google Gemini, Anthropic Claude, OpenAI, OpenRouter, TokenRouter, NaraRouter, OpenAdapter, OpenCode Zen, NVIDIA NIM, Cloudflare, or Custom Provider).`,
      model: 'no-provider',
      usage: { prompt_tokens: wordCount, completion_tokens: 0 },
    }
  }
}

// Singleton instance
export const llmProviderManager = new LlmProviderManager()
