// Port of backend/app/schemas/provider_schemas.py.
import { Type, type Static } from '@sinclair/typebox'

export const ProviderTypeSchema = Type.Union([
  Type.Literal('openai_compatible'),
  Type.Literal('anthropic'),
  Type.Literal('gemini'),
  Type.Literal('claude_code'),
  Type.Literal('antigravity'),
  Type.Literal('openai_codex'),
])

export const ModelInfoSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  description: Type.Optional(Type.String()),
})

export const ProviderConfigRequestSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  provider_type: Type.Optional(ProviderTypeSchema),
  base_url: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  api_key: Type.Optional(Type.String()),
  verify_ssl: Type.Optional(Type.Boolean()),
  selected_model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
})

export const FetchModelsResponseSchema = Type.Object({
  provider_id: Type.String(),
  models: Type.Array(ModelInfoSchema),
  count: Type.Integer(),
})

export const TestConnectionResponseSchema = Type.Object({
  success: Type.Boolean(),
  latency_ms: Type.Number(),
  models_count: Type.Integer(),
  message: Type.String(),
  models: Type.Array(ModelInfoSchema),
})

export const ActiveProviderInfoSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  provider_type: Type.String(),
  base_url: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  is_active: Type.Boolean(),
  is_fallback: Type.Boolean(),
  selected_model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  masked_key: Type.String(),
})

export const ProviderPresetsResponseSchema = Type.Object({
  presets: Type.Array(Type.Record(Type.String(), Type.Unknown())),
})

export const ClaudeCodeStatusSchema = Type.Object({
  installed: Type.Boolean(),
  logged_in: Type.Boolean(),
  auth_method: Type.Optional(Type.String()),
  email: Type.Optional(Type.String()),
  subscription_type: Type.Optional(Type.String()),
  binary: Type.Optional(Type.String()),
})

export const OpenAICodexAuthorizeRequestSchema = Type.Object({
  code_challenge: Type.String({ minLength: 43, maxLength: 128 }),
  state: Type.String({ minLength: 16, maxLength: 512 }),
})

export const OpenAICodexAuthorizeResponseSchema = Type.Object({
  url: Type.String(),
  redirect_uri: Type.String(),
})

export const OpenAICodexExchangeRequestSchema = Type.Object({
  code: Type.String({ minLength: 1, maxLength: 4096 }),
  code_verifier: Type.String({ minLength: 43, maxLength: 128 }),
})

export const OpenAICodexExchangeResponseSchema = Type.Object({
  credential: Type.String(),
  email: Type.Optional(Type.String()),
  plan_type: Type.Optional(Type.String()),
  account_id: Type.Optional(Type.String()),
})

export const OpenAICodexSyncRequestSchema = Type.Object({
  credential: Type.String({ minLength: 1, maxLength: 16384 }),
})

export const OpenAICodexSyncResponseSchema = Type.Object({
  rotated: Type.Boolean(),
  credential: Type.Optional(Type.String()),
  email: Type.Optional(Type.String()),
  plan_type: Type.Optional(Type.String()),
})

export const OpenAICodexUsageWindowSchema = Type.Object({
  id: Type.String(),
  label: Type.String(),
  used_percent: Type.Number(),
  remaining_percent: Type.Number(),
  window_seconds: Type.Optional(Type.Integer()),
  reset_at: Type.Optional(Type.Integer()),
  reset_after_seconds: Type.Optional(Type.Integer()),
  limit_reached: Type.Optional(Type.Boolean()),
})

export const OpenAICodexCreditsSchema = Type.Object({
  has_credits: Type.Boolean(),
  unlimited: Type.Boolean(),
  balance: Type.Optional(Type.String()),
})

export const OpenAICodexUsageRequestSchema = Type.Object({
  credential: Type.Optional(Type.String({ minLength: 1, maxLength: 16384 })),
})

export const OpenAICodexUsageResponseSchema = Type.Object({
  plan_type: Type.Optional(Type.String()),
  email: Type.Optional(Type.String()),
  allowed: Type.Boolean(),
  limit_reached: Type.Boolean(),
  windows: Type.Array(OpenAICodexUsageWindowSchema),
  credits: Type.Optional(OpenAICodexCreditsSchema),
  fetched_at: Type.String(),
})

export const AntigravityAuthorizeRequestSchema = Type.Object({
  code_challenge: Type.String({ minLength: 43, maxLength: 128 }),
  state: Type.String({ minLength: 16, maxLength: 512 }),
})

export const AntigravityAuthorizeResponseSchema = Type.Object({
  url: Type.String(),
  redirect_uri: Type.String(),
})

export const AntigravityExchangeRequestSchema = Type.Object({
  code: Type.String({ minLength: 1, maxLength: 4096 }),
  code_verifier: Type.String({ minLength: 43, maxLength: 128 }),
})

export const AntigravityExchangeResponseSchema = Type.Object({
  credential: Type.String(),
  email: Type.Optional(Type.String()),
})

export const AntigravitySyncRequestSchema = Type.Object({
  credential: Type.String({ minLength: 1, maxLength: 16384 }),
})

export const AntigravitySyncResponseSchema = Type.Object({
  rotated: Type.Boolean(),
  credential: Type.Optional(Type.String()),
  email: Type.Optional(Type.String()),
  plan_type: Type.Optional(Type.String()),
})

export type ProviderConfigRequest = Static<typeof ProviderConfigRequestSchema>
export type FetchModelsResponse = Static<typeof FetchModelsResponseSchema>
export type TestConnectionResponse = Static<typeof TestConnectionResponseSchema>
export type ActiveProviderInfo = Static<typeof ActiveProviderInfoSchema>
export type ProviderPresetsResponse = Static<typeof ProviderPresetsResponseSchema>
export type OpenAICodexAuthorizeRequest = Static<typeof OpenAICodexAuthorizeRequestSchema>
export type OpenAICodexExchangeRequest = Static<typeof OpenAICodexExchangeRequestSchema>
export type OpenAICodexSyncRequest = Static<typeof OpenAICodexSyncRequestSchema>
export type OpenAICodexUsageRequest = Static<typeof OpenAICodexUsageRequestSchema>
export type AntigravityAuthorizeRequest = Static<typeof AntigravityAuthorizeRequestSchema>
export type AntigravityExchangeRequest = Static<typeof AntigravityExchangeRequestSchema>
export type AntigravitySyncRequest = Static<typeof AntigravitySyncRequestSchema>
