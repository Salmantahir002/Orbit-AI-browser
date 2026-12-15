// Subscription providers: Claude Code (official CLI bridge), Google Antigravity (OAuth), and OpenAI Codex (OAuth).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { defaultProviderConfig, providerHasCredentials } from '../src/services/llmGateways/base.js'
import { createGateway } from '../src/services/llmGateways/factory.js'
import { ClaudeCodeGateway, buildClaudePrompt } from '../src/services/llmGateways/claudeCode.js'
import {
  AntigravityGateway,
  buildAntigravityRequest,
  parseAntigravityModels,
} from '../src/services/llmGateways/antigravity.js'
import {
  ANTIGRAVITY_REDIRECT_URI,
  ANTIGRAVITY_OAUTH_CLIENT_SECRET,
  buildAntigravityAuthorizeUrl,
  exchangeAntigravityAuthorizationCode,
  getRotatedAntigravityCredential,
  serializeAntigravityCredential,
} from '../src/services/antigravity/antigravityAuth.js'
import {
  OpenAICodexGateway,
  buildCodexResponsesRequest,
  parseCodexModels,
  parseCodexResponsesStream,
} from '../src/services/llmGateways/openaiCodex.js'
import {
  OPENAI_CODEX_CLIENT_ID,
  OPENAI_CODEX_ORIGINATOR,
  OPENAI_CODEX_REDIRECT_URI,
  buildCodexAuthorizeUrl,
  clearCodexCaches,
  extractCodexClaims,
  getRotatedCodexCredential,
  serializeCodexCredential,
} from '../src/services/openaiCodex/openaiCodexAuth.js'
import {
  OPENAI_CODEX_USAGE_URL,
  clearCodexUsageCache,
  fetchOpenAICodexUsage,
  formatCodexWindowLabel,
  parseCodexUsageResponse,
} from '../src/services/openaiCodex/openaiCodexUsage.js'
import { cleanClaudeEnv, resetClaudeBinaryCache } from '../src/services/claudeCode/claudeCodeCli.js'
import { LlmProviderManager, PlannerProviderError, llmProviderManager } from '../src/services/llmProviderManager.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const FAKE_SCRIPT = path.join(here, 'fixtures', 'fake-claude', 'fake-claude.mjs')

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('credentials', () => {
  it('Claude Code is keyless; OAuth providers need their encrypted credential bundle', () => {
    expect(providerHasCredentials({ provider_type: 'claude_code', api_key: '' })).toBe(true)
    expect(providerHasCredentials({ provider_type: 'antigravity', api_key: '' })).toBe(false)
    expect(providerHasCredentials({ provider_type: 'antigravity', api_key: '{"refresh_token":"rt"}' })).toBe(true)
    expect(providerHasCredentials({ provider_type: 'openai_codex', api_key: '' })).toBe(false)
    expect(providerHasCredentials({ provider_type: 'openai_codex', api_key: '{"refresh_token":"rt"}' })).toBe(true)
    expect(providerHasCredentials({ provider_type: 'openai_compatible', api_key: '' })).toBe(false)
    expect(providerHasCredentials(null)).toBe(false)
  })

  it('factory builds the subscription gateways', () => {
    expect(createGateway(defaultProviderConfig({ id: 'claude-code', name: 'C', provider_type: 'claude_code' }))).toBeInstanceOf(ClaudeCodeGateway)
    expect(createGateway(defaultProviderConfig({ id: 'antigravity', name: 'A', provider_type: 'antigravity' }))).toBeInstanceOf(AntigravityGateway)
    expect(createGateway(defaultProviderConfig({ id: 'openai-codex', name: 'O', provider_type: 'openai_codex' }))).toBeInstanceOf(OpenAICodexGateway)
  })
})

// ---------------------------------------------------------------- Claude Code

describe('Claude Code prompt and environment', () => {
  it('keeps a single turn as-is and folds history into a transcript', () => {
    expect(buildClaudePrompt([{ role: 'system', content: 'S' }, { role: 'user', content: 'Hi' }])).toEqual({ system: 'S', prompt: 'Hi' })
    const folded = buildClaudePrompt([
      { role: 'system', content: 'S1' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'answer' },
      { role: 'system', content: 'S2' },
      { role: 'user', content: 'second' },
    ])
    expect(folded.system).toBe('S1\n\nS2')
    expect(folded.prompt).toBe('<conversation_history>\nUser: first\n\nAssistant: answer\n</conversation_history>\n\nsecond')
  })

  it('removes variables a parent Claude Code session would leak, keeps the config dir', () => {
    const env = cleanClaudeEnv({
      PATH: '/bin',
      CLAUDECODE: '1',
      CLAUDE_CODE_SIMPLE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'sdk',
      CLAUDE_AGENT_SDK_VERSION: '1',
      ANTHROPIC_API_KEY: 'sk-ant-x',
      ANTHROPIC_BASE_URL: 'http://proxy',
      CLAUDE_CONFIG_DIR: '/home/u/.claude',
      claude_code_lowercase: 'x',
    })
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/home/u/.claude' })
  })
})

describe('ClaudeCodeGateway against a fake CLI', () => {
  // A directory with a space in its name exercises argument quoting.
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit fake claude '))
  const saved = { ...process.env }

  beforeAll(() => {
    let shim: string
    if (process.platform === 'win32') {
      shim = path.join(binDir, 'claude.cmd')
      fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${FAKE_SCRIPT}" %*\r\n`)
    } else {
      shim = path.join(binDir, 'claude')
      fs.writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_SCRIPT}" "$@"\n`, { mode: 0o755 })
    }
    process.env.ORBIT_CLAUDE_PATH = shim
  })

  beforeEach(() => {
    resetClaudeBinaryCache()
    delete process.env.FAKE_CLAUDE_FAIL
    delete process.env.FAKE_CLAUDE_LOGGED_OUT
  })

  afterAll(() => {
    process.env = saved
    resetClaudeBinaryCache()
    fs.rmSync(binDir, { recursive: true, force: true })
  })

  const gateway = () => new ClaudeCodeGateway(defaultProviderConfig({ id: 'claude-code', name: 'Claude Code', provider_type: 'claude_code' }))

  it('lists the models Claude Code reports, deduplicated and in its order', async () => {
    const models = await gateway().listModels()
    expect(models).toEqual([
      { id: 'default', name: 'Default (recommended) (claude-opus-5-5)', description: 'Use the default model' },
      { id: 'sonnet', name: 'Sonnet (claude-sonnet-5-5)', description: undefined },
      { id: 'claude-fable-5-2[1m]', name: 'Fable', description: undefined },
    ])
  }, 30_000)

  it('refuses to list models when Claude Code is signed out', async () => {
    process.env.FAKE_CLAUDE_LOGGED_OUT = '1'
    await expect(gateway().listModels()).rejects.toThrow(/not signed in/)
  }, 30_000)

  it('sends system prompt by file, images as blocks, and runs tool-less in safe mode', async () => {
    process.env.CLAUDE_CODE_SIMPLE = '1'
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-leak'
    const result = await gateway().chatCompletion(
      [
        { role: 'system', content: 'You are Kimo. "Quotes" & ampersands %PATH% stay intact.' },
        { role: 'user', content: 'What is on this page?' },
      ],
      { model: 'sonnet', attachments: [{ name: 'a.png', type: 'image/png', data: 'data:image/png;base64,AAAA', isImage: true }] },
    )
    const report = JSON.parse(result.response)
    expect(report.system).toBe('You are Kimo. "Quotes" & ampersands %PATH% stay intact.')
    expect(report.text).toBe('What is on this page?')
    expect(report.images).toEqual(['image/png'])
    expect(report.tools).toBe('')
    expect(report.settingSources).toBe('')
    expect(report.safeMode).toBe(true)
    expect(report.noPersistence).toBe(true)
    expect(report.inheritedSimple).toBeNull()
    expect(report.inheritedApiKey).toBeNull()
    // The private system-prompt file is removed once the run ends.
    expect(fs.existsSync(report.systemFile)).toBe(false)
    expect(result.model).toBe('resolved-sonnet')
    expect(result.usage).toEqual({ prompt_tokens: 16, completion_tokens: 7, total_tokens: 23 })
  }, 30_000)

  it('maps a signed-out run to an auth error the planner classifies as auth', async () => {
    process.env.FAKE_CLAUDE_FAIL = 'auth'
    const error = await gateway().chatCompletion([{ role: 'user', content: 'hi' }]).catch((exc: unknown) => exc)
    expect(String(error)).toMatch(/Authentication failed \(401\)/)
    expect(PlannerProviderError.from(error).kind).toBe('auth')
  }, 30_000)

  it('maps a plan usage limit to a rate-limit error', async () => {
    process.env.FAKE_CLAUDE_FAIL = 'rate'
    const error = await gateway().chatCompletion([{ role: 'user', content: 'hi' }]).catch((exc: unknown) => exc)
    expect(PlannerProviderError.from(error).kind).toBe('rate_limit')
  }, 30_000)

  describe('Agent mode through the real /agent/plan route', () => {
    const recordFile = path.join(binDir, 'record.json')
    const planBody = {
      goal: 'sign in',
      working_memory: { goal: 'sign in' },
      page_state: {
        url: 'https://example.test/login', title: 'Login',
        elements: [{ id: 'e1', role: 'textbox', name: 'Username' }, { id: 'e2', role: 'button', name: 'Sign in' }],
        focusedElementId: null, dialogs: [], validationErrors: [], selectedElementIds: [], truncated: false,
      },
    }

    beforeEach(() => {
      llmProviderManager.setActiveProvider(defaultProviderConfig({ id: 'claude-code', name: 'Claude Code', provider_type: 'claude_code', selected_model: 'sonnet' }))
      process.env.FAKE_CLAUDE_RECORD = recordFile
    })
    afterEach(() => {
      llmProviderManager.clearActiveProvider()
      delete process.env.FAKE_CLAUDE_REPLY
      delete process.env.FAKE_CLAUDE_RECORD
    })

    it('plans with no API key, sending the full planner prompt by file', async () => {
      process.env.FAKE_CLAUDE_REPLY = '{"tool": "click", "arguments": {"target": "e2"}, "confidence": 0.9, "reason": "sign in button"}'
      const app = await buildApp()
      const res = await app.inject({ method: 'POST', url: '/api/v1/agent/plan', payload: planBody })
      await app.close()
      expect(res.statusCode).toBe(200)
      expect(res.json().tool_call).toEqual({ tool: 'click', arguments: { target: 'e2' }, requires_approval: false })
      const seen = JSON.parse(fs.readFileSync(recordFile, 'utf8'))
      // Tens of KB: far past what a Windows command line could carry.
      expect(seen.system.length).toBeGreaterThan(8000)
      expect(seen.system).toContain('autonomous browser agent')
      expect(seen.text).toContain('sign in')
      expect(seen.inheritedSimple).toBeNull()
    }, 60_000)

    it('stops the agent with 503 when Claude Code is signed out', async () => {
      process.env.FAKE_CLAUDE_FAIL = 'auth'
      const app = await buildApp()
      const res = await app.inject({ method: 'POST', url: '/api/v1/agent/plan', payload: planBody })
      await app.close()
      expect(res.statusCode).toBe(503)
      expect(res.json().detail).toMatch(/not signed in/)
    }, 60_000)

    it('backs off with 429 when the plan limit is reached', async () => {
      process.env.FAKE_CLAUDE_FAIL = 'rate'
      const app = await buildApp()
      const res = await app.inject({ method: 'POST', url: '/api/v1/agent/plan', payload: planBody })
      await app.close()
      expect(res.statusCode).toBe(429)
    }, 60_000)
  })

  it('reports a missing CLI plainly', async () => {
    process.env.ORBIT_CLAUDE_PATH = path.join(binDir, 'missing-claude.exe')
    const env = { ...process.env, PATH: '', Path: '', USERPROFILE: binDir, HOME: binDir, APPDATA: binDir }
    const original = process.env
    process.env = env
    resetClaudeBinaryCache()
    try {
      await expect(gateway().listModels()).rejects.toThrow(/not installed/)
    } finally {
      process.env = original
      process.env.ORBIT_CLAUDE_PATH = path.join(binDir, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    }
  })
})

/* Removed Antigravity CLI tests: the provider no longer starts or requires `agy`.
// ---------------------------------------------------------------- Antigravity CLI (`agy`)

describe.skip('Antigravity CLI parsing and environment (removed)', () => {
  it('strips inherited Gemini/Google API key overrides while keeping PATH', () => {
    const env = cleanAgyEnv({
      PATH: '/bin',
      GEMINI_API_KEY: 'AIza-should-not-leak',
      GOOGLE_API_KEY: 'AIza-also-removed',
      GOOGLE_GENAI_USE_VERTEXAI: '1',
      ANTIGRAVITY_API_KEY: 'ag-key',
      HOME: '/home/u',
    })
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/u' })
  })

  it('parses both formatted text and JSON output from `agy models`, skipping image/embedding slugs', () => {
    const text = [
      '\u001b[1mAvailable models:\u001b[0m',
      '  * gemini-4-neon-high   Gemini 4 Neon (High)  - Default flagship',
      '    claude-sonnet-4-6    Claude Sonnet 4.6',
      '    gemini-3-image       Image output',
    ].join('\n')
    expect(parseAgyModelsOutput(text)).toEqual([
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', description: 'Default flagship' },
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    ])

    const json = JSON.stringify({
      models: [
        { slug: 'gemini-4-neon-high', display_name: 'Gemini 4 Neon (High)' },
        { slug: 'disabled-one', display_name: 'Old', disabled: true },
      ],
    })
    expect(parseAgyModelsOutput(json)).toEqual([{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }])
  })

  it('parses the real `agy models` tab-separated listing', () => {
    expect(parseAgyModelsOutput('Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n')).toEqual([
      { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
      { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
    ])
  })

  it('folds a chat the same way as Claude Code and names images it cannot send', () => {
    const messages = [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: 'second' },
    ]
    const folded = buildAgyPrompt(messages)
    expect(folded).toEqual(buildClaudePrompt(messages))
    expect(folded.system).toBe('Be brief.')
    expect(folded.prompt).toBe('<conversation_history>\nUser: first\n\nAssistant: reply\n</conversation_history>\n\nsecond')

    const withFiles = buildAgyPrompt([{ role: 'user', content: 'What is this?' }], [
      { name: 'shot.png', type: 'image/png', data: 'data:image/png;base64,AAAA', isImage: true },
      // Text files are already folded into the user turn by LlmProviderManager: never added twice.
      { name: 'notes.txt', type: 'text/plain', data: '', isImage: false, textContent: 'NOTES' },
    ])
    expect(withFiles.prompt).toMatch(/^\[The user attached an image \(shot\.png\)/)
    expect(withFiles.prompt.endsWith('What is this?')).toBe(true)
    expect(withFiles.prompt).not.toContain('NOTES')
  })

  it('parses stream-json events, falling back to streamed deltas', () => {
    const stream = [
      '{"event":"init","conversation_id":"c1","init":{"model":"gemini-4-neon-high","tools":[]}}',
      '{"event":"step_update","step_update":{"step_index":1,"step_type":"agent_response","text_delta":"Hel"}}',
      '{"event":"step_update","step_update":{"step_index":1,"step_type":"agent_response","text_delta":"lo\\n"}}',
      '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"Hello\\n","usage":{"input_tokens":10,"output_tokens":4,"total_tokens":14}}}',
    ]
    expect(parseAgyOutput(stream.join('\n'))).toEqual({
      text: 'Hello',
      promptTokens: 10,
      completionTokens: 4,
      totalTokens: 14,
      conversationId: 'c1',
      model: 'gemini-4-neon-high',
      status: 'SUCCESS',
    })
    // A run that ends without `response` still yields the streamed text.
    expect(parseAgyOutput(stream.slice(0, 3).join('\n')).text).toBe('Hello')
    // `--output-format json` prints the result object bare.
    expect(parseAgyOutput('{"conversation_id":"c2","status":"ERROR","response":"","error":"quota"}')).toMatchObject({
      conversationId: 'c2',
      status: 'ERROR',
      error: 'quota',
    })
  })
})

describe.skip('AntigravityGateway against a fake `agy` CLI (removed)', () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit fake agy '))
  const saved = { ...process.env }

  beforeAll(() => {
    let shim: string
    if (process.platform === 'win32') {
      shim = path.join(binDir, 'agy.cmd')
      fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${FAKE_AGY_SCRIPT}" %*\r\n`)
    } else {
      shim = path.join(binDir, 'agy')
      fs.writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGY_SCRIPT}" "$@"\n`, { mode: 0o755 })
    }
    process.env.ORBIT_ANTIGRAVITY_PATH = shim
  })

  beforeEach(() => {
    delete process.env.FAKE_AGY_FAIL
    delete process.env.FAKE_AGY_LOGGED_OUT
    delete process.env.FAKE_AGY_MODELS_JSON
  })

  afterAll(() => {
    process.env = saved
    fs.rmSync(binDir, { recursive: true, force: true })
  })

  const gateway = (model?: string) =>
    new AntigravityGateway(defaultProviderConfig({ id: 'antigravity', name: 'Google Antigravity', provider_type: 'antigravity', selected_model: model ?? null }))

  it('lists live models from `agy models` (text and JSON) and refuses when signed out', async () => {
    const models = await gateway().listModels()
    expect(models).toEqual([
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    ])

    process.env.FAKE_AGY_MODELS_JSON = '1'
    expect((await gateway().listModels()).map((m) => m.id)).toEqual(['gemini-4-neon-high', 'claude-sonnet-4-6'])

    process.env.FAKE_AGY_LOGGED_OUT = '1'
    await expect(gateway().listModels()).rejects.toThrow(/not signed in/)
  }, 30_000)

  it('runs a tool-less custom agent with Orbit\'s system prompt, sending the turn over stdin', async () => {
    process.env.GEMINI_API_KEY = 'AIza-should-not-leak'
    const cleanLog = path.join(binDir, 'cleaned.log')
    process.env.FAKE_AGY_CLEAN_LOG = cleanLog
    const system = 'You are Kimo. "Quotes" & ampersands %PATH% stay intact.\n\n# A heading of our own\n---\nnot frontmatter'
    const result = await gateway('claude-sonnet-4-6').chatCompletion([
      { role: 'system', content: system },
      { role: 'user', content: 'Summarize this page.\nLine two & "quotes".' },
    ])
    const report = JSON.parse(result.response)
    expect(report.system).toBe(system)
    expect(report.prompt).toBe('Summarize this page.\nLine two & "quotes".')
    expect(report.model).toBe('claude-sonnet-4-6')
    expect(report.excludeDefaults).toBe(true)
    expect(report.tools).toBe('[]')
    expect(report.rules).toBe('[]')
    expect(report.settings).toEqual({ agentMode: '' })
    expect(report.disableSlashCommands).toBe(true)
    expect(report.promptOnCommandLine).toBe(false)
    expect(report.inheritedGeminiKey).toBeNull()
    // Antigravity's trailing newline is trimmed, as an API provider would answer.
    expect(result.response.endsWith('}')).toBe(true)
    expect(result.model).toBe('claude-sonnet-4-6')
    expect(result.usage).toEqual({ prompt_tokens: 18, completion_tokens: 9, total_tokens: 27 })
    // The one-request agent file is gone, and the saved conversation is cleaned up.
    expect(fs.existsSync(path.join(agyWorkDir(), '.agents', 'agents', `${report.agent}.md`))).toBe(false)
    await vi.waitFor(() => expect(fs.readFileSync(cleanLog, 'utf8')).toContain('c0ffee00-1111-2222-3333-444455556666'), { timeout: 10_000 })
    delete process.env.FAKE_AGY_CLEAN_LOG
  }, 30_000)

  it('uses the streamed text when the result event carries no response', async () => {
    process.env.FAKE_AGY_NO_RESULT_TEXT = '1'
    process.env.FAKE_AGY_REPLY = 'Plain **markdown** answer'
    try {
      const result = await gateway('gemini-4-neon-high').chatCompletion([{ role: 'user', content: 'hi' }])
      expect(result.response).toBe('Plain **markdown** answer')
    } finally {
      delete process.env.FAKE_AGY_NO_RESULT_TEXT
      delete process.env.FAKE_AGY_REPLY
    }
  }, 30_000)

  it('works in Agent Mode through the real /api/v1/agent/plan route, with the full planner prompt', async () => {
    llmProviderManager.setActiveProvider(
      defaultProviderConfig({ id: 'antigravity', name: 'Google Antigravity', provider_type: 'antigravity', selected_model: 'gemini-4-neon-high' }),
    )
    const recordFile = path.join(binDir, 'agy-record.json')
    process.env.FAKE_AGY_RECORD = recordFile
    process.env.FAKE_AGY_REPLY = '{"tool": "click", "arguments": {"target": "e2"}, "confidence": 0.92, "reason": "click sign in"}'
    // Far more page state than a Windows command line could ever carry.
    const elements = [
      { id: 'e1', role: 'textbox', name: 'Username' },
      { id: 'e2', role: 'button', name: 'Sign in' },
      ...Array.from({ length: 400 }, (_, i) => ({ id: `e${i + 3}`, role: 'link', name: `Footer link number ${i + 3} with a long label` })),
    ]
    try {
      const app = await buildApp()
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/agent/plan',
        payload: {
          goal: 'sign in',
          working_memory: { goal: 'sign in' },
          page_state: {
            url: 'https://example.test/login',
            title: 'Login',
            elements,
            focusedElementId: null,
            dialogs: [],
            validationErrors: [],
            selectedElementIds: [],
            truncated: false,
          },
        },
      })
      await app.close()
      expect(res.statusCode).toBe(200)
      expect(res.json().tool_call).toEqual({ tool: 'click', arguments: { target: 'e2' }, requires_approval: false })
      const seen = JSON.parse(fs.readFileSync(recordFile, 'utf8'))
      expect(seen.system.length).toBeGreaterThan(8000)
      expect(seen.system).toContain('autonomous browser agent')
      expect(seen.prompt).toContain('sign in')
      // Nothing was trimmed: the last element of the page state reached the model.
      expect(seen.prompt).toContain('Footer link number 402')
    } finally {
      delete process.env.FAKE_AGY_REPLY
      delete process.env.FAKE_AGY_RECORD
      llmProviderManager.clearActiveProvider()
    }
  }, 60_000)

  it('explains a model the account no longer offers', async () => {
    const error = await gateway('retired-model').chatCompletion([{ role: 'user', content: 'hi' }]).catch((exc: unknown) => exc)
    expect(String(error)).toMatch(/does not offer the selected model.*Fetch Models/)
  }, 30_000)

  it('classifies signed-out and quota errors for PlannerProviderError and reports status route', async () => {
    process.env.FAKE_AGY_FAIL = 'auth'
    const authErr = await gateway('gemini-4-neon-high').chatCompletion([{ role: 'user', content: 'hi' }]).catch((exc: unknown) => exc)
    expect(PlannerProviderError.from(authErr).kind).toBe('auth')

    process.env.FAKE_AGY_FAIL = 'rate'
    const rateErr = await gateway('gemini-4-neon-high').chatCompletion([{ role: 'user', content: 'hi' }]).catch((exc: unknown) => exc)
    expect(PlannerProviderError.from(rateErr).kind).toBe('rate_limit')

    const app = await buildApp()
    const status = await app.inject({ method: 'GET', url: '/api/v1/providers/antigravity/status' })
    expect(status.statusCode).toBe(200)
    expect(status.json()).toMatchObject({ installed: true, logged_in: true, email: 'dev@example.com', subscription_type: 'Pro' })
    await app.close()
  }, 30_000)

  it('reports a missing `agy` binary plainly', async () => {
    process.env.ORBIT_ANTIGRAVITY_PATH = path.join(binDir, 'missing-agy.exe')
    const env = { ...process.env, PATH: '', Path: '', USERPROFILE: binDir, HOME: binDir, LOCALAPPDATA: binDir }
    const original = process.env
    process.env = env
    try {
      await expect(gateway().listModels()).rejects.toThrow(/not installed/)
    } finally {
      process.env = original
      process.env.ORBIT_ANTIGRAVITY_PATH = path.join(binDir, process.platform === 'win32' ? 'agy.cmd' : 'agy')
    }
  })
})
*/

describe('Antigravity OAuth Cloud Code gateway', () => {
  const credential = serializeAntigravityCredential({
    refresh_token: 'ag-refresh',
    access_token: 'ag-access',
    expires_at: Date.now() + 3_600_000,
    project_id: 'aicode-consumers',
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('parses Cloud Code model maps and builds a text-only Gemini request', () => {
    expect(parseAntigravityModels({ models: {
      'gemini-4-hydrogen-high': { model: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)' },
      'gemini-3-image': { model: 'gemini-3-image', displayName: 'Image' },
    } })).toEqual([{ id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)', description: undefined }])
    const request = buildAntigravityRequest([
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'hello' },
    ], [{ name: 'shot.png', type: 'image/png', data: '', isImage: true }])
    expect(request.system).toBe('Be concise.')
    expect(request.contents[0]!.parts[0]!.text).toContain('shot.png')
    expect(request.contents[0]!.parts[0]!.text).toContain('hello')
  })

  it('hides unnamed/internal placeholders and deduplicates duplicate display labels', () => {
    expect(parseAntigravityModels({ models: {
      MODEL_PLACEHOLDER_M322: {},
      MODEL_PLACEHOLDER_M578: { displayName: '', isInternal: true },
      'gemini-3.5-flash-lite': { displayName: 'Gemini 3.5 Flash Lite' },
      'MODEL_PLACEHOLDER_M28': { displayName: 'Gemini 3.5 Flash Lite' },
      'claude-sonnet-5-5': { display_name: 'Claude Sonnet 5.5' },
    } })).toEqual([
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', description: undefined },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', description: undefined },
    ])
  })

  it('uses the tier-specific Antigravity picker order instead of auxiliary Cloud Code models', () => {
    expect(parseAntigravityModels({
      models: {
        'nano-banana-3': { displayName: 'Nano Banana 3' },
        'gemini-3.5-flash-lite': { displayName: 'Gemini 3.5 Flash Lite' },
        'gemini-4-hydrogen-low': { displayName: 'Gemini 4 Hydrogen (Low)' },
        'gemini-4-hydrogen-medium': { displayName: 'Gemini 4 Hydrogen (Medium)' },
        'gemini-4-hydrogen-high': { displayName: 'Gemini 4 Hydrogen (High)' },
        'gemini-4-hydrogen-xhigh': { displayName: 'Gemini 4 Hydrogen (Extra)' },
        MODEL_PLACEHOLDER_M525: { displayName: 'Gemini 4 Hydrogen (High)' },
      },
      agentModelSorts: [{ groups: [{ modelIds: [
        'gemini-4-hydrogen-low',
        'gemini-4-hydrogen-medium',
        'gemini-4-hydrogen-high',
        'gemini-4-hydrogen-xhigh',
      ] }] }],
      tieredModelIds: { flashLite: ['gemini-3.5-flash-lite'] },
    })).toEqual([
      { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)', description: undefined },
      { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)', description: undefined },
      { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)', description: undefined },
      { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (Extra)', description: undefined },
    ])

    expect(parseAntigravityModels({
      models: { 'gemini-4-hydrogen-high': { model: 'MODEL_PLACEHOLDER_M525', displayName: 'Gemini 4 Hydrogen (High)' } },
      agentModelSorts: [{ groups: [{ modelIds: ['MODEL_PLACEHOLDER_M525'] }] }],
    })).toEqual([{ id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)', description: undefined }])

    expect(parseAntigravityModels({
      models: {},
      agentModelSorts: [{ groups: [{ modelIds: ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-xhigh'] }] }],
    })).toEqual([
      { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)', description: undefined },
      { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (Extra)', description: undefined },
    ])
  })

  it('lists models and sends Cloud Code generateContent without starting agy', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push(url)
      if (url.endsWith('fetchAvailableModels')) return jsonResponse({ models: { 'gemini-4-hydrogen-high': { model: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)' } } })
      if (url.endsWith('generateContent')) return jsonResponse({ response: {
        candidates: [{ content: { parts: [{ text: 'direct reply' }] } }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 },
      } })
      throw new Error(`unexpected URL ${url}; body=${String(init?.body)}`)
    }))
    const gateway = new AntigravityGateway(defaultProviderConfig({ id: 'antigravity', name: 'Antigravity', provider_type: 'antigravity', api_key: credential, selected_model: 'gemini-4-hydrogen-high' }))
    expect(await gateway.listModels()).toEqual([{ id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)', description: undefined }])
    const result = await gateway.chatCompletion([{ role: 'user', content: 'hello' }])
    expect(result).toMatchObject({ response: 'direct reply', usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } })
    expect(calls).toEqual(expect.arrayContaining([
      'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
      'https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent',
    ]))
  })

  it('builds the hosted Google OAuth URL with PKCE parameters', () => {
    const url = new URL(buildAntigravityAuthorizeUrl({ codeChallenge: 'x'.repeat(43), state: 's'.repeat(24) }))
    expect(url.origin).toBe('https://accounts.google.com')
    expect(url.searchParams.get('redirect_uri')).toBe(ANTIGRAVITY_REDIRECT_URI)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('scope')).toContain('aicode')
  })

  it('sends the installed Antigravity OAuth client secret when exchanging and refreshing tokens', async () => {
    const calls: RequestInit[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {})
      return jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })
    }))
    await exchangeAntigravityAuthorizationCode({ code: 'code', codeVerifier: 'verifier' }).catch(() => undefined)
    const body = new URLSearchParams(String(calls[0]?.body ?? ''))
    expect(body.get('client_secret')).toBe(ANTIGRAVITY_OAUTH_CLIENT_SECRET)
  })

  it('parses object-shaped agentModelSorts, named placeholder tiers, and disabled-sort fallbacks', () => {
    expect(parseAntigravityModels({
      models: {
        'gemini-4-argon-medium': { displayName: 'Gemini 4 Argon' },
        'gemini-3.5-flash-lite': { displayName: 'Gemini 3.5 Flash Lite' },
      },
      agentModelSorts: {
        recommended: {
          id: 'recommended-sort',
          displayName: 'Recommended',
          groups: [{ id: 'primary', modelIds: ['gemini-4-argon-medium'] }],
        },
      },
    })).toEqual([{ id: 'gemini-4-argon-medium', name: 'Gemini 4 Argon (Medium)', description: undefined }])

    expect(parseAntigravityModels({
      models: {
        MODEL_PLACEHOLDER_M26: { displayName: 'Claude Sonnet 4.6' },
        MODEL_PLACEHOLDER_M322: {},
        MODEL_PLACEHOLDER_M578: { displayName: 'Hidden', isInternal: true },
      },
    })).toEqual([{ id: 'MODEL_PLACEHOLDER_M26', name: 'Claude Sonnet 4.6', description: undefined }])

    expect(parseAntigravityModels({
      models: {
        'retired-sort-only': { displayName: 'Retired', disabled: true },
        'gemini-3.5-flash': { displayName: 'Gemini 3.5 Flash' },
      },
      agentModelSorts: [{ groups: [{ modelIds: ['retired-sort-only'] }] }],
    })).toEqual([{ id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', description: undefined }])
  })

  it('falls back across Cloud Code endpoints and empty-project payloads for different account tiers', async () => {
    const calls: Array<{ url: string; body: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const body = String(init?.body ?? '')
      calls.push({ url, body })
      if (url.endsWith('loadCodeAssist')) {
        return jsonResponse({ cloudaicompanionProject: 'free-proj' })
      }
      if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels') {
        return jsonResponse({ models: {} })
      }
      if (url === 'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels') {
        return jsonResponse({
          models: { 'gemini-3.5-pro': { displayName: 'Gemini 3.5 Pro' } },
        })
      }
      if (url === 'https://cloudcode-pa.googleapis.com/v1internal:generateContent') {
        return jsonResponse({
          response: { candidates: [{ content: { parts: [{ text: 'from prod' }] } }] },
        })
      }
      throw new Error(`unexpected URL ${url}`)
    }))
    const tierCred = serializeAntigravityCredential({
      refresh_token: 'ag-refresh-fallback',
      access_token: 'ag-access-fallback',
      expires_at: Date.now() + 3_600_000,
      project_id: 'free-proj',
    })
    const gateway = new AntigravityGateway(defaultProviderConfig({ id: 'antigravity', name: 'Antigravity', provider_type: 'antigravity', api_key: tierCred, selected_model: 'gemini-3.5-pro' }))
    expect(await gateway.listModels()).toEqual([{ id: 'gemini-3.5-pro', name: 'Gemini 3.5 Pro', description: undefined }])
    const chat = await gateway.chatCompletion([{ role: 'user', content: 'hi' }])
    expect(chat.response).toBe('from prod')
    expect(calls.some((c) => c.url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels' && c.body === '{}')).toBe(true)
    expect(calls.some((c) => c.url === 'https://cloudcode-pa.googleapis.com/v1internal:generateContent')).toBe(true)
  })

  it('refreshes stale cloudcode project on daily-cloudcode-pa before falling back and keeps all Hydrogen thinking levels', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as { project?: string }
      if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist') {
        return jsonResponse({
          cloudaicompanionProject: 'agy-free-proj',
          currentTier: { id: 'free-tier', name: 'Free' },
        })
      }
      if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels') {
        if (body.project !== 'agy-free-proj') return jsonResponse({ models: {} })
        return jsonResponse({
          models: {
            'gemini-4-hydrogen-low': { displayName: 'Gemini 4 Hydrogen' },
            'gemini-4-hydrogen-medium': { displayName: 'Gemini 4 Hydrogen' },
            'gemini-4-hydrogen-high': { displayName: 'Gemini 4 Hydrogen' },
            'gemini-4-hydrogen-xhigh': { displayName: 'Gemini 4 Hydrogen' },
          },
          agentModelSorts: [{ groups: [{ modelIds: [
            'gemini-4-hydrogen-low',
            'gemini-4-hydrogen-medium',
            'gemini-4-hydrogen-high',
            'gemini-4-hydrogen-xhigh',
          ] }] }],
        })
      }
      if (url === 'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels') {
        return jsonResponse({
          models: {
            'gemini-3.5-flash-lite': { displayName: 'Gemini 3.5 Flash Lite' },
          },
        })
      }
      throw new Error(`unexpected URL ${url}`)
    }))
    const staleCred = serializeAntigravityCredential({
      refresh_token: 'ag-refresh-free',
      access_token: 'ag-access-free',
      expires_at: Date.now() + 3_600_000,
      project_id: 'stale-cloudcode-proj',
    })
    const gateway = new AntigravityGateway(defaultProviderConfig({ id: 'antigravity', name: 'Antigravity', provider_type: 'antigravity', api_key: staleCred }))
    expect(await gateway.listModels()).toEqual([
      { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)', description: undefined },
      { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)', description: undefined },
      { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)', description: undefined },
      { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (Extra)', description: undefined },
    ])
  })

  it('onboards via allowedTiers LRO polling and persists detected tier plan', async () => {
    const onboardBodies: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist') {
        return jsonResponse({
          allowedTiers: [
            { id: 'free-tier' },
            { id: 'g1-pro-tier', isDefault: true },
          ],
          paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' },
        })
      }
      if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:onboardUser') {
        onboardBodies.push(String(init?.body ?? ''))
        return jsonResponse({ name: 'operations/onboard-123', done: false })
      }
      if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal/operations/onboard-123') {
        return jsonResponse({ done: true, response: { cloudaicompanionProject: { id: 'pro-proj-1' } } })
      }
      if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels') {
        return jsonResponse({
          models: { 'gemini-4-hydrogen-high': { displayName: 'Gemini 4 Hydrogen (High)' } },
          agentModelSorts: [{ groups: [{ modelIds: ['gemini-4-hydrogen-high'] }] }],
        })
      }
      throw new Error(`unexpected URL ${url}`)
    }))

    const freshCred = serializeAntigravityCredential({
      refresh_token: 'ag-refresh-pro',
      access_token: 'ag-access-pro',
      expires_at: Date.now() + 3_600_000,
    })
    const gateway = new AntigravityGateway(defaultProviderConfig({ id: 'antigravity', name: 'Antigravity', provider_type: 'antigravity', api_key: freshCred }))
    const models = await gateway.listModels()
    expect(models).toEqual([{ id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)', description: undefined }])
    expect(JSON.parse(onboardBodies[0]!)).toMatchObject({ tierId: 'g1-pro-tier' })
    const rotated = getRotatedAntigravityCredential(freshCred)
    expect(rotated.rotated).toBe(true)
    expect(rotated.planType).toBe('g1-pro-tier')
    expect(rotated.projectId).toBe('pro-proj-1')
  })
})

// ---------------------------------------------------------------- routes and manager

describe('subscription routes', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('lets Claude Code fetch models without a key and requires OAuth for Antigravity', async () => {
    const app = await buildApp()
    const spy = vi.spyOn(LlmProviderManager.prototype, 'listModelsForConfig').mockResolvedValue([{ id: 'opus', name: 'Opus' }])
    const res1 = await app.inject({ method: 'POST', url: '/api/v1/providers/models', payload: { id: 'claude-code', name: 'Claude Code', provider_type: 'claude_code' } })
    expect(res1.statusCode).toBe(200)
    expect(res1.json()).toEqual({ provider_id: 'claude-code', models: [{ id: 'opus', name: 'Opus' }], count: 1 })

    const res2 = await app.inject({ method: 'POST', url: '/api/v1/providers/models', payload: { id: 'antigravity', name: 'Antigravity', provider_type: 'antigravity', api_key: '{"refresh_token":"rt"}' } })
    expect(res2.statusCode).toBe(200)
    expect(spy).toHaveBeenCalledTimes(2)
    await app.close()
  })

  it('surfaces a subscription provider\'s own reason when listing fails', async () => {
    const app = await buildApp()
    vi.spyOn(ClaudeCodeGateway.prototype, 'listModels').mockRejectedValue(new Error('Authentication failed (401): Claude Code is not signed in.'))
    const res = await app.inject({ method: 'POST', url: '/api/v1/providers/models', payload: { id: 'claude-code', name: 'C', provider_type: 'claude_code' } })
    expect(res.statusCode).toBe(400)
    expect(res.json().detail).toContain('Claude Code is not signed in')
    await app.close()
  })

  it('chats through an active keyless provider and shows its reason on failure', async () => {
    const manager = new LlmProviderManager()
    manager.setActiveProvider(defaultProviderConfig({ id: 'claude-code', name: 'Claude Code', provider_type: 'claude_code', selected_model: 'sonnet' }))
    expect(manager.isConfigured).toBe(true)
    const chat = vi.spyOn(ClaudeCodeGateway.prototype, 'chatCompletion').mockResolvedValueOnce({
      response: 'hello', model: 'claude-sonnet-5-5', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
    expect((await manager.chat({ prompt: 'hi' })).response).toBe('hello')
    expect(chat.mock.calls[0]![1]).toMatchObject({ model: 'sonnet' })

    chat.mockRejectedValueOnce(new Error('Authentication failed (401): Claude Code is not signed in.'))
    expect((await manager.chat({ prompt: 'hi' })).response).toMatch(/Claude Code is not signed in/)
    chat.mockResolvedValueOnce({ response: '{"tool":"finish"}', model: 'm', usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })
    expect(await manager.planChat({ messages: [{ role: 'user', content: 'plan' }] })).toBe('{"tool":"finish"}')
  })
})

// ---------------------------------------------------------------- OpenAI Codex

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

const CODEX_MODELS_RESPONSE = {
  models: [
    { slug: 'gpt-5.3-codex', display_name: 'GPT-5.3 Codex', description: 'Flagship coding model', visibility: 'list', priority: 1 },
    { slug: 'gpt-5.4-mini', display_name: 'GPT-5.4 Mini', visibility: 'list', priority: 0 },
    { slug: 'codex-auto-review', display_name: 'Codex Auto Review', visibility: 'list', priority: 0 },
    { slug: 'harness-only', display_name: 'Harness Only', visibility: 'list', supported_in_api: false, priority: 0 },
    { slug: 'internal-hidden', display_name: 'Hidden', visibility: 'hide', priority: 0 },
    { slug: 'text-embedding-3-small', display_name: 'Embed', visibility: 'list', priority: 2 },
  ],
}

describe('OpenAI Codex OAuth & parsing', () => {
  it('builds the OpenAI Codex PKCE authorize URL with required flow parameters', () => {
    const url = new URL(buildCodexAuthorizeUrl({ codeChallenge: 'c'.repeat(43), state: 's'.repeat(32) }))
    expect(url.origin + url.pathname).toBe('https://auth.openai.com/oauth/authorize')
    expect(url.searchParams.get('client_id')).toBe(OPENAI_CODEX_CLIENT_ID)
    expect(url.searchParams.get('redirect_uri')).toBe(OPENAI_CODEX_REDIRECT_URI)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('scope')).toBe('openid profile email offline_access')
    expect(url.searchParams.get('id_token_add_organizations')).toBe('true')
    expect(url.searchParams.get('codex_cli_simplified_flow')).toBe('true')
    expect(url.searchParams.get('originator')).toBe(OPENAI_CODEX_ORIGINATOR)
  })

  it('decodes account ID, plan tier (Free/Plus/Pro), email, and expiry from JWT claims', () => {
    const exp = Math.floor(Date.now() / 1000) + 3600
    const accessToken = fakeJwt({
      exp,
      'https://api.openai.com/auth': {
        chatgpt_account_id: 'acct-uuid-123',
        chatgpt_plan_type: 'free',
      },
    })
    const idToken = fakeJwt({
      email: 'student@example.com',
      'https://api.openai.com/auth': { chatgpt_plan_type: 'free' },
    })
    expect(extractCodexClaims({ accessToken, idToken })).toEqual({
      accountId: 'acct-uuid-123',
      planType: 'free',
      email: 'student@example.com',
      expiresAt: exp * 1000,
    })
  })

  it('parses visible Codex models in priority order and skips hidden/non-chat entries', () => {
    expect(parseCodexModels(CODEX_MODELS_RESPONSE)).toEqual([
      { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', description: undefined },
      { id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', description: 'Flagship coding model' },
    ])
  })

  it('builds Responses API instructions + input messages with image attachments on last user turn', () => {
    const built = buildCodexResponsesRequest(
      [
        { role: 'system', content: 'Be helpful.' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'describe this' },
      ],
      [{ name: 'shot.png', type: 'image/png', data: 'data:image/png;base64,AAAA', isImage: true }],
    )
    expect(built.instructions).toBe('Be helpful.')
    expect(built.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hello' }] },
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
          { type: 'input_text', text: 'describe this' },
        ],
      },
    ])
  })

  it('parses Codex Responses SSE deltas, usage, and stream errors', () => {
    const sse = [
      'event: response.created',
      'data: {"type":"response.created","response":{"id":"resp_1"}}',
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"Hello "}',
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"Codex"}',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"model":"gpt-5.3-codex","status":"completed","usage":{"input_tokens":14,"output_tokens":5,"total_tokens":19}}}',
    ].join('\n')
    expect(parseCodexResponsesStream(sse)).toEqual({
      text: 'Hello Codex',
      promptTokens: 14,
      completionTokens: 5,
      totalTokens: 19,
      model: 'gpt-5.3-codex',
    })

    const failed = 'data: {"type":"response.failed","response":{"error":{"message":"Quota exceeded"}}}\n'
    expect(() => parseCodexResponsesStream(failed)).toThrow(/Quota exceeded/)
  })
})

function fakeOpenAI(options: {
  responses?: (body: Record<string, unknown>, headers: Headers) => Response
  modelsStatus?: number
  refreshStatus?: number
  rotatedRefreshToken?: string
  planType?: string
} = {}) {
  const calls: Array<{ url: string; body: string; headers: Headers }> = []
  const plan = options.planType ?? 'plus'
  const freshAccess = fakeJwt({
    exp: Math.floor(Date.now() / 1000) + 7200,
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct-999', chatgpt_plan_type: plan },
  })
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const body = typeof init?.body === 'string' ? init.body : init?.body ? String(init.body) : ''
    const headers = new Headers(init?.headers)
    calls.push({ url, body, headers })
    if (url === 'https://auth.openai.com/oauth/token') {
      if (options.refreshStatus) {
        return jsonResponse({ error: 'refresh_token_reused', error_description: 'Token already used.' }, options.refreshStatus)
      }
      return jsonResponse({
        access_token: freshAccess,
        refresh_token: options.rotatedRefreshToken ?? 'rt-rotated-2',
        expires_in: 7200,
      })
    }
    if (url.startsWith('https://chatgpt.com/backend-api/codex/models')) {
      if (options.modelsStatus) return jsonResponse({ error: { message: 'denied' } }, options.modelsStatus)
      return jsonResponse(CODEX_MODELS_RESPONSE)
    }
    if (url === 'https://chatgpt.com/backend-api/codex/responses') {
      if (options.responses) return options.responses(JSON.parse(body) as Record<string, unknown>, headers)
      return new Response(
        'data: {"type":"response.output_text.delta","delta":"pong"}\n' +
          'data: {"type":"response.completed","response":{"model":"gpt-5.3-codex","usage":{"input_tokens":6,"output_tokens":2,"total_tokens":8}}}\n',
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    return jsonResponse({ error: { message: `unexpected ${url}` } }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock, freshAccess }
}

describe('OpenAICodexGateway & OAuth routes', () => {
  beforeEach(() => clearCodexCaches())
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    clearCodexCaches()
    llmProviderManager.clearActiveProvider()
  })

  const makeCred = (overrides: Partial<{ refresh_token: string; access_token: string; expires_at: number; account_id: string; plan_type: string; email: string }> = {}) =>
    serializeCodexCredential({
      refresh_token: 'rt-initial-1',
      access_token: fakeJwt({
        exp: Math.floor(Date.now() / 1000) + 7200,
        'https://api.openai.com/auth': { chatgpt_account_id: 'acct-999', chatgpt_plan_type: 'free' },
      }),
      expires_at: Date.now() + 7200_000,
      account_id: 'acct-999',
      plan_type: 'free',
      email: 'freeuser@example.com',
      ...overrides,
    })

  const gateway = (cred = makeCred(), model?: string) =>
    new OpenAICodexGateway(defaultProviderConfig({ id: 'openai-codex', name: 'OpenAI Codex', provider_type: 'openai_codex', api_key: cred, selected_model: model ?? null }))

  it('fetches plan-specific models with account header without unnecessary token refresh', async () => {
    const { calls } = fakeOpenAI()
    const models = await gateway().listModels()
    expect(models.map((m) => m.id)).toEqual(['gpt-5.4-mini', 'gpt-5.3-codex'])
    expect(calls.filter((c) => c.url.includes('auth.openai.com'))).toHaveLength(0)
    const listCall = calls.find((c) => c.url.includes('/codex/models'))!
    expect(listCall.headers.get('chatgpt-account-id')).toBe('acct-999')
    expect(listCall.headers.get('originator')).toBe(OPENAI_CODEX_ORIGINATOR)
  })

  it('refreshes expired tokens, tracks refresh-token rotation, and exposes updated credential for persistence', async () => {
    const { calls } = fakeOpenAI({ rotatedRefreshToken: 'rt-rotated-99' })
    const expiredCred = makeCred({ expires_at: Date.now() - 1000 })
    await gateway(expiredCred).listModels()
    await gateway(expiredCred).listModels()
    // Refreshed only once; second call uses the rotated in-memory session via alias.
    expect(calls.filter((c) => c.url.includes('auth.openai.com'))).toHaveLength(1)
    const rotated = getRotatedCodexCredential(expiredCred)
    expect(rotated.rotated).toBe(true)
    expect(JSON.parse(rotated.credential!).refresh_token).toBe('rt-rotated-99')
  })

  it('sends valid Codex Responses API payload (store:false, stream:true, no temperature/max_output_tokens)', async () => {
    let seenBody: Record<string, unknown> = {}
    let seenHeaders = new Headers()
    fakeOpenAI({
      responses: (body, headers) => {
        seenBody = body
        seenHeaders = headers
        return new Response(
          'data: {"type":"response.output_text.delta","delta":"Codex reply"}\n' +
            'data: {"type":"response.completed","response":{"model":"gpt-5.3-codex","usage":{"input_tokens":10,"output_tokens":4,"total_tokens":14}}}\n',
          { status: 200 },
        )
      },
    })
    const result = await gateway(makeCred(), 'gpt-5.3-codex').chatCompletion(
      [{ role: 'system', content: 'Act concise.' }, { role: 'user', content: 'ping' }],
      { temperature: 0.2, maxTokens: 500 },
    )
    expect(result).toMatchObject({
      response: 'Codex reply',
      model: 'gpt-5.3-codex',
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    })
    expect(seenBody).toMatchObject({
      model: 'gpt-5.3-codex',
      instructions: 'Act concise.',
      store: false,
      stream: true,
    })
    expect(seenBody).not.toHaveProperty('temperature')
    expect(seenBody).not.toHaveProperty('max_output_tokens')
    expect(seenHeaders.get('openai-beta')).toBe('responses=experimental')
    expect(seenHeaders.get('chatgpt-account-id')).toBe('acct-999')
  })

  it('refreshes once on a 401 and retries the Codex request', async () => {
    let attempts = 0
    const { calls } = fakeOpenAI({
      responses: () => {
        attempts++
        return attempts === 1
          ? jsonResponse({ error: { message: 'token expired' } }, 401)
          : new Response('data: {"type":"response.output_text.delta","delta":"recovered"}\n', { status: 200 })
      },
    })
    const result = await gateway(makeCred(), 'gpt-5.3-codex').chatCompletion([{ role: 'user', content: 'hi' }])
    expect(result.response).toBe('recovered')
    expect(calls.filter((c) => c.url.includes('auth.openai.com'))).toHaveLength(1)
  })

  it('maps ChatGPT plan usage limit (429) to rate_limit and revoked refresh token to auth', async () => {
    fakeOpenAI({
      responses: () => jsonResponse({ error: { code: 'usage_limit_reached', message: 'Free tier limit reached' } }, 429),
    })
    const rateErr = await gateway(makeCred(), 'gpt-5.3-codex').chatCompletion([{ role: 'user', content: 'hi' }]).catch((e: unknown) => e)
    expect(String(rateErr)).toContain('ChatGPT Free')
    expect(PlannerProviderError.from(rateErr).kind).toBe('rate_limit')

    clearCodexCaches()
    fakeOpenAI({ refreshStatus: 400 })
    const expiredCred = makeCred({ expires_at: Date.now() - 1000 })
    const authErr = await gateway(expiredCred).listModels().catch((e: unknown) => e)
    expect(String(authErr)).toMatch(/Authentication failed \(401\)/)
    expect(PlannerProviderError.from(authErr).kind).toBe('auth')
  })

  it('wires authorize, exchange, sync, missing-sign-in, and active masked_key routes', async () => {
    const app = await buildApp()

    const noCred = await app.inject({
      method: 'POST',
      url: '/api/v1/providers/models',
      payload: { id: 'openai-codex', name: 'OpenAI Codex', provider_type: 'openai_codex' },
    })
    expect(noCred.statusCode).toBe(400)
    expect(noCred.json().detail).toContain('Sign in with OpenAI')

    const auth = await app.inject({
      method: 'POST',
      url: '/api/v1/providers/oauth/openai-codex/authorize',
      payload: { code_challenge: 'x'.repeat(43), state: 'y'.repeat(32) },
    })
    expect(auth.statusCode).toBe(200)
    expect(auth.json().redirect_uri).toBe(OPENAI_CODEX_REDIRECT_URI)
    expect(new URL(auth.json().url).origin).toBe('https://auth.openai.com')

    const exp = Math.floor(Date.now() / 1000) + 3600
    const accessToken = fakeJwt({
      exp,
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct-pro-1', chatgpt_plan_type: 'pro' },
    })
    const idToken = fakeJwt({ email: 'pro@example.com' })
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === 'https://auth.openai.com/oauth/token') {
        return jsonResponse({ access_token: accessToken, refresh_token: 'rt-pro-1', id_token: idToken, expires_in: 3600 })
      }
      return jsonResponse({}, 404)
    }))

    const exchange = await app.inject({
      method: 'POST',
      url: '/api/v1/providers/oauth/openai-codex/exchange',
      payload: { code: 'oa-code', code_verifier: 'v'.repeat(43) },
    })
    expect(exchange.statusCode).toBe(200)
    const exBody = exchange.json()
    expect(exBody.email).toBe('pro@example.com')
    expect(exBody.plan_type).toBe('pro')
    expect(exBody.account_id).toBe('acct-pro-1')
    expect(JSON.parse(exBody.credential).refresh_token).toBe('rt-pro-1')

    // Active provider readback must never expose any fragment of the OAuth bundle.
    await app.inject({
      method: 'POST',
      url: '/api/v1/providers/active',
      payload: { id: 'openai-codex', name: 'OpenAI Codex', provider_type: 'openai_codex', api_key: exBody.credential, selected_model: 'gpt-5.3-codex' },
    })
    const active = await app.inject({ method: 'GET', url: '/api/v1/providers/active' })
    expect(active.json().masked_key).toBe('')
    expect(active.body).not.toContain('rt-pro-1')

    // Sync route returns rotated: false when not rotated.
    const sync = await app.inject({
      method: 'POST',
      url: '/api/v1/providers/oauth/openai-codex/sync',
      payload: { credential: exBody.credential },
    })
    expect(sync.statusCode).toBe(200)
    expect(sync.json()).toEqual({ rotated: false })

    await app.close()
  })

  it('parses Free monthly and Plus/Pro 5-hour + weekly usage windows and fetches via route', async () => {
    clearCodexUsageCache()
    expect(formatCodexWindowLabel(2_592_000)).toBe('Monthly limit')
    expect(formatCodexWindowLabel(18_000)).toBe('5-hour limit')
    expect(formatCodexWindowLabel(604_800)).toBe('Weekly limit')

    const freeUsage = parseCodexUsageResponse({
      plan_type: 'free',
      email: 'free@example.com',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 25, limit_window_seconds: 2_592_000, reset_at: 1_800_000_000 },
        secondary_window: null,
      },
    })
    expect(freeUsage.plan_type).toBe('free')
    expect(freeUsage.windows).toEqual([
      {
        id: 'primary',
        label: 'Monthly limit',
        used_percent: 25,
        remaining_percent: 75,
        window_seconds: 2_592_000,
        reset_at: 1_800_000_000,
      },
    ])

    const plusUsage = parseCodexUsageResponse({
      plan_type: 'plus',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 40, limit_window_seconds: 18_000, reset_at: 1_800_018_000 },
        secondary_window: { used_percent: 12, limit_window_seconds: 604_800, reset_at: 1_800_604_800 },
      },
      credits: { has_credits: true, unlimited: false, balance: '$10.00' },
    })
    expect(plusUsage.windows.map((w) => [w.label, w.remaining_percent])).toEqual([
      ['5-hour limit', 60],
      ['Weekly limit', 88],
    ])
    expect(plusUsage.credits).toEqual({ has_credits: true, unlimited: false, balance: '$10.00' })

    // Live fetch via /providers/oauth/openai-codex/usage
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === OPENAI_CODEX_USAGE_URL) {
        expect(new Headers(init?.headers).get('chatgpt-account-id')).toBe('acct-999')
        return jsonResponse({
          plan_type: 'pro',
          email: 'pro@example.com',
          rate_limit: {
            allowed: true,
            limit_reached: false,
            primary_window: { used_percent: 10, limit_window_seconds: 18_000, reset_at: 1_800_018_000 },
            secondary_window: { used_percent: 5, limit_window_seconds: 604_800, reset_at: 1_800_604_800 },
          },
        })
      }
      return jsonResponse({}, 404)
    }))

    const direct = await fetchOpenAICodexUsage(makeCred())
    expect(direct.plan_type).toBe('pro')
    expect(direct.windows[0]!.remaining_percent).toBe(90)

    const app = await buildApp()
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/providers/oauth/openai-codex/usage',
      payload: { credential: makeCred() },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().plan_type).toBe('pro')
    expect(res.json().windows).toHaveLength(2)

    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/providers/oauth/openai-codex/usage',
      payload: {},
    })
    expect(missing.statusCode).toBe(400)
    await app.close()
  })

  it('falls back to x-codex-* headers observed on /codex/responses when /wham/usage is unreachable', async () => {
    clearCodexUsageCache()
    fakeOpenAI({
      responses: () =>
        new Response('data: {"type":"response.output_text.delta","delta":"ok"}\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream',
            'x-codex-primary-used-percent': '30',
            'x-codex-primary-window-minutes': '300',
            'x-codex-primary-reset-at': '1800018000',
            'x-codex-secondary-used-percent': '15',
            'x-codex-secondary-window-minutes': '10080',
            'x-codex-secondary-reset-at': '1800604800',
          },
        }),
    })
    const cred = makeCred()
    await gateway(cred, 'gpt-5.3-codex').chatCompletion([{ role: 'user', content: 'hi' }])

    // Now make /wham/usage return 503 — should fall back cleanly to header snapshot.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })))
    const fallback = await fetchOpenAICodexUsage(cred)
    expect(fallback.windows.map((w) => [w.label, w.remaining_percent])).toEqual([
      ['5-hour limit', 70],
      ['Weekly limit', 85],
    ])
  })
})
