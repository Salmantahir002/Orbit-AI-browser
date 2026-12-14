// Stand-in for the Claude Code CLI in tests. It speaks the same stream-json
// protocol subset Orbit uses and reports back what it received.
import fs from 'node:fs'

const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({
    loggedIn: !process.env.FAKE_CLAUDE_LOGGED_OUT,
    authMethod: 'claude.ai',
    email: 'user@example.com',
    subscriptionType: 'max',
  }, null, 2))
  process.exit(0)
}

const input = fs.readFileSync(0, 'utf8')
for (const line of input.split('\n').filter((entry) => entry.trim())) {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    console.log(JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: message.request_id,
        response: {
          models: [
            { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Use the default model' },
            { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet' },
            { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Duplicate' },
            { value: 'claude-fable-5-2[1m]', resolvedModel: 'claude-fable-5-2[1m]', displayName: 'Fable' },
          ],
        },
      },
    }))
    continue
  }
  if (message.type === 'user') {
    const model = flag('--model')
    console.log('not json: a diagnostic line the gateway must ignore')
    console.log(JSON.stringify({ type: 'system', subtype: 'init', model: `resolved-${model}` }))
    if (process.env.FAKE_CLAUDE_FAIL === 'auth') {
      console.log(JSON.stringify({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Failed to authenticate' }] } }))
      console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' }))
      process.exit(1)
    }
    if (process.env.FAKE_CLAUDE_FAIL === 'rate') {
      console.log(JSON.stringify({ type: 'result', is_error: true, api_error_status: 429, result: 'Claude usage limit reached' }))
      process.exit(1)
    }
    const content = message.message.content
    const report = {
      system: fs.readFileSync(flag('--system-prompt-file'), 'utf8'),
      systemFile: flag('--system-prompt-file'),
      text: content.find((block) => block.type === 'text').text,
      images: content.filter((block) => block.type === 'image').map((block) => block.source.media_type),
      tools: flag('--tools'),
      settingSources: flag('--setting-sources'),
      safeMode: args.includes('--safe-mode'),
      noPersistence: args.includes('--no-session-persistence'),
      inheritedSimple: process.env.CLAUDE_CODE_SIMPLE ?? null,
      inheritedApiKey: process.env.ANTHROPIC_API_KEY ?? null,
      configDir: process.env.CLAUDE_CONFIG_DIR ?? null,
    }
    // Optional: record what arrived, and answer with a scripted reply instead of the report.
    if (process.env.FAKE_CLAUDE_RECORD) fs.writeFileSync(process.env.FAKE_CLAUDE_RECORD, JSON.stringify(report))
    console.log(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: process.env.FAKE_CLAUDE_REPLY ?? JSON.stringify(report),
      usage: { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 1, output_tokens: 7 },
    }))
  }
}
