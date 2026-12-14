/**
 * Types for the Multi-Provider AI Gateway system in PromptGuard.
 */

export type ProviderApiType = 'openai_compatible' | 'anthropic' | 'gemini' | 'claude_code' | 'antigravity' | 'openai_codex'

/** Provider types that sign in with the user's own subscription instead of an API key. */
export const SUBSCRIPTION_PROVIDER_TYPES: readonly ProviderApiType[] = ['claude_code', 'antigravity', 'openai_codex']

export function isSubscriptionProvider(type: ProviderApiType | string | undefined): boolean {
  return SUBSCRIPTION_PROVIDER_TYPES.includes(type as ProviderApiType)
}

export interface ClaudeCodeStatus {
  installed: boolean
  logged_in: boolean
  auth_method?: string
  email?: string
  subscription_type?: string
  binary?: string
}

export interface AntigravityStatus {
  installed: boolean
  logged_in: boolean
  email?: string
  subscription_type?: string
  binary?: string
}

export interface SignInStart {
  ok: boolean
  /** OAuth sign-in address; it works in any browser on this computer. */
  url?: string
  message?: string
}

export interface SignInResult {
  ok: boolean
  account?: string
  plan?: string
  message?: string
}

export interface CodexUsageWindow {
  id: string
  label: string
  used_percent: number
  remaining_percent: number
  window_seconds?: number
  reset_at?: number
  reset_after_seconds?: number
  limit_reached?: boolean
}

export interface CodexCreditsInfo {
  has_credits: boolean
  unlimited: boolean
  balance?: string
}

export interface CodexUsageSnapshot {
  plan_type?: string
  email?: string
  allowed: boolean
  limit_reached: boolean
  windows: CodexUsageWindow[]
  credits?: CodexCreditsInfo
  fetched_at: string
}

export interface ModelInfo {
  id: string
  name: string
  description?: string
}

export interface ClientProviderConfig {
  transcribe_model?: string
  transcribe_models?: import('../../electron/aiAudioTypes').TranscribeModel[]
  is_audio_provider?: boolean
  id: string
  name: string
  provider_type: ProviderApiType
  base_url?: string
  api_key?: string
  masked_key?: string
  has_key?: boolean
  key_storage?: 'encrypted' | 'session' | 'unavailable' | 'none'
  storage_message?: string
  /** Signed-in account (email) for subscription providers. */
  account?: string
  /** Detected subscription plan tier (e.g. free, plus, pro, team, enterprise). */
  plan?: string
  verify_ssl: boolean
  selected_model?: string
  models?: ModelInfo[]
  is_active?: boolean
}

export interface ActiveProviderInfo {
  id: string
  name: string
  provider_type: string
  base_url?: string
  is_active: boolean
  is_fallback?: boolean
  selected_model?: string
  models?: ModelInfo[]
  masked_key?: string
}

export interface TestConnectionResult {
  success: boolean
  latency_ms: number
  models_count: number
  message: string
  models: ModelInfo[]
}

export interface FetchModelsResult {
  provider_id: string
  models: ModelInfo[]
  count: number
}
