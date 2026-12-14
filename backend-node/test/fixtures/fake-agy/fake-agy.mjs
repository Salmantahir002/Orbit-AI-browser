// Fake official Antigravity CLI (`agy`) for unit testing AntigravityGateway without network calls.
// It mirrors the real CLI (1.5.x): `--agent` resolves `.agents/agents/<name>.md` under the cwd,
// `--input-format stream-json` reads `{"event":"user","message":{"content":...}}` from stdin, and
// `--output-format stream-json` prints `init`, `step_update` and a terminal `result` event.
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

if (args[0] === 'login' && args.includes('--status')) {
  if (process.env.FAKE_AGY_LOGGED_OUT === '1') {
    process.stderr.write('Not logged in. Run `agy login` to authenticate.\n')
    process.exit(1)
  }
  process.stdout.write('Signed in as dev@example.com (Google OAuth).\nPlan: Pro\n')
  process.exit(0)
}

if (args[0] === 'models') {
  if (process.env.FAKE_AGY_MODELS_JSON === '1') {
    process.stdout.write(
      JSON.stringify({
        models: [
          { slug: 'gemini-4-neon-high', display_name: 'Gemini 4 Neon (High)', description: 'Balanced' },
          { slug: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' },
        ],
      }) + '\n',
    )
    process.exit(0)
  }
  // The real CLI prints one `<id>\t<name>` line per model.
  process.stdout.write(
    ['gemini-4-neon-high\tGemini 4 Neon (High)', 'claude-sonnet-4-6\tClaude Sonnet 4.6', 'gemini-3-image\tImage generation model'].join('\n') + '\n',
  )
  process.exit(0)
}

if (args[0] === 'conversations' && args[1] === 'clean') {
  if (process.env.FAKE_AGY_CLEAN_LOG) fs.appendFileSync(process.env.FAKE_AGY_CLEAN_LOG, `${args[args.length - 1]}\n`)
  process.stdout.write('Deleted 1 conversation(s), reclaimed 416.0 KB.\n')
  process.exit(0)
}

const print = args.find((arg) => arg === '-p=' || arg.startsWith('-p='))
if (print === undefined) {
  process.stderr.write(`Unexpected args: ${args.join(' ')}\n`)
  process.exit(2)
}

const conversationId = 'c0ffee00-1111-2222-3333-444455556666'
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n')
const fail = (message) => {
  process.stderr.write(`error: ${message}\n`)
  emit({ event: 'result', result: { conversation_id: conversationId, status: 'ERROR', response: '', error: message, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }, finished_reason: 'error' } })
  process.exit(1)
}

if (flag('--input-format') !== 'stream-json' || flag('--output-format') !== 'stream-json') {
  fail('this fake only speaks --input-format stream-json --output-format stream-json')
}

// Resolve the custom agent the way `agy` does: from the workspace's .agents/agents folder.
const agentName = flag('--agent')
const agentFile = agentName ? path.join(process.cwd(), '.agents', 'agents', `${agentName}.md`) : ''
if (!agentName || !fs.existsSync(agentFile)) fail(`unknown agent "${agentName ?? ''}"`)
const agentSource = fs.readFileSync(agentFile, 'utf8')
const frontmatter = agentSource.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? ''
const system = agentSource.slice(agentSource.indexOf('\n# Orbit\n\n') + '\n# Orbit\n\n'.length).replace(/\n$/, '')
const settingsPath = flag('--settings')
const settings = settingsPath && fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : null

const model = flag('--model') ?? 'gemini-4-neon-high'
if (model === 'retired-model') {
  fail(`invalid model selection (--model "${model}" --effort ""): model ${model} is not recognized as a known model or custom model in settings`)
}

let stdin = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  stdin += chunk
})
process.stdin.on('end', () => {
  const line = stdin.split('\n').find((entry) => entry.trim())
  const input = line ? JSON.parse(line) : null
  if (input?.event !== 'user') fail('stream input message is missing the "event" field')
  const content = input.message?.content
  if (typeof content !== 'string' || !content) fail('stream input "user" message has no content')

  if (process.env.FAKE_AGY_FAIL === 'auth') fail('Not logged in. Run `agy login`.')
  if (process.env.FAKE_AGY_FAIL === 'rate') fail('RESOURCE_EXHAUSTED (429): weekly limit reached for this plan.')

  const report = {
    system,
    prompt: content,
    model,
    agent: agentName,
    excludeDefaults: /^excludeDefaultComponents: true$/m.test(frontmatter),
    tools: frontmatter.match(/^tools: (.*)$/m)?.[1] ?? null,
    rules: frontmatter.match(/^rules: (.*)$/m)?.[1] ?? null,
    settings,
    disableSlashCommands: args.includes('--disable-slash-commands'),
    promptOnCommandLine: print !== '-p=',
    inheritedGeminiKey: process.env.GEMINI_API_KEY ?? null,
  }
  if (process.env.FAKE_AGY_RECORD) fs.writeFileSync(process.env.FAKE_AGY_RECORD, JSON.stringify(report))
  const response = (process.env.FAKE_AGY_REPLY ?? JSON.stringify(report)) + '\n'

  emit({ event: 'init', conversation_id: conversationId, init: { model, cwd: process.cwd(), agent: agentName, tools: ['run_command'], permission_mode: 'request-review' } })
  emit({ event: 'step_update', step_update: { conversation_id: conversationId, step_index: 0, state: 'DONE', step_type: 'user_input' } })
  const half = Math.floor(response.length / 2)
  for (const delta of [response.slice(0, half), response.slice(half)]) {
    emit({ event: 'step_update', step_update: { conversation_id: conversationId, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: delta } })
  }
  const usage = { input_tokens: 18, output_tokens: 9, thinking_tokens: 3, cache_read_tokens: 0, total_tokens: 27 }
  if (process.env.FAKE_AGY_NO_RESULT_TEXT === '1') {
    emit({ event: 'result', result: { conversation_id: conversationId, status: 'SUCCESS', response: '', usage } })
  } else {
    emit({ event: 'result', result: { conversation_id: conversationId, status: 'SUCCESS', response, num_turns: 1, usage } })
  }
  process.exit(0)
})
