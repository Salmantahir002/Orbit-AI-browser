// Google Antigravity subscription provider.
//
// This provider uses the same pattern as OpenAI Codex: Electron completes a
// browser OAuth flow, stores the credential bundle in safeStorage, and this
// gateway talks directly to Google's Cloud Code API. No `agy` installation or
// child process is needed at runtime.
import { randomUUID } from 'node:crypto'
import { ProviderGateway, foldConversation, type ChatResult, type GatewayAttachment, type ModelInfo } from './base.js'
import {
  ANTIGRAVITY_ADMIN_BASE,
  ANTIGRAVITY_API_BASE,
  ANTIGRAVITY_BASE_URLS,
  AntigravityAuthError,
  antigravityHeaders,
  getAntigravitySession,
  invalidateAntigravityAccessToken,
  noteAntigravitySessionUpdate,
  type AntigravitySession,
} from '../antigravity/antigravityAuth.js'

const NOT_SIGNED_IN = 'Sign in with Google in Settings to use Antigravity.'
const DEFAULT_SYSTEM_PROMPT = 'You are a helpful assistant.'
const METADATA = { ideType: 'ANTIGRAVITY', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' }
const ONBOARD_POLL_ATTEMPTS = 4
const ONBOARD_POLL_DELAY_MS = 800

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (value && !seen.has(value)) {
      seen.add(value)
      result.push(value)
    }
  }
  return result
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function modelField(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = text(record[key])
    if (value) return value
  }
  const nested = asRecord(record.modelInfo) ?? asRecord(record.details) ?? asRecord(record.metadata)
  if (nested) {
    for (const key of keys) {
      const value = text(nested[key])
      if (value) return value
    }
  }
  return undefined
}

function effortSuffix(id: string): string | undefined {
  const effort = id.match(/-(low|medium|high|xhigh)$/i)?.[1]?.toLowerCase()
  if (!effort) return undefined
  return effort === 'xhigh' ? 'Extra' : `${effort[0]!.toUpperCase()}${effort.slice(1)}`
}

function applyThinkingLevelLabel(id: string, displayName: string): string {
  const suffix = effortSuffix(id)
  if (!suffix) return displayName
  if (/\((low|medium|high|extra|xhigh)\)\s*$/i.test(displayName)) return displayName
  return `${displayName} (${suffix})`
}

function humanizeAntigravityModelId(id: string): string {
  if (/^MODEL_PLACEHOLDER_/i.test(id)) return id
  const suffix = effortSuffix(id)
  const base = id.replace(/-(low|medium|high|xhigh)$/i, '').replace(/[-_]+/g, ' ').trim()
  const label = base.split(' ').map((part) => part ? part[0]!.toUpperCase() + part.slice(1) : part).join(' ')
  return suffix ? `${label} (${suffix})` : label
}

function isHiddenAntigravityModel(id: string, record: Record<string, unknown>): boolean {
  const nested = asRecord(record.modelInfo) ?? asRecord(record.details) ?? asRecord(record.metadata)
  return record.disabled === true || record.isInternal === true || record.is_internal === true ||
    nested?.disabled === true || nested?.isInternal === true || nested?.is_internal === true ||
    /^(chat_|tab_)/i.test(id)
}

const SORT_CONTAINER_KEYS = ['modelIds', 'model_ids', 'groups', 'modelGroups', 'model_groups', 'sorts', 'items', 'models'] as const
const SORT_METADATA_KEYS = new Set(['displayName', 'display_name', 'label', 'title', 'name', 'description', 'sortId', 'sort_id', 'id'])

function orderedAgentModelIds(body: Record<string, unknown>): string[] {
  const raw = body.agentModelSorts ?? body.agent_model_sorts
  const ids: string[] = []
  const visited = new Set<object>()
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) {
      ids.push(value.trim())
      return
    }
    if (Array.isArray(value)) {
      if (visited.has(value)) return
      visited.add(value)
      for (const item of value) add(item)
      return
    }
    const record = asRecord(value)
    if (!record || visited.has(record)) return
    visited.add(record)

    let hasChildContainer = false
    for (const key of SORT_CONTAINER_KEYS) {
      if (record[key] !== undefined) {
        hasChildContainer = true
        add(record[key])
      }
    }
    for (const [key, entry] of Object.entries(record)) {
      if (SORT_METADATA_KEYS.has(key)) continue
      if (Array.isArray(entry) || asRecord(entry)) {
        hasChildContainer = true
        add(entry)
      }
    }
    // Only read `id` / `modelId` on leaf model references, never on sort/group containers.
    if (!hasChildContainer) {
      for (const key of ['modelId', 'model_id', 'model', 'id']) {
        const direct = text(record[key])
        if (direct) {
          ids.push(direct)
          break
        }
      }
    } else {
      for (const key of ['modelId', 'model_id']) {
        const direct = text(record[key])
        if (direct) ids.push(direct)
      }
    }
  }
  add(raw)
  return [...new Set(ids)]
}

function fallbackCatalogIds(body: Record<string, unknown>): string[] {
  const ids: string[] = []
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) {
      ids.push(value.trim())
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) add(item)
      return
    }
    const record = asRecord(value)
    if (!record) return
    for (const entry of Object.values(record)) add(entry)
  }
  add(body.defaultAgentModelId ?? body.default_agent_model_id)
  add(body.commandModelIds ?? body.command_model_ids)
  add(body.tieredModelIds ?? body.tiered_model_ids)
  return [...new Set(ids)]
}

/** Convert Cloud Code's account-specific model picker catalog into user-facing models. */
export function parseAntigravityModels(body: Record<string, unknown>): ModelInfo[] {
  const payload = asRecord(body.response) ?? body
  const raw = payload.models
  const catalog = new Map<string, Record<string, unknown>>()
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const record = asRecord(item)
      const id = record && modelField(record, 'model_id', 'modelId', 'id', 'model', 'name')
      if (record && id) catalog.set(id, record)
    }
  } else if (asRecord(raw)) {
    for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
      const record = asRecord(item) ?? {}
      // For the map response the key is the callable upstream model ID. The
      // nested `model` field may be an internal enum such as MODEL_PLACEHOLDER_M322.
      catalog.set(key, record)
    }
  }

  // A few Cloud Code releases put the public picker ID in `agentModelSorts`
  // while the map is keyed by another wire ID (or vice versa). Index the
  // nested model aliases so those responses still resolve to the callable map
  // key instead of becoming an empty `{}` entry. Prefer non-placeholder keys.
  const catalogAliases = new Map<string, { id: string; value: Record<string, unknown> }>()
  const indexAlias = (alias: string, entry: { id: string; value: Record<string, unknown> }) => {
    const existing = catalogAliases.get(alias)
    if (!existing) {
      catalogAliases.set(alias, entry)
      return
    }
    const existingIsPlaceholder = /^MODEL_/i.test(existing.id)
    const nextIsPlaceholder = /^MODEL_/i.test(entry.id)
    if (existingIsPlaceholder && !nextIsPlaceholder) {
      catalogAliases.set(alias, entry)
    }
  }
  for (const [id, value] of catalog) {
    if (!/^MODEL_/i.test(id)) catalogAliases.set(id, { id, value })
  }
  for (const [id, value] of catalog) {
    if (!catalogAliases.has(id)) catalogAliases.set(id, { id, value })
    for (const key of ['model_id', 'modelId', 'id', 'model', 'name']) {
      const alias = text(value[key])
      if (alias) indexAlias(alias, { id, value })
    }
  }

  const hiddenModelIds = new Set<string>()
  for (const key of ['imageGenerationModelIds', 'image_generation_model_ids', 'tabModelIds', 'tab_model_ids']) {
    const value = payload[key]
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'string') hiddenModelIds.add(item)
    }
  }

  const collectModels = (
    entries: Array<{ id: string; value: Record<string, unknown> }>,
    allowHumanize: boolean,
  ): ModelInfo[] => {
    const models: ModelInfo[] = []
    const seenIds = new Set<string>()
    const seenNames = new Set<string>()
    for (const { id, value } of entries) {
      const rawName = modelField(value, 'displayName', 'display_name', 'label', 'title', 'name') ??
        (allowHumanize ? humanizeAntigravityModelId(id) : undefined)
      const name = rawName ? applyThinkingLevelLabel(id, rawName) : undefined
      if (seenIds.has(id) || hiddenModelIds.has(id) || isHiddenAntigravityModel(id, value) || !name) continue
      if (/(^|[-_])(embedding|image|tts|audio)([-_]|$)/i.test(id) || /\bimage\b/i.test(name)) continue
      const nameKey = name.trim().toLocaleLowerCase()
      if (seenNames.has(nameKey)) continue
      const description = modelField(value, 'description')
      seenIds.add(id)
      seenNames.add(nameKey)
      models.push({ id, name, description })
    }
    return models
  }

  // `models` also contains auxiliary Cloud Code entries (for example Nano
  // Banana and Flash Lite). Antigravity's actual picker order and entitlement
  // filtering are represented by agentModelSorts. When present and usable, keep
  // only those models so we don't re-introduce models outside the account tier.
  const sortedIds = orderedAgentModelIds(payload)
  if (sortedIds.length > 0) {
    const sortedEntries = sortedIds.map((id) => catalogAliases.get(id) ?? { id, value: catalog.get(id) ?? {} })
    const sortedModels = collectModels(sortedEntries, true)
    if (sortedModels.length > 0) return sortedModels
  }

  // Fallback when agentModelSorts is absent or yielded no usable models:
  // process friendly slug keys before MODEL_* placeholders so friendly IDs win
  // display-name deduplication, while still surfacing named placeholder models
  // when a tier only exposes MODEL_* keys.
  const catalogEntries = [...catalog.entries()].map(([id, value]) => ({ id, value }))
  const orderedCatalogEntries = [
    ...catalogEntries.filter(({ id }) => !/^MODEL_/i.test(id)),
    ...catalogEntries.filter(({ id }) => /^MODEL_/i.test(id)),
  ]
  const catalogModels = collectModels(orderedCatalogEntries, false)
  if (catalogModels.length > 0) return catalogModels

  const extraIds = fallbackCatalogIds(payload)
  if (extraIds.length > 0) {
    const extraEntries = extraIds.map((id) => catalogAliases.get(id) ?? { id, value: catalog.get(id) ?? {} })
    return collectModels(extraEntries, true)
  }
  return []
}

export function buildAntigravityRequest(
  messages: Array<{ role: string; content: string }>,
  attachments?: GatewayAttachment[],
): { system: string; contents: Array<{ role: string; parts: Array<{ text: string }> }>; attachmentNote?: string } {
  const { system, prompt } = foldConversation(messages)
  const images = (attachments ?? []).filter((att) => att.isImage).map((att) => att.name || 'image')
  const attachmentNote = images.length === 0
    ? undefined
    : `[The user attached ${images.length === 1 ? 'an image' : `${images.length} images`} (${images.join(', ')}), but this Antigravity connection currently sends text only. If the request depends on the image, say you cannot see it and ask the user to describe it.]`
  return {
    system: system || DEFAULT_SYSTEM_PROMPT,
    contents: [{ role: 'user', parts: [{ text: attachmentNote ? `${attachmentNote}\n\n${prompt}` : prompt }] }],
    attachmentNote,
  }
}

function errorMessage(body: unknown): string {
  const record = asRecord(body)
  const error = asRecord(record?.error)
  const details = Array.isArray(error?.details) ? error.details.map((detail) => text(asRecord(detail)?.reason)).filter(Boolean).join(', ') : ''
  return (text(error?.message) ?? text(record?.message) ?? details ?? 'Google Antigravity returned an error.').slice(0, 500)
}

async function requestJson(session: AntigravitySession, url: string, body: Record<string, unknown>, timeoutMs = 30_000): Promise<{ response: Response; body: Record<string, unknown> }> {
  const response = await fetch(url, { method: 'POST', headers: antigravityHeaders(session), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
  const parsed = asRecord(await response.json().catch(() => null)) ?? {}
  return { response, body: parsed }
}

async function getJson(session: AntigravitySession, url: string, timeoutMs = 15_000): Promise<{ response: Response; body: Record<string, unknown> }> {
  const response = await fetch(url, { method: 'GET', headers: antigravityHeaders(session), signal: AbortSignal.timeout(timeoutMs) })
  const parsed = asRecord(await response.json().catch(() => null)) ?? {}
  return { response, body: parsed }
}

function projectFrom(body: Record<string, unknown>): string | undefined {
  const raw = body.cloudaicompanionProject
  return text(raw) ?? text(asRecord(raw)?.id) ?? text(body.project)
}

function allowedTierIds(body: Record<string, unknown>): { defaultId?: string; ids: string[] } {
  const raw = body.allowedTiers
  if (!Array.isArray(raw)) return { ids: [] }
  const ids: string[] = []
  let defaultId: string | undefined
  for (const entry of raw) {
    const record = asRecord(entry)
    const id = text(record?.id)
    if (!id) continue
    ids.push(id)
    if (record?.isDefault === true && !defaultId) defaultId = id
  }
  return { defaultId: defaultId ?? ids[0], ids }
}

function tierFrom(body: Record<string, unknown>): { id?: string; name?: string; onboardTierId: string } {
  const paid = asRecord(body.paidTier)
  const current = asRecord(body.currentTier)
  const allowed = allowedTierIds(body)
  const chosen = paid ?? current
  const id = text(chosen?.id)
  const name = text(chosen?.name)
  const preferredOnboard =
    (id && (allowed.ids.length === 0 || allowed.ids.includes(id)) ? id : undefined) ??
    (text(current?.id) && allowed.ids.includes(text(current?.id)!) ? text(current?.id) : undefined) ??
    allowed.defaultId ??
    id ??
    'free-tier'
  return { id: id ?? allowed.defaultId, name, onboardTierId: preferredOnboard }
}

async function pollOnboardOperation(session: AntigravitySession, base: string, operationName: string): Promise<Record<string, unknown> | null> {
  const cleanName = operationName.replace(/^\/+/, '')
  for (let i = 0; i < ONBOARD_POLL_ATTEMPTS; i++) {
    await delay(ONBOARD_POLL_DELAY_MS)
    try {
      const polled = await getJson(session, `${base}/v1internal/${cleanName}`)
      if (polled.response.status === 401) throw new AntigravityAuthError('Google rejected the Antigravity sign-in. Sign in again in Settings.')
      if (!polled.response.ok) return null
      if (polled.body.done === true) return polled.body
    } catch (err) {
      if (err instanceof AntigravityAuthError) throw err
      return null
    }
  }
  return null
}

/** Bootstrap the user's Cloud Code project, provisioning it when necessary. */
async function ensureProject(
  originalCredential: string,
  session: AntigravitySession,
  options: { force?: boolean; allowMissingProject?: boolean } = {},
): Promise<boolean> {
  if (!options.force && session.projectId) return true
  const bases = uniqueStrings([ANTIGRAVITY_API_BASE, ANTIGRAVITY_ADMIN_BASE, ...ANTIGRAVITY_BASE_URLS])
  let lastError: Error | null = null
  let sawOkLoad = false

  for (const base of bases) {
    let loaded: { response: Response; body: Record<string, unknown> }
    try {
      loaded = await requestJson(session, `${base}/v1internal:loadCodeAssist`, { metadata: METADATA })
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))
      continue
    }
    if (loaded.response.status === 401) throw new AntigravityAuthError('Google rejected the Antigravity sign-in. Sign in again in Settings.')
    if (!loaded.response.ok) {
      lastError = new Error(`Antigravity account setup failed (${loaded.response.status}): ${errorMessage(loaded.body)}`)
      continue
    }
    sawOkLoad = true
    const project = projectFrom(loaded.body)
    const tier = tierFrom(loaded.body)
    if (tier.id) session.planType = tier.id
    if (project) {
      session.projectId = project
      noteAntigravitySessionUpdate(originalCredential, session)
      return true
    }

    const tierCandidates = uniqueStrings([tier.onboardTierId, 'free-tier'])
    for (const tierId of tierCandidates) {
      let onboard: { response: Response; body: Record<string, unknown> }
      try {
        onboard = await requestJson(session, `${base}/v1internal:onboardUser`, {
          tierId,
          metadata: METADATA,
        }, 60_000)
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
        continue
      }
      if (onboard.response.status === 401) throw new AntigravityAuthError('Google rejected the Antigravity sign-in. Sign in again in Settings.')
      if (!onboard.response.ok) {
        lastError = new Error(`Antigravity account setup failed (${onboard.response.status}): ${errorMessage(onboard.body)}`)
        continue
      }
      let opBody = onboard.body
      const opName = text(opBody.name)
      if (opBody.done !== true && opName) {
        const finished = await pollOnboardOperation(session, base, opName)
        if (finished) opBody = finished
      }
      const operationResponse = asRecord(opBody.response)
      const onboardProject = projectFrom(opBody) ?? projectFrom(operationResponse ?? {})
      if (onboardProject) {
        session.projectId = onboardProject
        noteAntigravitySessionUpdate(originalCredential, session)
        return true
      }

      // A successful onboarding operation may return before the project is visible
      // to loadCodeAssist. Retry the bootstrap once after provisioning.
      try {
        const retry = await requestJson(session, `${base}/v1internal:loadCodeAssist`, { metadata: METADATA })
        const retryTier = tierFrom(retry.body)
        if (retryTier.id) session.planType = retryTier.id
        const retryProject = projectFrom(retry.body)
        if (retryProject) {
          session.projectId = retryProject
          noteAntigravitySessionUpdate(originalCredential, session)
          return true
        }
      } catch {
        // Fall through to next candidate/base.
      }
    }
  }

  if (session.planType) noteAntigravitySessionUpdate(originalCredential, session)
  if (options.allowMissingProject && sawOkLoad) return false
  if (lastError) throw lastError
  throw new Error('Antigravity did not assign a Cloud Code project to this Google account. Open Antigravity once or check the account entitlement, then try again.')
}

function candidateText(body: Record<string, unknown>): string {
  const response = asRecord(body.response) ?? body
  const candidates = Array.isArray(response.candidates) ? response.candidates : []
  return candidates.map((candidate) => {
    const content = asRecord(asRecord(candidate)?.content)
    const parts = Array.isArray(content?.parts) ? content.parts : []
    return parts.map((part) => text(asRecord(part)?.text) ?? '').join('')
  }).join('')
}

export class AntigravityGateway extends ProviderGateway {
  private get credential(): string {
    const raw = (this.config.api_key ?? '').trim()
    if (!raw) throw new AntigravityAuthError(NOT_SIGNED_IN)
    return raw
  }

  private async session(forceRefresh = false): Promise<AntigravitySession> {
    return getAntigravitySession(this.credential, { forceRefresh })
  }

  private async fetchModelsAcrossBases(
    credential: string,
    session: AntigravitySession,
    candidateBases: readonly string[],
  ): Promise<{ models: ModelInfo[]; rateLimitError?: Error; httpError?: Error; sawEmptyOk: boolean }> {
    const bases = uniqueStrings([...candidateBases])
    let rateLimitError: Error | undefined
    let httpError: Error | undefined
    let sawEmptyOk = false

    for (const base of bases) {
      const payloads: Array<Record<string, unknown>> = session.projectId ? [{ project: session.projectId }, {}] : [{}]
      for (const payload of payloads) {
        let result: { response: Response; body: Record<string, unknown> }
        try {
          result = await requestJson(session, `${base}/v1internal:fetchAvailableModels`, payload)
        } catch (err) {
          if (!httpError) httpError = err instanceof Error ? err : new Error(String(err))
          continue
        }
        if (result.response.status === 401) throw new AntigravityAuthError('Google rejected the Antigravity sign-in. Sign in again in Settings.')
        if (result.response.status === 429) {
          rateLimitError = new Error(`Rate limit (429): ${errorMessage(result.body)}`)
          break
        }
        if (!result.response.ok) {
          console.warn(`[antigravity] fetchAvailableModels non-OK`, {
            base,
            withProject: Boolean(payload.project),
            status: result.response.status,
            error: errorMessage(result.body),
          })
          const candidateError = new Error(`Failed to fetch Antigravity models (${result.response.status}): ${errorMessage(result.body)}`)
          if (!httpError || result.response.status !== 404) httpError = candidateError
          continue
        }
        sawEmptyOk = true
        const models = parseAntigravityModels(result.body)
        if (models.length > 0) {
          session.apiBase = base
          noteAntigravitySessionUpdate(credential, session)
          return { models, sawEmptyOk: true }
        }
        console.warn(`[antigravity] fetchAvailableModels yielded 0 usable models`, {
          base,
          withProject: Boolean(payload.project),
          keys: Object.keys(result.body),
          planType: session.planType,
        })
      }
    }
    return { models: [], rateLimitError, httpError, sawEmptyOk }
  }

  async listModels(): Promise<ModelInfo[]> {
    const credential = this.credential
    let session = await this.session()
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const hadCachedProject = Boolean(session.projectId)
        const hasProject = await ensureProject(credential, session, { allowMissingProject: true })

        // Try Antigravity's primary endpoint first; if a stale/cross-host cached
        // projectId yielded no models, refresh loadCodeAssist on Antigravity's
        // endpoint BEFORE falling back to standard Cloud Code or sandbox hosts.
        const primaryBases = uniqueStrings([session.apiBase, ANTIGRAVITY_API_BASE])
        let fetched = await this.fetchModelsAcrossBases(credential, session, primaryBases)
        if (fetched.models.length > 0) return fetched.models

        if (hadCachedProject) {
          session.projectId = undefined
          session.apiBase = undefined
          const refreshed = await ensureProject(credential, session, { force: true, allowMissingProject: true })
          if (refreshed || !fetched.sawEmptyOk) {
            fetched = await this.fetchModelsAcrossBases(credential, session, [ANTIGRAVITY_API_BASE])
            if (fetched.models.length > 0) return fetched.models
          }
        }

        const fallbackBases = ANTIGRAVITY_BASE_URLS.filter((base) => !primaryBases.includes(base))
        const fallback = await this.fetchModelsAcrossBases(credential, session, fallbackBases)
        if (fallback.models.length > 0) return fallback.models

        const rateLimitError = fetched.rateLimitError ?? fallback.rateLimitError
        const httpError = fetched.httpError ?? fallback.httpError
        const sawEmptyOk = fetched.sawEmptyOk || fallback.sawEmptyOk
        if (rateLimitError) throw rateLimitError
        if (!sawEmptyOk && httpError) throw httpError
        if (!hasProject && !session.projectId) {
          throw new Error('Antigravity did not assign a Cloud Code project to this Google account. Open Antigravity once or check the account entitlement, then try again.')
        }
        throw new Error('Antigravity reported no models for this Google account.')
      } catch (err) {
        if (err instanceof AntigravityAuthError && attempt === 0) {
          invalidateAntigravityAccessToken(credential)
          session = await this.session(true)
          continue
        }
        throw err
      }
    }
    throw new AntigravityAuthError('Google rejected the Antigravity sign-in. Sign in again in Settings.')
  }

  async chatCompletion(messages: Array<{ role: string; content: string }>, options: { model?: string | null; temperature?: number; maxTokens?: number; attachments?: GatewayAttachment[] } = {}): Promise<ChatResult> {
    const model = options.model || this.config.selected_model
    if (!model) throw new Error('Choose an Antigravity model in Settings.')
    const credential = this.credential
    const request = buildAntigravityRequest(messages, options.attachments)
    let session = await this.session()
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await ensureProject(credential, session, { allowMissingProject: true })
        const bases = uniqueStrings([session.apiBase, ANTIGRAVITY_API_BASE, ANTIGRAVITY_ADMIN_BASE, ...ANTIGRAVITY_BASE_URLS])
        let lastError: Error | undefined
        for (const base of bases) {
          let result: { response: Response; body: Record<string, unknown> }
          try {
            result = await requestJson(session, `${base}/v1internal:generateContent`, {
              ...(session.projectId ? { project: session.projectId } : {}),
              model,
              request: {
                contents: request.contents,
                systemInstruction: { role: 'system', parts: [{ text: request.system }] },
                generationConfig: {
                  ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
                  ...(typeof options.maxTokens === 'number' ? { maxOutputTokens: options.maxTokens } : {}),
                },
              },
              requestId: randomUUID(),
            }, 120_000)
          } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err))
            continue
          }
          if (result.response.status === 401) throw new AntigravityAuthError('Google rejected the Antigravity sign-in. Sign in again in Settings.')
          if (result.response.status === 429) throw new Error(`Rate limit (429): ${errorMessage(result.body)}`)
          if (!result.response.ok) {
            const candidateError = new Error(`Antigravity request failed (${result.response.status}): ${errorMessage(result.body)}`)
            if (!lastError || result.response.status !== 404) lastError = candidateError
            continue
          }
          session.apiBase = base
          const response = asRecord(result.body.response) ?? result.body
          const usage = asRecord(response.usageMetadata)
          return {
            response: candidateText(result.body).trim(),
            model,
            usage: {
              prompt_tokens: number(usage?.promptTokenCount),
              completion_tokens: number(usage?.candidatesTokenCount),
              total_tokens: number(usage?.totalTokenCount),
            },
            raw_response: result.body,
          }
        }
        throw lastError ?? new Error('Antigravity request failed.')
      } catch (err) {
        if (err instanceof AntigravityAuthError && attempt === 0) {
          invalidateAntigravityAccessToken(credential)
          session = await this.session(true)
          continue
        }
        throw err
      }
    }
    throw new AntigravityAuthError('Google rejected the Antigravity sign-in. Sign in again in Settings.')
  }

  async validateKey(): Promise<boolean> {
    try {
      await this.listModels()
      return true
    } catch {
      return false
    }
  }
}
