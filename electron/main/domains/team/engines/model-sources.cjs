'use strict';

// The directory is not a list of entitlements. Only suggest public IDs in a
// namespace the adapter accepts. No speculative commands on user-defined CLIs.
const MODEL_SOURCES = new Map([
  ['pi-studio', { builtin: true }],
  ['claude-code', { providers: ['anthropic'], effort: true }],
  ['codex', { list: ['debug', 'models'], providers: ['openai-codex'], metadataProvider: 'openai', effort: true }],
  ['gemini-cli', { providers: ['google'], prefix: 'gemini-' }],
  ['antigravity-cli', { list: ['models'], effort: true }],
  ['opencode', { list: ['models', '--verbose'], providers: ['opencode', 'opencode-go'], qualified: true, effort: true }],
  ['qwen-code', { providers: ['alibaba-cn', 'alibaba'], prefix: 'qwen' }],
  ['kimi-cli', { providers: ['kimi-code-plan-cn', 'kimi-code-plan-global'], namespace: 'kimi-code' }],
  ['codebuddy-cli', { providers: ['tencent-coding-plan'] }],
  ['cursor-agent', { list: ['--list-models'] }],
  ['kiro-cli', { list: ['chat', '--list-models', '--format', 'json'], effort: true }],
  ['copilot-cli', { providers: ['github-copilot'], effort: true }],
  ['factory-droid', { providers: ['anthropic', 'openai', 'google'], effort: true }],
  // Never probe Pi or inspect its profile. Limit suggestions to providers
  // known to the bundled Pi runtime, refreshed with public model metadata.
  ['pi-cli', { bundled: true, qualified: true, effort: true }],
  ['aider', { list: ['--list-models', '/'], providers: ['openai', 'anthropic', 'deepseek'], qualified: true }],
  ['custom-acp', { session: true }],
  ['custom-cli', { configured: true }],
]);

module.exports = { MODEL_SOURCES };
