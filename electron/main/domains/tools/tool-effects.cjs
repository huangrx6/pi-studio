// Unknown extension and MCP calls can write or contact an external service.
// Pure Studio coordination is allowed to proceed while an agent waits for review.
const observations = new Set(['read', 'ls', 'find', 'grep', 'tool_search', 'todo', 'long_task',
  'subagent', 'bg_wait', 'contact_supervisor', 'subagent_supervisor', 'subagent_stop',
  'desktop_status', 'desktop_apps', 'desktop_windows', 'browser_tabs', 'browser_snapshot', 'browser_discover_fields', 'browser_extract']);

function mayHaveExternalEffect(name) { return !observations.has(name); }

function interruptedResult(diagnostics) {
  return diagnostics?.some(item => item.code === 'interrupted' || item.code === 'restart_limit');
}

function uncertainTool(entry) {
  if (entry?.kind !== 'pi.tool-result' || !interruptedResult(entry.data?.diagnostics)) return;
  return entry.model?.find(item => item.role === 'toolResult' && mayHaveExternalEffect(item.toolName))?.toolName;
}

function recordedUncertainTool(goal, first) {
  const effect = goal?.uncertainEffect;
  if (effect && effect.first === first && effect.goalId === goal.goalId) return effect.tool;
}

async function findUncertainTool(api, first, context, goal) {
  const recorded = recordedUncertainTool(goal, first);
  if (recorded) return recorded;
  let cursor;
  do {
    const query = { order: 'descending', minEntryId: first };
    const page = api.entries ? await api.entries(query, 128, cursor, context)
      : await api.commit(tx => tx.scanEntries({ ...query, conversationId: api.conversationId }, 128, cursor), context);
    for (const entry of page.items) {
      const name = uncertainTool(entry);
      if (name) return name;
    }
    cursor = page.next;
  } while (cursor);
}

module.exports = { mayHaveExternalEffect, interruptedResult, recordedUncertainTool, uncertainTool, findUncertainTool };
