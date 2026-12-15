import { useState, useEffect, type FormEvent } from 'react'
import type {
  ClientProviderConfig,
  ModelInfo,
  ProviderApiType,
  TestConnectionResult,
} from '../types/providerTypes'
import { isSubscriptionProvider } from '../types/providerTypes'
import { SubscriptionSignIn } from './SubscriptionSignIn'
import {
  deleteStoredProvider,
  fetchProviderModels,
  getAllStoredProviders,
  saveStoredProvider,
  setActiveStoredProvider,
  testProviderConnection,
} from '../services/providerApiClient'
import { LiquidGlass } from './LiquidGlass'
import { ProviderLogo } from './ProviderIcons'
import { AudioTranscribeSettings } from './AudioTranscribeSettings'

/**
 * Liquid Glass, as in the assistant panel and the report drawers: the dialog
 * is a pane of frosted glass over the page (the shell freezes a frame of the
 * page in place of the hidden guest view while it is open), and its controls
 * and cards are LiquidGlass surfaces floating on the pane. Buttons and cards
 * inside the scrolling body are frosted (refraction 0): their backdrop is the
 * blurred pane, which refraction would barely bend, and every refracting
 * surface re-runs its filter on each scrolled frame.
 */
function errorMessage(err: unknown): string {
  // Electron prefixes errors thrown in main with the IPC channel name.
  const text = err instanceof Error ? err.message : String(err)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function PillGlass() {
  return <LiquidGlass refraction={0} blur={5} elasticity={0.16} />
}

function CardGlass() {
  return <LiquidGlass refraction={0} blur={8} elasticity={0.05} />
}

interface ProviderSettingsModalProps {
  isOpen: boolean
  onClose: () => void
  onProviderChanged?: () => void
}

function CloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  )
}

function RefreshIcon({ spinning = false }: { spinning?: boolean }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={spinning ? 'oc-spin' : ''}
      aria-hidden="true"
    >
      <polyline points="23 4 23 10 17 10" />
      <polyline points="1 20 1 14 7 14" />
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
    </svg>
  )
}

function ArrowLeftIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="19" y1="12" x2="5" y2="12" />
      <polyline points="12 19 5 12 12 5" />
    </svg>
  )
}

interface ProviderCatalogItem {
  id: string
  name: string
  recommended?: boolean
  description: string
  defaultBaseUrl?: string
  providerType: ProviderApiType
  isCustom?: boolean
}

const SUPPORTED_CATALOG: ProviderCatalogItem[] = [
  {
    id: 'opencode',
    name: 'OpenCode Zen',
    recommended: true,
    description: 'Curated models including Claude, GPT, Gemini and more',
    defaultBaseUrl: 'https://opencode.ai/zen/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'claude-code',
    name: 'Claude Code (subscription)',
    description: 'Use your Claude Pro/Max plan through your installed Claude Code. No API key',
    providerType: 'claude_code',
  },
  {
    id: 'antigravity',
    name: 'Google Antigravity (subscription)',
    description: 'Use your Google Antigravity plan through browser OAuth and Google Cloud Code. No CLI or API key',
    providerType: 'antigravity',
  },
  {
    id: 'openai-codex',
    name: 'OpenAI Codex (subscription)',
    description: 'Use your ChatGPT Free, Plus, or Pro plan via OpenAI OAuth sign-in. No API key',
    providerType: 'openai_codex',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    recommended: true,
    description: 'Gemini models via Google AI Studio',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    providerType: 'gemini',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    description: 'Direct access to Claude models, including Sonnet and Opus',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    providerType: 'anthropic',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    description: 'GPT models for fast, capable general AI tasks',
    defaultBaseUrl: 'https://api.openai.com/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    description: 'High throughput accelerated NIM microservices',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Workers AI',
    description: 'Serverless GPU models (Llama 3.3, DeepSeek, Qwen) on Cloudflare',
    defaultBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'agentrouter',
    name: 'AgentRouter',
    description: 'Unified routing proxy for multi-provider routing',
    defaultBaseUrl: 'https://agentrouter.org/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    recommended: true,
    description: 'Unified gateway for hundreds of AI models with smart auto-routing',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'tokenrouter',
    name: 'TokenRouter',
    description: 'Unified multi-model routing gateway with dynamic global paths',
    defaultBaseUrl: 'https://api.tokenrouter.com/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'nararouter',
    name: 'NaraRouter',
    description: 'Unified OpenAI-compatible gateway for coding agents and models',
    defaultBaseUrl: 'https://router.bynara.id/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'openadapter',
    name: 'OpenAdapter',
    description: 'Multi-provider AI gateway with drop-in OpenAI-compatible endpoint',
    defaultBaseUrl: 'https://api.openadapter.in/v1',
    providerType: 'openai_compatible',
  },
  {
    id: 'custom',
    name: 'Custom Provider',
    description: 'OpenAI-compatible gateway, vLLM, Ollama, Groq, or custom proxy',
    defaultBaseUrl: 'http://localhost:11434/v1',
    providerType: 'openai_compatible',
    isCustom: true,
  },
]

export function ProviderSettingsModal({ isOpen, onClose, onProviderChanged }: ProviderSettingsModalProps) {
  // Navigation / View State
  const [connectingPreset, setConnectingPreset] = useState<ProviderCatalogItem | null>(null)

  // Stored providers
  const [savedProviders, setSavedProviders] = useState<ClientProviderConfig[]>([])

  // Form State
  const [connectId, setConnectId] = useState('')
  const [connectName, setConnectName] = useState('')
  const [connectBaseUrl, setConnectBaseUrl] = useState('')
  const [cloudflareAccountId, setCloudflareAccountId] = useState('')
  const [connectProtocol, setConnectProtocol] = useState<ProviderApiType>('openai_compatible')
  const [connectApiKey, setConnectApiKey] = useState('')
  const [showApiKey, setShowApiKey] = useState(false)
  const [connectVerifySsl, setConnectVerifySsl] = useState(true)
  const [connectModel, setConnectModel] = useState('')
  const [fetchedModels, setFetchedModels] = useState<ModelInfo[]>([])
  const [audioSettings, setAudioSettings] = useState<{ transcribe_model: string; transcribe_models: import('../../electron/aiAudioTypes').TranscribeModel[] }>({ transcribe_model: '', transcribe_models: [] })

  // Telemetry & Test State
  const [isFetchingModels, setIsFetchingModels] = useState(false)
  const [isTesting, setIsTesting] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null)
  const [formError, setFormError] = useState('')
  const editingProvider = savedProviders.find((provider) => provider.id === connectId)
  const isSubscription = isSubscriptionProvider(connectProtocol)

  // What is missing before this provider can be used: '' when ready. Claude
  // Claude Code keeps its CLI login; Antigravity and Codex use OAuth sign-in.
  const credentialError = (existing: ClientProviderConfig | undefined, missingKeyMessage: string) => {
    if (connectProtocol === 'claude_code') return ''
    if (connectProtocol === 'openai_codex') return existing?.has_key ? '' : 'Sign in with OpenAI first.'
    if (connectProtocol === 'antigravity') return existing?.has_key ? '' : 'Sign in with Google first.'
    return connectApiKey.trim() || existing?.has_key ? '' : missingKeyMessage
  }

  // Filter popular catalog to only show providers that are NOT already connected
  const availablePresets = SUPPORTED_CATALOG.filter((preset) => {
    if (preset.isCustom) return true
    return !savedProviders.some((p) => p.id === preset.id)
  })
  // Account sign-in providers get their own section, apart from API-key ones.
  const availableOAuthPresets = availablePresets.filter((preset) => isSubscriptionProvider(preset.providerType))
  const availablePopularPresets = availablePresets.filter((preset) => !isSubscriptionProvider(preset.providerType))

  // Load Saved Providers
  const refreshData = async () => {
    try {
      const stored = await getAllStoredProviders()
      setSavedProviders(stored)
      return stored
    } catch {
      setFormError('Could not load your provider settings. Please try again.')
      return []
    }
  }

  // Each opening starts on the providers list with a clean form. The dialog
  // stays mounted while closed, so this is adjusted during render when isOpen
  // changes (React's pattern for state derived from changing props).
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setConnectingPreset(null)
      setFormError('')
      setTestResult(null)
      setConnectApiKey('')
    }
  }

  // Reload the saved providers on each opening; set from the load's callback.
  useEffect(() => {
    if (!isOpen) return undefined
    let subscribed = true
    getAllStoredProviders().then(
      (stored) => { if (subscribed) setSavedProviders(stored) },
      () => { if (subscribed) setFormError('Could not load your provider settings. Please try again.') },
    )
    return () => { subscribed = false }
  }, [isOpen])

  // Open Connect Form
  const handleOpenConnect = (preset: ProviderCatalogItem) => {
    const existing = savedProviders.find((p) => p.id === preset.id)
    setConnectingPreset(preset)
    setConnectId(preset.id)
    setConnectName(existing ? existing.name : preset.name)
    if (preset.id === 'cloudflare') {
      const match = (existing?.base_url || '').match(/accounts\/([^/]+)\/ai/)
      const accId = match ? match[1] : ''
      setCloudflareAccountId(accId)
      setConnectBaseUrl(existing?.base_url || (accId ? `https://api.cloudflare.com/client/v4/accounts/${accId}/ai/v1` : 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1'))
    } else {
      setCloudflareAccountId('')
      setConnectBaseUrl(existing ? (existing.base_url || '') : (preset.defaultBaseUrl || ''))
    }
    setConnectProtocol(existing ? existing.provider_type : preset.providerType)
    setAudioSettings({ transcribe_model: existing?.transcribe_model || '', transcribe_models: existing?.transcribe_models || [] })
    setConnectApiKey('')
    setConnectVerifySsl(existing?.verify_ssl ?? true)
    const isOpenRouter = preset.id === 'openrouter'
    const isTokenRouter = preset.id === 'tokenrouter'
    setConnectModel(
      existing?.selected_model ||
        (isOpenRouter ? 'openrouter/auto' : isTokenRouter ? 'z-ai/glm-5.3-free' : '')
    )
    setFetchedModels(
      existing?.models && existing.models.length > 0
        ? existing.models
        : isOpenRouter
          ? [{ id: 'openrouter/auto', name: 'Auto (Best for prompt / routes automatically)' }]
          : isTokenRouter
            ? [{ id: 'z-ai/glm-5.3-free', name: 'GLM 5.3 Free (z-ai)' }]
            : existing?.selected_model
              ? [{ id: existing.selected_model, name: existing.selected_model }]
              : []
    )
    setTestResult(null)
    setFormError('')
  }

  // Disconnect Provider
  const handleDisconnect = async (id: string) => {
    if (confirm(`Disconnect and remove configuration for "${id}"?`)) {
      await deleteStoredProvider(id)
      await refreshData()
      onProviderChanged?.()
      window.dispatchEvent(new CustomEvent('promptguard:providers-updated'))
    }
  }

  // Set Active Provider
  const handleSetActive = async (id: string, model?: string) => {
    await setActiveStoredProvider(id, model)
    await refreshData()
    onProviderChanged?.()
    window.dispatchEvent(new CustomEvent('promptguard:providers-updated'))
  }

  // Live Fetch Models
  // `known` is the freshly saved provider when called right after a sign-in,
  // before the state update from refreshData() has been rendered.
  const handleFetchModels = async (known?: ClientProviderConfig) => {
    const existing = known ?? savedProviders.find((p) => p.id === connectId)
    const missing = credentialError(existing, 'Please enter an API key or token to fetch models')
    if (missing) {
      setFormError(missing)
      return
    }

    if (connectId === 'cloudflare' && (connectBaseUrl.includes('{account_id}') || !cloudflareAccountId.trim())) {
      setFormError('Please enter your Cloudflare Account ID from dash.cloudflare.com')
      return
    }

    setIsFetchingModels(true)
    setFormError('')
    setTestResult(null)

    const candidate: ClientProviderConfig = {
      id: connectId.trim(),
      name: connectName.trim() || connectId.trim(),
      provider_type: connectProtocol,
      base_url: connectBaseUrl.trim() || undefined,
      api_key: connectApiKey.trim() || undefined,
      verify_ssl: connectVerifySsl,
    }

    try {
      let models = await fetchProviderModels(candidate)
      if (connectId === 'openrouter') {
        const filtered = models.filter((m) => m.id !== 'openrouter/auto' && m.id !== 'auto')
        models = [
          { id: 'openrouter/auto', name: 'Auto (Best for prompt / routes automatically)' },
          ...filtered,
        ]
      } else if (connectId === 'tokenrouter') {
        const glmFree = models.find((m) => m.id === 'z-ai/glm-5.3-free')
        if (glmFree) {
          const filtered = models.filter((m) => m.id !== 'z-ai/glm-5.3-free')
          models = [
            { id: 'z-ai/glm-5.3-free', name: glmFree.name || 'GLM 5.3 Free (z-ai)' },
            ...filtered,
          ]
        }
      }
      if (!models || models.length === 0) {
        throw new Error('No models found at this endpoint.')
      }
      setFetchedModels(models)
      if (!connectModel || !models.some((m) => m.id === connectModel)) {
        setConnectModel(
          connectId === 'openrouter'
            ? 'openrouter/auto'
            : connectId === 'tokenrouter' && models.some((m) => m.id === 'z-ai/glm-5.3-free')
              ? 'z-ai/glm-5.3-free'
              : models[0].id,
        )
      }
      setTestResult({
        success: true,
        latency_ms: 0,
        models_count: models.length,
        message: `Successfully fetched ${models.length} model${models.length === 1 ? '' : 's'}. Ready to connect.`,
        models,
      })
      if (connectProtocol === 'antigravity') void refreshData()
    } catch (err) {
      setFormError(errorMessage(err) || 'Failed to fetch models')
      setFetchedModels([])
    } finally {
      setIsFetchingModels(false)
    }
  }

  // Test Connection
  const handleTestConnection = async () => {
    const existing = savedProviders.find((p) => p.id === connectId)
    const missing = credentialError(existing, 'Please enter an API key to test connection')
    if (missing) {
      setFormError(missing)
      return
    }

    if (connectId === 'cloudflare' && (connectBaseUrl.includes('{account_id}') || !cloudflareAccountId.trim())) {
      setFormError('Please enter your Cloudflare Account ID from dash.cloudflare.com')
      return
    }

    setIsTesting(true)
    setFormError('')
    setTestResult(null)

    const candidate: ClientProviderConfig = {
      id: connectId.trim(),
      name: connectName.trim() || connectId.trim(),
      provider_type: connectProtocol,
      base_url: connectBaseUrl.trim() || undefined,
      api_key: connectApiKey.trim() || undefined,
      verify_ssl: connectVerifySsl,
      selected_model: connectModel || undefined,
    }

    try {
      const res = await testProviderConnection(candidate)
      setTestResult(res)
      if (res.success && res.models && res.models.length > 0) {
        let models = res.models
        if (connectId === 'openrouter') {
          const filtered = models.filter((m) => m.id !== 'openrouter/auto' && m.id !== 'auto')
          models = [
            { id: 'openrouter/auto', name: 'Auto (Best for prompt / routes automatically)' },
            ...filtered,
          ]
        } else if (connectId === 'tokenrouter') {
          const glmFree = models.find((m) => m.id === 'z-ai/glm-5.3-free')
          if (glmFree) {
            const filtered = models.filter((m) => m.id !== 'z-ai/glm-5.3-free')
            models = [
              { id: 'z-ai/glm-5.3-free', name: glmFree.name || 'GLM 5.3 Free (z-ai)' },
              ...filtered,
            ]
          }
        }
        setFetchedModels(models)
        if (!connectModel) {
          setConnectModel(
            connectId === 'openrouter'
              ? 'openrouter/auto'
              : connectId === 'tokenrouter' && models.some((m) => m.id === 'z-ai/glm-5.3-free')
                ? 'z-ai/glm-5.3-free'
                : models[0].id,
          )
        }
        if (connectProtocol === 'antigravity') void refreshData()
      }
    } catch (err) {
      setTestResult({
        success: false,
        latency_ms: 0,
        models_count: 0,
        message: errorMessage(err) || 'Connection test failed',
        models: [],
      })
    } finally {
      setIsTesting(false)
    }
  }

  // Save & Connect Provider
  const handleSaveConnect = async (e: FormEvent) => {
    e.preventDefault()
    const existing = savedProviders.find((p) => p.id === connectId)
    const missing = credentialError(existing, 'API Key is required to connect.')
    if (missing) {
      setFormError(missing)
      return
    }

    if (connectId === 'cloudflare' && (connectBaseUrl.includes('{account_id}') || !cloudflareAccountId.trim())) {
      setFormError('Please enter your Cloudflare Account ID from dash.cloudflare.com')
      return
    }

    setIsSaving(true)
    try {
      let modelsToSave = fetchedModels
      if (modelsToSave.length === 0 && !credentialError(existing, 'missing')) {
        try {
          const candidate: ClientProviderConfig = {
            id: connectId.trim(),
            name: connectName.trim() || connectId.trim(),
            provider_type: connectProtocol,
            base_url: connectBaseUrl.trim() || undefined,
            api_key: connectApiKey.trim() || undefined,
            verify_ssl: connectVerifySsl,
          }
          const fetched = await fetchProviderModels(candidate)
          if (fetched && fetched.length > 0) {
            modelsToSave = fetched
          }
        } catch {
          // If quick fetch fails, proceed with existing
        }
      }

      if (connectId === 'openrouter') {
        const filtered = modelsToSave.filter((m) => m.id !== 'openrouter/auto' && m.id !== 'auto')
        modelsToSave = [
          { id: 'openrouter/auto', name: 'Auto (Best for prompt / routes automatically)' },
          ...filtered,
        ]
      } else if (connectId === 'tokenrouter') {
        const glmFree = modelsToSave.find((m) => m.id === 'z-ai/glm-5.3-free')
        if (glmFree) {
          const filtered = modelsToSave.filter((m) => m.id !== 'z-ai/glm-5.3-free')
          modelsToSave = [
            { id: 'z-ai/glm-5.3-free', name: glmFree.name || 'GLM 5.3 Free (z-ai)' },
            ...filtered,
          ]
        }
      }

      const chosenModel =
        connectModel.trim() ||
        (connectId === 'openrouter'
          ? 'openrouter/auto'
          : connectId === 'tokenrouter' && modelsToSave.some((m) => m.id === 'z-ai/glm-5.3-free')
            ? 'z-ai/glm-5.3-free'
            : modelsToSave.length > 0
              ? modelsToSave[0].id
              : existing?.selected_model || 'default')
      const configToSave: ClientProviderConfig & { set_active?: boolean } = {
        ...(connectProtocol === 'gemini' ? audioSettings : {}),
        id: connectId.trim(),
        name: connectName.trim() || connectId.trim(),
        provider_type: connectProtocol,
        base_url: connectBaseUrl.trim() || undefined,
        api_key: connectApiKey.trim() || undefined,
        verify_ssl: connectVerifySsl,
        selected_model: chosenModel,
        models: modelsToSave.length > 0 ? modelsToSave : (existing?.models || []),
        set_active: true,
      }

      const saved = await saveStoredProvider(configToSave)
      setConnectApiKey('')
      await refreshData()
      setConnectingPreset(null)
      onProviderChanged?.()
      window.dispatchEvent(new CustomEvent('promptguard:providers-updated'))
      if (!saved.storage_message) onClose()
    } catch (err) {
      setFormError(`Connection failed: ${errorMessage(err) || err}`)
    } finally {
      setIsSaving(false)
    }
  }

  if (!isOpen) return null

  return (
    <div className="oc-modal">
      {/* A sibling of the dialog, not its parent: its blur would otherwise
          stand between the dialog's glass and the page. */}
      <div className="oc-modal-overlay" onClick={onClose} aria-hidden="true" />
      <div
        className="oc-modal-container"
        role="dialog"
        aria-modal="true"
        aria-labelledby="oc-dialog-title"
      >
        <div className="oc-modal__glass" aria-hidden="true" />
        {/* Top Header Bar */}
        <div className="oc-header-bar">
          {connectingPreset ? (
            <button
              type="button"
              className="oc-btn-back lg-host"
              onClick={() => setConnectingPreset(null)}
              aria-label="Back to providers"
            >
              <LiquidGlass refraction={44} bezel={12} blur={5} aberration={0} elasticity={0.16} />
              <ArrowLeftIcon />
              <span>Back to Providers</span>
            </button>
          ) : (
            <h1 id="oc-dialog-title" className="oc-page-title">
              Providers
            </h1>
          )}

          <div className="oc-header-actions lg-host">
            <LiquidGlass refraction={56} bezel={14} blur={6} elasticity={0.22} />
            <button
              type="button"
              className="oc-close-btn lg-press"
              onClick={onClose}
              aria-label="Close dialog"
              title="Close"
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        {/* Scrollable Content Body */}
        <div className="oc-body-content">
          {connectingPreset ? (
            /* CONFIGURE / CONNECT FORM VIEW */
            <div className="oc-connect-view">
              <div className="oc-connect-header">
                <span className="oc-provider-logo"><ProviderLogo id={connectingPreset.id} size={28} /></span>
                <div>
                  <h2 className="oc-connect-title">{connectingPreset.name}</h2>
                  <p className="oc-connect-desc">{connectingPreset.description}</p>
                </div>
              </div>

              <form className="oc-form" onSubmit={handleSaveConnect}>
                {connectingPreset.isCustom ? (
                  <div className="oc-custom-fields lg-host">
                    <CardGlass />
                    <div className="oc-form-row">
                      <div className="oc-form-group">
                        <label className="oc-label">Provider ID</label>
                        <input
                          type="text"
                          className="oc-input"
                          value={connectId}
                          onChange={(e) => setConnectId(e.target.value)}
                          placeholder="e.g. ollama-local"
                          required
                        />
                      </div>
                      <div className="oc-form-group">
                        <label className="oc-label">Display Name</label>
                        <input
                          type="text"
                          className="oc-input"
                          value={connectName}
                          onChange={(e) => setConnectName(e.target.value)}
                          placeholder="e.g. Local Ollama"
                          required
                        />
                      </div>
                    </div>

                    <div className="oc-form-row">
                      <div className="oc-form-group">
                        <label className="oc-label">Protocol</label>
                        <select
                          className="oc-select"
                          value={connectProtocol}
                          onChange={(e) => setConnectProtocol(e.target.value as ProviderApiType)}
                        >
                          <option value="openai_compatible">OpenAI Compatible (Bearer Auth)</option>
                          <option value="anthropic">Anthropic Messages API</option>
                          <option value="gemini">Google Gemini API</option>
                        </select>
                      </div>
                      <div className="oc-form-group">
                        <label className="oc-label">Endpoint URL</label>
                        <input
                          type="url"
                          className="oc-input oc-input--mono"
                          value={connectBaseUrl}
                          onChange={(e) => setConnectBaseUrl(e.target.value)}
                          placeholder="http://localhost:11434/v1"
                          required
                        />
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* Cloudflare Account ID Input */}
                {connectingPreset.id === 'cloudflare' ? (
                  <div className="oc-form-group">
                    <div className="oc-label-row">
                      <label className="oc-label">Cloudflare Account ID</label>
                      <a
                        href="https://dash.cloudflare.com/"
                        target="_blank"
                        rel="noreferrer"
                        className="oc-link-btn"
                        title="Open Cloudflare Dashboard"
                      >
                        Find on dash.cloudflare.com ↗
                      </a>
                    </div>
                    <input
                      type="text"
                      className="oc-input oc-input--mono"
                      placeholder="e.g. 8f9e7d6c5b4a3210987654321fedcba0"
                      value={cloudflareAccountId}
                      onChange={(e) => {
                        const val = e.target.value.trim()
                        setCloudflareAccountId(e.target.value)
                        setConnectBaseUrl(
                          val
                            ? `https://api.cloudflare.com/client/v4/accounts/${val}/ai/v1`
                            : 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1',
                        )
                      }}
                      spellCheck={false}
                      autoFocus
                    />
                    <span className="oc-hint-text" style={{ fontSize: '11px', color: 'rgba(255, 255, 255, 0.45)', marginTop: '4px', display: 'block' }}>
                      Found in your browser URL on <a href="https://dash.cloudflare.com/" target="_blank" rel="noreferrer" style={{ color: '#38bdf8' }}>dash.cloudflare.com/</a> or in the Workers & AI section right sidebar.
                    </span>
                  </div>
                ) : null}

                {isSubscription ? (
                  <SubscriptionSignIn
                    providerType={connectProtocol as 'claude_code' | 'antigravity' | 'openai_codex'}
                    provider={editingProvider}
                    onReady={async () => {
                      const stored = await refreshData()
                      await handleFetchModels(stored.find((p) => p.id === connectId))
                    }}
                  />
                ) : null}

                {/* API Key / Token and TLS: not used by subscription providers */}
                {!isSubscription ? (<>
                <div className="oc-form-group">
                  <div className="oc-label-row">
                    <label className="oc-label" htmlFor="provider-api-key">{connectingPreset.id === 'cloudflare' ? 'API Token' : 'API Key'}</label>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      {connectingPreset.id === 'cloudflare' ? (
                        <a
                          href="https://dash.cloudflare.com/profile/api-tokens"
                          target="_blank"
                          rel="noreferrer"
                          className="oc-link-btn"
                          title="Generate a Workers AI API Token"
                        >
                          Create API Token ↗
                        </a>
                      ) : null}
                      <button
                        type="button"
                        className="oc-link-btn"
                        onClick={() => setShowApiKey(!showApiKey)}
                      >
                        {showApiKey ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>
                  <input
                    id="provider-api-key"
                    type={showApiKey ? 'text' : 'password'}
                    className="oc-input oc-input--mono"
                    placeholder={
                      connectingPreset.id === 'opencode'
                        ? 'Paste OpenCode Zen API Key (opencode_zen_...)'
                        : connectingPreset.id === 'gemini'
                        ? 'AIzaSy...'
                        : connectingPreset.id === 'anthropic'
                        ? 'sk-ant-api03-...'
                        : connectingPreset.id === 'nvidia'
                        ? 'nvapi-...'
                        : connectingPreset.id === 'cloudflare'
                        ? 'Paste Cloudflare Workers AI API Token'
                        : 'Paste API Key...'
                    }
                    value={connectApiKey}
                    onChange={(e) => setConnectApiKey(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    aria-describedby={editingProvider?.storage_message ? 'provider-key-status' : undefined}
                  />
                  {editingProvider?.storage_message ? (
                    <p id="provider-key-status" className="oc-hint-text" role="status">{editingProvider.storage_message}</p>
                  ) : editingProvider?.has_key ? (
                    <p className="oc-hint-text">Leave the API key empty to keep your current key.</p>
                  ) : null}
                </div>

                {/* SSL Checkbox */}
                <div className="oc-checkbox-group">
                  <label className="oc-checkbox-label">
                    <input
                      type="checkbox"
                      checked={connectVerifySsl}
                      onChange={(e) => setConnectVerifySsl(e.target.checked)}
                    />
                    <span>Verify SSL / TLS Certificate</span>
                  </label>
                </div>
                </>) : null}

                {/* Action Buttons: Fetch & Test */}
                <div className="oc-action-row">
                  <button
                    type="button"
                    className="oc-btn-secondary lg-host"
                    onClick={() => handleFetchModels()}
                    disabled={isFetchingModels || isTesting}
                  >
                    <PillGlass />
                    <RefreshIcon spinning={isFetchingModels} />
                    <span>{isFetchingModels ? 'Fetching Models...' : 'Fetch Models'}</span>
                  </button>
                  <button
                    type="button"
                    className="oc-btn-secondary lg-host"
                    onClick={handleTestConnection}
                    disabled={isTesting || isFetchingModels}
                  >
                    <PillGlass />
                    <span>{isTesting ? 'Testing...' : 'Test Connection'}</span>
                  </button>
                </div>

                {/* Status Feedback */}
                {formError ? (
                  <div className="oc-alert oc-alert--error">{formError}</div>
                ) : null}

                {testResult ? (
                  <div className={`oc-alert ${testResult.success ? 'oc-alert--success' : 'oc-alert--error'}`}>
                    {testResult.success ? '✓ Connected successfully' : `✕ ${testResult.message}`}
                    {testResult.latency_ms > 0 ? ` (${testResult.latency_ms}ms latency)` : ''}
                  </div>
                ) : null}

                {/* Default Model Selection if models available */}
                {fetchedModels.length > 0 ? (
                  <div className="oc-form-group">
                    <div className="oc-label-row">
                      <label className="oc-label">Default Model</label>
                      {connectId === 'openrouter' ? (
                        <span className="oc-hint-text" style={{ fontSize: '11px', color: '#818cf8' }}>
                          ⚡ Auto-routing active
                        </span>
                      ) : null}
                    </div>
                    <select
                      className="oc-select"
                      value={connectModel}
                      onChange={(e) => setConnectModel(e.target.value)}
                    >
                      {fetchedModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name || m.id}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                {/* Model count badge indicator if fetched */}
                {fetchedModels.length > 0 ? (
                  <div className="oc-fetched-summary">
                    <span className="oc-badge oc-badge--active">✓ {fetchedModels.length} model{fetchedModels.length === 1 ? '' : 's'} available</span>
                    <span className="oc-hint-text">All models will be instantly selectable directly inside the prompt box.</span>
                  </div>
                ) : null}

                {/* Form Footer Actions */}
                {connectProtocol === 'gemini' ? <AudioTranscribeSettings key={connectId} config={{
                  id: connectId, name: connectName, provider_type: connectProtocol,
                  api_key: connectApiKey.trim() || undefined, verify_ssl: connectVerifySsl,
                  ...audioSettings,
                }} onChange={setAudioSettings} /> : null}
                <div className="oc-form-footer">
                  <button
                    type="button"
                    className="oc-btn-cancel lg-host"
                    onClick={() => setConnectingPreset(null)}
                  >
                    <PillGlass />
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="oc-btn-submit lg-host"
                    disabled={isSaving}
                  >
                    <PillGlass />
                    {isSaving ? 'Connecting...' : 'Save & Activate'}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            /* MAIN PROVIDERS LIST VIEW (MATCHING SCREENSHOT 1 & 4) */
            <div className="oc-providers-view">
              {formError ? <div className="oc-alert oc-alert--error" role="alert">{formError}</div> : null}
              {savedProviders.filter((provider) => provider.storage_message).map((provider) => (
                <div key={provider.id} className="oc-alert" role="status">
                  <strong>{provider.name}: </strong>{provider.storage_message}
                </div>
              ))}
              {/* Connected Providers */}
              {savedProviders.length > 0 ? (
                <div className="oc-section">
                  <h2 className="oc-section-title">Connected providers</h2>
                  <div className="oc-card-group lg-host">
                    <CardGlass />
                    {savedProviders.map((provider) => {
                      const isActive = Boolean(provider.is_active)
                      const modelCount = provider.models?.length || 0
                      return (
                        <div key={provider.id} className="oc-provider-row">
                          <div className="oc-provider-info">
                            <span className="oc-provider-logo"><ProviderLogo id={provider.id} size={20} /></span>
                            <div className="oc-provider-details">
                              <div className="oc-provider-name-row">
                                <span className="oc-provider-name">{provider.name}</span>
                                <span className="oc-badge">{
                                  provider.provider_type === 'claude_code' ? 'Claude Code login'
                                    : provider.provider_type === 'antigravity' ? 'Antigravity OAuth'
                                      : provider.provider_type === 'openai_codex'
                                        ? (provider.key_storage === 'unavailable'
                                          ? 'Sign in again'
                                          : provider.has_key
                                            ? [
                                                provider.account || 'ChatGPT account',
                                                provider.plan ? `${provider.plan.charAt(0).toUpperCase()}${provider.plan.slice(1)}` : '',
                                              ].filter(Boolean).join(' · ')
                                            : 'Sign in needed')
                                        : provider.key_storage === 'session' ? 'Session only' : provider.key_storage === 'unavailable' ? 'Key unavailable' : provider.has_key ? 'API key' : 'Enter API key'
                                }</span>
                                {isActive ? (
                                  <span className="oc-badge oc-badge--active">Active</span>
                                ) : null}
                              </div>
                              <span className="oc-provider-desc">
                                {modelCount > 0
                                  ? `${modelCount} models ready (Active: ${provider.selected_model || 'auto'})`
                                  : provider.selected_model
                                  ? `Model: ${provider.selected_model}`
                                  : provider.base_url || 'Connected'}
                              </span>
                            </div>
                          </div>
                          <div className="oc-row-actions">
                            <button
                              type="button"
                              className="oc-btn-connect lg-host"
                              onClick={() => handleOpenConnect(SUPPORTED_CATALOG.find((preset) => preset.id === provider.id) || {
                                id: provider.id, name: provider.name, providerType: provider.provider_type,
                                defaultBaseUrl: provider.base_url, description: 'Update this provider.', isCustom: true,
                              })}
                            >
                              <PillGlass />
                              Edit
                            </button>
                            {!isActive ? (
                              <button
                                type="button"
                                className="oc-btn-connect lg-host"
                                onClick={() => handleSetActive(provider.id, provider.selected_model)}
                              >
                                <PillGlass />
                                Set Active
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="oc-btn-disconnect lg-host"
                              onClick={() => handleDisconnect(provider.id)}
                            >
                              <PillGlass />
                              Disconnect
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : null}

              {/* Popular Providers (Only shows un-connected providers) */}
              <section className="oc-section" aria-label="Audio Providers">
                <h2 className="oc-section-title">Audio Providers</h2>
                {savedProviders.some((provider) => provider.provider_type === 'gemini') ? savedProviders.filter((provider) => provider.provider_type === 'gemini').map((provider) => (
                  <AudioTranscribeSettings key={provider.id} config={provider} onChange={async (audio) => {
                    await saveStoredProvider({ ...provider, ...audio })
                    await refreshData()
                    window.dispatchEvent(new CustomEvent('promptguard:providers-updated'))
                  }} />
                )) : <p className="oc-hint-text">Connect Google Gemini below to enable live voice input using the same API key.</p>}
              </section>
              {[
                { title: 'OAuth Providers', presets: availableOAuthPresets },
                { title: 'Popular providers', presets: availablePopularPresets },
              ].filter((group) => group.presets.length > 0).map((group) => (
                <div key={group.title} className="oc-section">
                  <h2 className="oc-section-title">{group.title}</h2>
                  <div className="oc-card-group lg-host">
                    <CardGlass />
                    {group.presets.map((preset) => (
                      <div key={preset.id} className="oc-provider-row">
                        <div className="oc-provider-info">
                          <span className="oc-provider-logo"><ProviderLogo id={preset.id} size={20} /></span>
                          <div className="oc-provider-details">
                            <div className="oc-provider-name-row">
                              <span className="oc-provider-name">{preset.name}</span>
                              {preset.recommended ? (
                                <span className="oc-badge">Recommended</span>
                              ) : null}
                            </div>
                            <span className="oc-provider-desc">{preset.description}</span>
                          </div>
                        </div>
                        <div className="oc-row-actions">
                          <button
                            type="button"
                            className="oc-btn-connect lg-host"
                            onClick={() => handleOpenConnect(preset)}
                          >
                            <PillGlass />
                            <PlusIcon />
                            <span>Connect</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
