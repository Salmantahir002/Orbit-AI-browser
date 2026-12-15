// Port of backend/app/api/v1/provider_routes.py — live LLM model fetching,
// testing provider connectivity, and managing the runtime active provider.
import type { FastifyInstance } from 'fastify'
import { ErrorResponseSchema } from '../schemas/common.js'
import {
  ActiveProviderInfoSchema,
  AntigravityAuthorizeRequestSchema,
  AntigravityAuthorizeResponseSchema,
  AntigravityExchangeRequestSchema,
  AntigravityExchangeResponseSchema,
  AntigravitySyncRequestSchema,
  AntigravitySyncResponseSchema,
  ClaudeCodeStatusSchema,
  FetchModelsResponseSchema,
  OpenAICodexAuthorizeRequestSchema,
  OpenAICodexAuthorizeResponseSchema,
  OpenAICodexExchangeRequestSchema,
  OpenAICodexExchangeResponseSchema,
  OpenAICodexSyncRequestSchema,
  OpenAICodexSyncResponseSchema,
  OpenAICodexUsageRequestSchema,
  OpenAICodexUsageResponseSchema,
  ProviderConfigRequestSchema,
  ProviderPresetsResponseSchema,
  TestConnectionResponseSchema,
  type OpenAICodexAuthorizeRequest,
  type OpenAICodexExchangeRequest,
  type OpenAICodexSyncRequest,
  type OpenAICodexUsageRequest,
  type AntigravityAuthorizeRequest,
  type AntigravityExchangeRequest,
  type AntigravitySyncRequest,
  type ProviderConfigRequest,
} from '../schemas/provider.schemas.js'
import { providerHasCredentials, type ProviderConfig } from '../services/llmGateways/base.js'
import {
  ANTIGRAVITY_REDIRECT_URI,
  buildAntigravityAuthorizeUrl,
  exchangeAntigravityAuthorizationCode,
  getRotatedAntigravityCredential,
} from '../services/antigravity/antigravityAuth.js'
import {
  OPENAI_CODEX_REDIRECT_URI,
  buildCodexAuthorizeUrl,
  exchangeCodexAuthorizationCode,
  getRotatedCodexCredential,
} from '../services/openaiCodex/openaiCodexAuth.js'
import { fetchOpenAICodexUsage } from '../services/openaiCodex/openaiCodexUsage.js'
import { claudeAuthStatus } from '../services/claudeCode/claudeCodeCli.js'
import { PROVIDER_PRESETS } from '../services/llmGateways/factory.js'
import { isSubscriptionProvider, llmProviderManager } from '../services/llmProviderManager.js'

/** Safely mask an API key for display, never returning the full secret. */
function maskKey(key: string): string {
  if (!key || key === 'replace_with_your_key') return ''
  if (key.length <= 8) return '••••••••'
  return `${key.slice(0, 4)}••••${key.slice(-4)}`
}

function toProviderConfig(request: ProviderConfigRequest): ProviderConfig {
  return {
    id: request.id.trim(),
    name: request.name.trim(),
    provider_type: request.provider_type ?? 'openai_compatible',
    base_url: request.base_url?.trim() || null,
    api_key: (request.api_key ?? '').trim(),
    verify_ssl: request.verify_ssl ?? true,
    selected_model: request.selected_model ?? null,
  }
}

function activeProviderInfo(config: ProviderConfig | null) {
  if (!config) {
    return {
      id: '',
      name: '',
      provider_type: '',
      base_url: null,
      is_active: false,
      is_fallback: false,
      selected_model: null,
      masked_key: '',
    }
  }
  return {
    id: config.id,
    name: config.name,
    provider_type: config.provider_type,
    base_url: config.base_url ?? null,
    is_active: true,
    is_fallback: false,
    selected_model: config.selected_model ?? null,
    masked_key: isSubscriptionProvider(config) ? '' : maskKey(config.api_key),
  }
}

export default async function providerRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/providers/presets',
    { schema: { response: { 200: ProviderPresetsResponseSchema } } },
    async () => ({ presets: PROVIDER_PRESETS }),
  )

  app.post<{ Body: ProviderConfigRequest }>(
    '/providers/models',
    {
      schema: {
        body: ProviderConfigRequestSchema,
        response: { 200: FetchModelsResponseSchema, 400: ErrorResponseSchema, 500: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      const config = toProviderConfig(request.body)
      if (!providerHasCredentials(config)) {
        const detail =
          config.provider_type === 'openai_codex'
            ? 'Sign in with OpenAI to fetch Codex models.'
            : 'API key is required to fetch models.'
        return reply.code(400).send({ detail })
      }

      try {
        const models = await llmProviderManager.listModelsForConfig(config)
        return { provider_id: config.id, models, count: models.length }
      } catch (exc) {
        const message = exc instanceof Error ? exc.message : String(exc)
        // Every gateway raises plain Error on failure (mirrors Python's ValueError) — 400.
        return reply.code(400).send({ detail: message })
      }
    },
  )

  app.post<{ Body: ProviderConfigRequest }>(
    '/providers/test',
    { schema: { body: ProviderConfigRequestSchema, response: { 200: TestConnectionResponseSchema } } },
    async (request) => {
      const config = toProviderConfig(request.body)
      const result = await llmProviderManager.testConnection(config)
      return {
        success: result.success,
        latency_ms: result.latency_ms,
        models_count: result.models_count,
        message: result.message,
        models: result.models,
      }
    },
  )

  app.post<{ Body: ProviderConfigRequest }>(
    '/providers/active',
    { schema: { body: ProviderConfigRequestSchema, response: { 200: ActiveProviderInfoSchema } } },
    async (request) => {
      const config = toProviderConfig(request.body)
      llmProviderManager.setActiveProvider(config)
      return activeProviderInfo(config)
    },
  )

  app.delete(
    '/providers/active',
    { schema: { response: { 200: ActiveProviderInfoSchema } } },
    async () => {
      llmProviderManager.clearActiveProvider()
      return activeProviderInfo(llmProviderManager.activeProviderConfig)
    },
  )

  app.get(
    '/providers/active',
    { schema: { response: { 200: ActiveProviderInfoSchema } } },
    async () => activeProviderInfo(llmProviderManager.activeProviderConfig),
  )

  // --- Subscription providers -------------------------------------------

  // Whether the Claude Code CLI is installed and signed in. Reports no token.
  app.get(
    '/providers/claude-code/status',
    { schema: { response: { 200: ClaudeCodeStatusSchema } } },
    async () => {
      const status = await claudeAuthStatus()
      return {
        installed: status.installed,
        logged_in: status.loggedIn,
        auth_method: status.authMethod,
        email: status.email,
        subscription_type: status.subscriptionType,
        binary: status.binary,
      }
    },
  )

  // Antigravity OAuth uses the registered localhost callback. Electron owns
  // the loopback listener, verifier, and state, just like the Codex flow.
  app.post<{ Body: AntigravityAuthorizeRequest }>(
    '/providers/oauth/antigravity/authorize',
    { schema: { body: AntigravityAuthorizeRequestSchema, response: { 200: AntigravityAuthorizeResponseSchema } } },
    async (request) => ({
      url: buildAntigravityAuthorizeUrl({ codeChallenge: request.body.code_challenge, state: request.body.state }),
      redirect_uri: ANTIGRAVITY_REDIRECT_URI,
    }),
  )

  app.post<{ Body: AntigravityExchangeRequest }>(
    '/providers/oauth/antigravity/exchange',
    {
      schema: {
        body: AntigravityExchangeRequestSchema,
        response: { 200: AntigravityExchangeResponseSchema, 400: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      try {
        const result = await exchangeAntigravityAuthorizationCode({ code: request.body.code, codeVerifier: request.body.code_verifier })
        return { credential: result.credential, email: result.email }
      } catch (exc) {
        return reply.code(400).send({ detail: exc instanceof Error ? exc.message : 'Antigravity sign-in failed.' })
      }
    },
  )

  app.post<{ Body: AntigravitySyncRequest }>(
    '/providers/oauth/antigravity/sync',
    { schema: { body: AntigravitySyncRequestSchema, response: { 200: AntigravitySyncResponseSchema } } },
    async (request) => {
      const updated = getRotatedAntigravityCredential(request.body.credential)
      return {
        rotated: updated.rotated,
        credential: updated.credential,
        email: updated.email,
        plan_type: updated.planType,
      }
    },
  )

  // OpenAI sign-in URL for Codex (ChatGPT Free / Plus / Pro subscription OAuth).
  // Electron owns the PKCE verifier, state and loopback listener on port 1455.
  app.post<{ Body: OpenAICodexAuthorizeRequest }>(
    '/providers/oauth/openai-codex/authorize',
    { schema: { body: OpenAICodexAuthorizeRequestSchema, response: { 200: OpenAICodexAuthorizeResponseSchema } } },
    async (request) => ({
      url: buildCodexAuthorizeUrl({ codeChallenge: request.body.code_challenge, state: request.body.state }),
      redirect_uri: OPENAI_CODEX_REDIRECT_URI,
    }),
  )

  // Exchange the OpenAI authorization code for OAuth tokens and decoded plan metadata.
  app.post<{ Body: OpenAICodexExchangeRequest }>(
    '/providers/oauth/openai-codex/exchange',
    {
      schema: {
        body: OpenAICodexExchangeRequestSchema,
        response: { 200: OpenAICodexExchangeResponseSchema, 400: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      try {
        const result = await exchangeCodexAuthorizationCode({
          code: request.body.code,
          codeVerifier: request.body.code_verifier,
        })
        return {
          credential: result.credential,
          email: result.email,
          plan_type: result.planType,
          account_id: result.accountId,
        }
      } catch (exc) {
        return reply.code(400).send({ detail: exc instanceof Error ? exc.message : 'OpenAI sign-in failed.' })
      }
    },
  )

  // Proof-of-possession check so Electron main can persist a rotated Codex refresh token.
  app.post<{ Body: OpenAICodexSyncRequest }>(
    '/providers/oauth/openai-codex/sync',
    { schema: { body: OpenAICodexSyncRequestSchema, response: { 200: OpenAICodexSyncResponseSchema } } },
    async (request) => {
      const updated = getRotatedCodexCredential(request.body.credential)
      return {
        rotated: updated.rotated,
        credential: updated.credential,
        email: updated.email,
        plan_type: updated.planType,
      }
    },
  )

  // Live ChatGPT Codex plan usage & remaining rate-limit windows (monthly / 5-hour / weekly).
  app.post<{ Body: OpenAICodexUsageRequest }>(
    '/providers/oauth/openai-codex/usage',
    {
      schema: {
        body: OpenAICodexUsageRequestSchema,
        response: { 200: OpenAICodexUsageResponseSchema, 400: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      const credential =
        request.body?.credential?.trim() ||
        llmProviderManager.findProviderByType('openai_codex')?.api_key?.trim() ||
        ''
      if (!credential) {
        return reply.code(400).send({ detail: 'Sign in with OpenAI to check Codex usage.' })
      }
      try {
        return await fetchOpenAICodexUsage(credential)
      } catch (exc) {
        return reply.code(400).send({ detail: exc instanceof Error ? exc.message : 'Could not load OpenAI Codex usage.' })
      }
    },
  )

  app.post<{ Body: { providers: ProviderConfigRequest[] } }>(
    '/providers/configured',
    async (request) => {
      const providers = (request.body?.providers || []).map(toProviderConfig)
      llmProviderManager.setConfiguredProviders(providers)
      return { success: true, count: providers.length }
    },
  )
}
