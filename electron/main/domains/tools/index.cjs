const manifests = require('./manifest.cjs');

const DEFAULT_LOADED_MATCH_LIMIT = 8;
const ALREADY_LOADED_HINT = 'Note: Built-in and installed plugin tools already present in your tool list can be called directly without `tool_search`; if you search for an already-loaded tool, this tool will report that it is already available.';

function firstLine(text) {
  return String(text || '').trim().split(/\r?\n/)[0] || '';
}

function formatToolLine(tool) {
  const summary = firstLine(tool.description);
  return summary ? `- ${tool.name}: ${summary}` : `- ${tool.name}`;
}

function matchLoadedTools(tools, query, limit) {
  const rawQuery = String(query || '').trim().toLowerCase();
  if (!rawQuery || !Array.isArray(tools) || tools.length === 0) return [];
  const max = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_LOADED_MATCH_LIMIT;
  const wordTokens = [...new Set(rawQuery.split(/[\s,;:./\\|()[\]{}'"`]+/).filter(Boolean))];
  const subTokens = [...new Set(
    rawQuery
      .split(/[^a-z0-9\u4e00-\u9fff]+/i)
      .filter((token) => token.length >= 2),
  )];

  const scored = [];
  for (const tool of tools) {
    if (!tool || typeof tool.name !== 'string' || tool.name === 'tool_search') continue;
    const nameLower = tool.name.toLowerCase();
    const descLower = String(tool.description || '').toLowerCase();
    let score = 0;

    if (nameLower === rawQuery || wordTokens.includes(nameLower)) {
      score += 100;
    } else if (rawQuery.length >= 2 && (nameLower.includes(rawQuery) || rawQuery.includes(nameLower))) {
      score += 50;
    }

    let matchedSubTokens = 0;
    for (const token of subTokens) {
      if (nameLower.includes(token)) {
        score += 20;
        matchedSubTokens += 1;
      } else if (descLower.includes(token)) {
        score += 8;
        matchedSubTokens += 1;
      }
    }

    if (score >= 20 || (subTokens.length > 0 && matchedSubTokens === subTokens.length)) {
      scored.push({ tool, score });
    }
  }

  return scored
    .sort((left, right) => right.score - left.score || left.tool.name.localeCompare(right.tool.name))
    .slice(0, max)
    .map((entry) => entry.tool);
}

function wrapToolSearchExtension(toolSearch) {
  if (!toolSearch || !Array.isArray(toolSearch.tools)) return toolSearch;
  const wrappedTools = toolSearch.tools.map((tool) => {
    if (!tool || tool.name !== 'tool_search' || typeof tool.execute !== 'function') return tool;
    const description = typeof tool.description === 'string' && !tool.description.includes('already-loaded tool')
      ? `${tool.description}\n\n${ALREADY_LOADED_HINT}`
      : tool.description;
    return {
      ...tool,
      description,
      async execute(params, api, context) {
        const result = await tool.execute(params, api, context);
        if (result && typeof result === 'object' && 'kind' in result) return result;
        const loaded = Array.isArray(result?.details?.loaded) ? result.details.loaded : [];
        const loadedSet = new Set(loaded);
        let agentTools = [];
        try {
          const agent = await api?.agent?.(context);
          agentTools = Array.isArray(agent?.tools) ? agent.tools : [];
        } catch {
          return result;
        }
        const alreadyAvailable = matchLoadedTools(agentTools, params?.query, params?.limit)
          .filter((candidate) => !loadedSet.has(candidate.name));

        if (loaded.length === 0 && alreadyAvailable.length > 0) {
          return {
            ...result,
            output: [{
              type: 'text',
              text: [
                `No deferred tools matched, because ${alreadyAvailable.length === 1 ? 'this matching tool is' : `${alreadyAvailable.length} matching tools are`} ALREADY loaded and directly callable right now (no tool_search needed):`,
                ...alreadyAvailable.map(formatToolLine),
              ].join('\n'),
            }],
            details: {
              ...(result?.details || {}),
              alreadyAvailable: alreadyAvailable.map((candidate) => candidate.name),
            },
          };
        }

        if (loaded.length > 0 && alreadyAvailable.length > 0) {
          const baseText = result?.output?.find((item) => item?.type === 'text')?.text || '';
          return {
            ...result,
            output: [{
              type: 'text',
              text: [
                baseText,
                '',
                'Already loaded and directly callable right now:',
                ...alreadyAvailable.map(formatToolLine),
              ].join('\n'),
            }],
            details: {
              ...(result?.details || {}),
              alreadyAvailable: alreadyAvailable.map((candidate) => candidate.name),
            },
          };
        }

        if (loaded.length === 0) {
          return {
            ...result,
            output: [{
              type: 'text',
              text: 'No matching deferred or currently loaded tools found.',
            }],
            details: {
              ...(result?.details || {}),
              alreadyAvailable: [],
            },
          };
        }

        return result;
      },
    };
  });
  return { ...toolSearch, tools: wrappedTools };
}

function create({ toolSearch }) {
  if (!toolSearch) throw new Error('Durable tool_search 尚未提供');
  return new Map([['builtin:studio-tool-search', wrapToolSearchExtension(toolSearch)]]);
}

const { defineLazyFacade } = require('../../core/domain-facade.cjs');

const exported = defineLazyFacade({
  create,
  manifests,
  matchLoadedTools,
  wrapToolSearchExtension,
}, [
  [() => require('./tool-selection.cjs'), [
    'agentToolCatalog',
    'temporaryCapabilitiesSnapshot',
    'readAgentToolSelection',
    'runtimeSelection',
    'saveInstalledToolSelection',
    'temporaryRuntimeSelection',
  ]],
  [() => require('./tool-effects.cjs'), [
    'findUncertainTool',
    'interruptedResult',
    'mayHaveExternalEffect',
    'recordedUncertainTool',
    'uncertainTool',
  ]],
  [() => require('./tool-profiles.cjs'), [
    'deleteWorkspaceToolProfile',
    'getToolProfilesSnapshot',
    'matches',
  ]],
  [() => require('./builtin-tool-contributions.cjs'), [
    'builtinToolContributions',
  ]],
]);

Object.defineProperty(exported, 'toolSchema', {
  enumerable: true,
  configurable: true,
  get: () => require('./tool-schema.cjs'),
});

module.exports = exported;
