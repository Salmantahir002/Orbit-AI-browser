/** Main-process provider storage and runtime credential operations. */
import type { ActiveProviderInfo, ClaudeCodeStatus, ClientProviderConfig, CodexUsageSnapshot, ModelInfo, SignInResult, SignInStart, TestConnectionResult } from '../types/providerTypes'

const API_BASE_URL = 'http://127.0.0.1:8000/api/v1'

function providersBridge() {
  const providers = window.electronAPI?.providers
  if (!providers) throw new Error('Open Orbit to manage provider API keys. Keys cannot be saved in this browser.')
  return providers
}

/** Candidate keys and saved keys are resolved in main, never through ordinary readback. */
export async function fetchProviderModels(config: ClientProviderConfig): Promise<ModelInfo[]> {
  return providersBridge().fetchModels(config)
}

export async function testProviderConnection(config: ClientProviderConfig): Promise<TestConnectionResult> {
  return providersBridge().testConnection(config)
}

export async function setBackendActiveProvider(config: ClientProviderConfig): Promise<ActiveProviderInfo> {
  const response = await fetch(API_BASE_URL + '/providers/active', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: config.id, name: config.name, provider_type: config.provider_type,
      base_url: config.base_url, api_key: config.api_key || '',
      verify_ssl: config.verify_ssl ?? true, selected_model: config.selected_model,
    }),
  })
  if (!response.ok) throw new Error('Could not activate this provider. Check your API key and connection.')
  return response.json() as Promise<ActiveProviderInfo>
}

export async function getAllStoredProviders(): Promise<ClientProviderConfig[]> {
  // Never fall back to localStorage after an IPC failure.
  return providersBridge().getAll()
}

export async function saveStoredProvider(config: ClientProviderConfig & { set_active?: boolean }): Promise<ClientProviderConfig> {
  return providersBridge().save(config)
}

export async function deleteStoredProvider(providerId: string): Promise<boolean> {
  return (await providersBridge().delete(providerId)).ok
}

export async function setActiveStoredProvider(id: string | null, selectedModel?: string): Promise<boolean> {
  return (await providersBridge().setActive({ id, selected_model: selectedModel })).ok
}

/** Whether the local Claude Code CLI is installed and signed in (no token is read). */
export async function getClaudeCodeStatus(): Promise<ClaudeCodeStatus> {
  return providersBridge().claudeCodeStatus()
}

/** Opens the official `claude auth login` in a terminal window. */
export async function startClaudeCodeSignIn(): Promise<SignInResult> {
  return providersBridge().claudeCodeSignIn()
}

/** Starts the Antigravity Google OAuth sign-in and returns its browser address. */
export async function startAntigravitySignIn(): Promise<SignInStart> {
  return providersBridge().antigravitySignIn()
}

export async function waitForAntigravitySignIn(): Promise<SignInResult> {
  return providersBridge().antigravitySignInWait()
}

export async function cancelAntigravitySignIn(): Promise<void> {
  await providersBridge().antigravityCancel()
}

/** Starts the OpenAI OAuth PKCE sign-in for Codex (opening the default browser) and returns its address. */
export async function startOpenAICodexSignIn(): Promise<SignInStart> {
  return providersBridge().openaiCodexSignIn()
}

/** Resolves when the OpenAI Codex sign-in started above completes, fails, or is cancelled. */
export async function waitForOpenAICodexSignIn(): Promise<SignInResult> {
  return providersBridge().openaiCodexSignInResult()
}

/** Copies the pending OpenAI Codex sign-in link (main writes the clipboard). */
export async function copyOpenAICodexSignInLink(): Promise<boolean> {
  return (await providersBridge().openaiCodexCopyLink()).ok
}

export async function cancelOpenAICodexSignIn(): Promise<void> {
  await providersBridge().openaiCodexCancel()
}

/** Fetches live remaining ChatGPT Codex usage windows (monthly / 5-hour / weekly) for the signed-in account. */
export async function getOpenAICodexUsage(): Promise<CodexUsageSnapshot> {
  return providersBridge().openaiCodexUsage()
}
