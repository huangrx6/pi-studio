'use strict';

const { readFile, realpath, stat } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { normalizeThinkingLevels, THINKING_LEVELS } = require('../../models/index.cjs');
const { MODEL_SOURCES } = require('./model-sources.cjs');
const run = promisify(execFile);
const advertised = new Map();
const nativeVersions = new Map();
const probes = new Map();

function modelIds(values) {
  return [...new Set(values.filter(id => typeof id === 'string' && /^[\w][\w.:/@+-]{0,199}$/.test(id)))];
}

// A session advertises effort for its active model only. Keep the association
// across model changes, but never share it with another workspace or host.
function rememberModels(engine, workspace, models, activeId, efforts) {
  const ids = modelIds(models);
  if (!ids.length || !workspace) return;
  const key = JSON.stringify([engine, workspace]);
  const previous = advertised.get(key);
  const saved = previous && previous.until > Date.now() ? previous.options : undefined;
  const options = new Map(ids.map(id => [id, saved?.get(id) || { id }]));
  if (options.has(activeId) && Array.isArray(efforts)) {
    options.set(activeId, { id: activeId, thinkingLevels: normalizeThinkingLevels(efforts) });
  }
  if (!saved && advertised.size >= 128) advertised.delete(advertised.keys().next().value);
  advertised.set(key, { options, until: Date.now() + 10 * 60_000, version: nativeVersions.get(engine) });
}

function codexModelOptions(text) {
  const { models } = JSON.parse(text);
  return (Array.isArray(models) ? models : [])
    .filter(m => m && m.visibility !== 'hide' && m.visibility !== 'hidden' && modelIds([m.slug]).length)
    .map(m => {
      // The CLI adapter omits "off", so it cannot set that effort explicitly.
      const thinkingLevels = normalizeThinkingLevels(m.supported_reasoning_levels).filter(level => level !== 'off');
      const defaultThinkingLevel = normalizeThinkingLevels(m.default_reasoning_level)[0];
      return { id: m.slug, ...displayFields(m.display_name, m.context_window),
        ...(Array.isArray(m.input_modalities) && { supportsImages: m.input_modalities.includes('image') }),
        ...(Array.isArray(m.supported_reasoning_levels) && { thinkingLevels }),
        ...(thinkingLevels.includes(defaultThinkingLevel) && { defaultThinkingLevel }) };
    });
}

function displayFields(name, contextWindow, maxTokens) {
  return {
    ...(typeof name === 'string' && name.trim() && !/[\x00-\x1f]/.test(name) && { name: name.trim().slice(0, 120) }),
    ...(Number.isSafeInteger(contextWindow) && contextWindow > 0 && { contextWindow }),
    ...(Number.isSafeInteger(maxTokens) && maxTokens > 0 && { maxTokens }),
  };
}

function cliModelOptions(engine, text) {
  if (engine === 'codex') return codexModelOptions(text);
  const lines = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/);
  if (engine === 'kiro-cli') {
    const result = JSON.parse(lines.join('\n'));
    const entries = Array.isArray(result) ? result : result.models || result.availableModels;
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(item => {
      const id = typeof item === 'string' ? item : item?.modelId || item?.id || item?.model_id;
      if (!modelIds([id]).length) return [];
      const levels = item.supportedEfforts ?? item.supported_efforts ?? item.efforts ?? item.reasoningEfforts;
      return [{ id, ...displayFields(item.name, item.contextWindow ?? item.context_window, item.maxTokens),
        ...(Array.isArray(levels) && { thinkingLevels: normalizeThinkingLevels(levels) }) }];
    });
  }
  if (engine === 'cursor-agent' || engine === 'aider') {
    return lines.flatMap(raw => {
      const line = raw.trim();
      const match = engine === 'aider' ? line.match(/^-\s+([^\s]+)(?:\s+\([^)]*\))?$/)
        : line.match(/^(?:[●*•-]\s+)?([\w./:-]+)(?:\s+[-–—]\s+(.+)|\t+(.+)|)$/);
      if (!match || !modelIds([match[1]]).length) return [];
      if (engine === 'cursor-agent' && !match[2] && !match[3] && !match[1].includes('-') && match[1] !== 'auto') return [];
      return [{ id: match[1], ...displayFields(match[2] || match[3]) }];
    });
  }
  if (engine === 'antigravity-cli') {
    const options = [];
    const families = new Map();
    for (const line of lines) {
      const [id] = line.trim().split(/\s+/, 1);
      if (!id.includes('-') || !modelIds([id]).length) continue;
      const option = { id, ...displayFields(line.trim().split('\t')[1]) };
      options.push(option);
      const match = id.match(/^(.+)-(low|medium|high|xhigh|max)$/);
      if (!match) continue;
      const family = families.get(match[1]) || [];
      family.push({ option, level: match[2] });
      families.set(match[1], family);
    }
    for (const family of families.values()) {
      const thinkingModelIds = Object.fromEntries(family.map(({ level, option }) => [level, option.id]));
      for (const { option, level } of family) {
        option.defaultThinkingLevel = level;
        option.thinkingLevels = normalizeThinkingLevels(Object.keys(thinkingModelIds));
        option.thinkingModelIds = thinkingModelIds;
      }
    }
    return options;
  }
  if (engine !== 'opencode') return [];

  // "models --verbose" prints an ID line followed by one JSON object. Split
  // on ID lines so a bad object cannot swallow subsequent models. Ignore all
  // other fields, especially headers, model options and provider credentials.
  const options = [];
  let start = -1;
  function flush(end) {
    if (start < 0) return;
    const id = lines[start].trim();
    const entry = { id };
    const json = lines.slice(start + 1, end).join('\n').trim();
    if (json.startsWith('{')) {
      try {
        const m = JSON.parse(json.slice(0, json.lastIndexOf('}') + 1));
        Object.assign(entry, displayFields(m.name, m.limit?.context, m.limit?.output));
        const cap = m.capabilities;
        const reasoning = cap?.reasoning?.supported ?? cap?.reasoning;
        if (typeof reasoning === 'boolean') entry.reasoning = reasoning;
        if (typeof cap?.input?.image === 'boolean') entry.supportsImages = cap.input.image;
        if (reasoning === false) entry.thinkingLevels = [];
        else if (m.variants && typeof m.variants === 'object') {
          const variants = Array.isArray(m.variants) ? m.variants.filter(v => v?.disabled !== true).map(v => v?.id ?? v)
            : Object.keys(m.variants).filter(key => m.variants[key]?.disabled !== true);
          // Only offer names that the run adapter can send back verbatim.
          entry.thinkingLevels = normalizeThinkingLevels(variants.filter(v => v === 'none' || (v !== 'off' && THINKING_LEVELS.includes(v))));
        } else if (Array.isArray(cap?.reasoning?.effort)) {
          entry.thinkingLevels = normalizeThinkingLevels(cap.reasoning.effort);
        }
      } catch { /* The ID is still usable with the public catalog. */ }
    }
    options.push(entry);
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.includes('/') || !modelIds([line]).length) continue;
    flush(i);
    start = i;
  }
  flush(lines.length);
  return options;
}

function cliModelIds(engine, text) {
  return modelIds(cliModelOptions(engine, text).map(item => item.id));
}

// Only return allowlisted model fields. CLI settings can also contain credentials,
// so never project the full settings object, environment or parse errors.
function configuredModelIds(engine, text) {
  if (engine === 'codex') {
    const top = text.split(/^\s*\[/m, 1)[0];
    return modelIds([top.match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1]]);
  }
  if (engine === 'kimi-cli') {
    const aliases = [...text.matchAll(/^\s*\[models\.(?:"([^"]+)"|'([^']+)'|([\w-]+))\]\s*(?:#.*)?$/gm)];
    return modelIds([text.match(/^default_model\s*=\s*["']([^"']+)["']/m)?.[1],
      ...aliases.map(match => match[1] || match[2] || match[3])]);
  }
  const config = JSON.parse(text);
  if (engine === 'codebuddy-cli') return modelIds(config.availableModels?.length
    ? config.availableModels : (config.models || []).map(item => item?.id));
  if (engine === 'factory-droid') return modelIds([config.model, ...(config.customModels || []).map(item => item?.id)]);
  if (engine === 'copilot-cli') return modelIds([config.model]);
  if (engine === 'claude-code') {
    return modelIds([config.model, ...['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'].map(key => config.env?.[key])]);
  }
  if (engine === 'gemini-cli') return modelIds([config.model?.name]);
  if (engine === 'qwen-code') {
    const providers = Object.values(config.modelProviders || {}).filter(Array.isArray).flat();
    return modelIds([config.model?.name, ...providers.map(m => m?.id)]);
  }
  if (engine === 'opencode') return modelIds([config.model, config.small_model]);
  return [];
}

async function readCatalog(file) {
  // A custom CLI config directory must not point into the legacy Pi profile.
  const legacy = path.resolve(os.homedir(), '.pi') + path.sep;
  if (path.resolve(file).startsWith(legacy)) return '';
  const resolved = await realpath(file);
  if (resolved.startsWith(legacy)) return '';
  return readFile(resolved, 'utf8');
}

async function localModels(engine) {
  const home = os.homedir();
  const paths = new Map([
    ['codex', path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml')],
    ['claude-code', path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json')],
    ['gemini-cli', path.join(home, '.gemini', 'settings.json')],
    ['qwen-code', path.join(home, '.qwen', 'settings.json')],
    ['codebuddy-cli', path.join(home, '.codebuddy', 'models.json')],
    ['factory-droid', path.join(home, '.factory', 'settings.json')],
    ['copilot-cli', path.join(home, '.copilot', 'config.json')],
    ['kimi-cli', path.join(home, '.kimi-code', 'config.toml')],
    ['opencode', path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'opencode.json')],
  ]);
  if (!paths.has(engine)) return {};
  try {
    const text = await readCatalog(paths.get(engine)).catch(err => {
      if (engine === 'kimi-cli' && err.code === 'ENOENT') return readCatalog(path.join(home, '.kimi', 'config.toml'));
      throw err;
    });
    const ids = configuredModelIds(engine, text);
    if (engine === 'kimi-cli') {
      const preferred = text.match(/^default_model\s*=\s*["']([^"']+)["']/m)?.[1];
      return { ids, defaultModel: ids.includes(preferred) ? preferred : undefined };
    }
    const config = engine === 'codex' ? null : JSON.parse(text);
    const preferred = engine === 'codex' ? ids[0] : config?.model?.name || config?.model || config?.env?.ANTHROPIC_MODEL;
    const options = [];
    const entries = engine === 'codebuddy-cli' ? config.models : engine === 'factory-droid' ? config.customModels
      : engine === 'qwen-code' ? Object.values(config.modelProviders || {}).flat() : [];
    for (const item of Array.isArray(entries) ? entries : []) {
      if (!ids.includes(item?.id)) continue;
      options.push({ id: item.id, ...displayFields(item.name || item.displayName, item.maxInputTokens, item.maxOutputTokens),
        ...(typeof item.supportsImages === 'boolean' && { supportsImages: item.supportsImages }) });
    }
    return { ids, options, restricted: engine === 'codebuddy-cli' && !!config.availableModels?.length, defaultModel: ids.includes(preferred) ? preferred : undefined };
  } catch {
    return {};
  }
}

// Reuse the probe when switching between an agent and its underlying CLI.
// Never cache a failed probe or project-specific ACP results here.
async function probeModels(engine, binaryPath, env = process.env, { force = false, version } = {}) {
  const args = MODEL_SOURCES.get(engine)?.list;
  if (!args) return [];
  const file = await stat(binaryPath);
  const key = JSON.stringify([engine, binaryPath, version, file.mtimeMs, file.size, file.ino]);
  if (version !== undefined) nativeVersions.set(engine, key);
  const cached = probes.get(key);
  if (!force && cached && cached.until > Date.now()) return cached.promise;
  const invoke = async args => {
    const { stdout } = await run(binaryPath, args, {
      timeout: engine === 'antigravity-cli' ? 15000 : force ? 10000 : 6000, maxBuffer: 8 * 1024 * 1024,
      windowsHide: true, cwd: os.homedir(), env: { ...env, NO_COLOR: '1' },
    });
    return cliModelOptions(engine, stdout);
  };
  const promise = (async () => {
    if (engine === 'opencode') {
      try {
        // Studio refreshes models.dev separately. Asking OpenCode to do the same
        // can block its otherwise local list on the network.
        const options = await invoke(args);
        if (options.length) return options;
      } catch (err) {
        if (err.killed) throw err;
      }
    }
    return invoke(engine === 'opencode' ? ['models'] : args);
  })();
  if (probes.size >= 8) probes.delete(probes.keys().next().value);
  probes.set(key, { until: Date.now() + 30000, promise });
  try {
    const result = await promise;
    if (!result.length && probes.get(key)?.promise === promise) probes.delete(key);
    return result;
  } catch (err) {
    if (probes.get(key)?.promise === promise) probes.delete(key);
    throw err;
  }
}

async function discoverEngineModels(engine, workspace, discover, force = false) {
  const local = await localModels(engine);
  const sessionKey = JSON.stringify([engine, workspace]);
  const options = new Map();
  let unavailable = false;
  try {
    if (MODEL_SOURCES.get(engine)?.list) {
      const { probe, env } = await discover();
      if (probe?.available && probe.binaryPath) {
        const entries = await probeModels(engine, probe.binaryPath, env, { force, version: probe.version });
        for (const option of entries) options.set(option.id, option);
      }
      unavailable = !options.size;
    }
  } catch {
    unavailable = true;
  }
  if (engine === 'codex' && !options.size) {
    try {
      const cache = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
      for (const option of codexModelOptions(await readCatalog(cache))) options.set(option.id, option);
    } catch { /* No cached catalog on a new installation. */ }
  }
  const session = advertised.get(sessionKey);
  const sessionValid = session && session.until > Date.now() && (!session.version || session.version === nativeVersions.get(engine));
  if (sessionValid) {
    const native = options.size > 0;
    for (const [id, info] of session.options) {
      if (native && !options.has(id)) continue;
      options.set(id, { ...options.get(id), ...info });
    }
  }
  const ids = modelIds([...(local.ids || []), ...options.keys()]);
  return { ids, options, configuredOptions: local.options || [], restricted: local.restricted,
    defaultModel: local.defaultModel, unavailable: unavailable && !sessionValid };
}

async function engineModelIds(engine, workspace, discover, capabilities = new Map()) {
  const { ids, options } = await discoverEngineModels(engine, workspace, discover);
  for (const [id, option] of options) capabilities.set(id, option);
  return ids;
}

module.exports = { engineModelIds, discoverEngineModels, probeModels, codexModelOptions, rememberModels, cliModelIds, cliModelOptions, configuredModelIds, modelIds };
