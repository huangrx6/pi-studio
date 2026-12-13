'use strict';

/**
 * Multi-Agent Workbench v2.0 — Deterministic Thread Orchestrator.
 *
 * Replaces v1.0 text `@` regex relay completely with deterministic state-machine
 * scheduling:
 * 1. Independent concurrency pool (default 3) + global safety cap (default 8).
 * 2. Two-level thread tree: `orchestrator -> worker` and `race_group -> worker`.
 * 3. Deterministic `child_receipt` relay: when any worker reaches `ready` or
 *    `needs_you(failed)`, its compact Result Envelope is recorded on the parent
 *    orchestrator and wakes the parent up to `maxAutoRelays` (default 12), while
 *    automatically unlocking dependent sibling workers via DAG topological check.
 * 4. Zero-pollution Shared Blackboard (`Scoped Push` + `Pull-on-Demand`):
 *    workers NEVER receive sibling logs/thinking — only their declared `inputKeys`
 *    slice + artifact index.
 * 5. Direct Steering, live ACP permission resolution, Fan-Out Race compare &
 *    winner delivery, startup crash recovery, and cascade process-group cleanup.
 */

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  getTeamBot,
  getTeamSettings,
  listTeamBots,
} = require('./team-store.cjs');
const {
  appendThreadEvent,
  areThreadDependenciesSatisfied,
  cleanupThreadArtifacts,
  createThread,
  deleteThreadRows,
  getThread,
  getThreadEvent,
  listBlackboardEntries,
  listChildThreads,
  listThreadEvents,
  listThreads,
  projectBlackboardForThread,
  setThreadDependencies,
  updateThread,
  updateThreadEvent,
  upsertBlackboardEntry,
} = require('./team-thread-store.cjs');
const {
  deliverThreadWorktree,
  discardThreadWorktree,
  finalizeThreadWorktree,
  inspectThreadDiff,
  prepareThreadWorktree,
  runThreadVerification,
  readWorktreeSetupStatus,
} = require('./team-worktree.cjs');
const {
  disposeThreadTerminal,
  shutdownThreadTerminals,
} = require('./team-thread-terminal.cjs');
const {
  formatAnnotationsPrompt,
  markSubmittedAnnotationsResolved,
  saveReviewAnnotation,
} = require('./review-annotations.cjs');
const {
  discoverLocalEngines,
  executeWithEngineAdapter,
  shutdownTeamMcpBridge,
} = require('./engines/index.cjs');

const STREAM_PERSIST_INTERVAL_MS = 180;
const activeExecutions = new Map(); // threadId -> { controller, promise, steer?: fn }
const pendingSteers = new Map(); // threadId -> string[]
const pendingPermissions = new Map(); // eventId -> { threadId, resolve }
const listeners = new Set();

let customExecutor = null;
let customSubagentActiveCounter = null;
let pumping = false;
let pumpAgain = false;

function onTeamStateChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emitTeamChange(payload = {}) {
  for (const listener of listeners) {
    try {
      listener(payload);
    } catch {
      // Never let a UI listener destabilize orchestration.
    }
  }
}

function setThreadExecutorForTest(fn) {
  customExecutor = typeof fn === 'function' ? fn : null;
}

function setSubagentActiveCounterForTest(fn) {
  customSubagentActiveCounter = typeof fn === 'function' ? fn : null;
}

function countExternalSubagentRuns() {
  if (customSubagentActiveCounter) {
    try {
      return Math.max(0, Number(customSubagentActiveCounter()) || 0);
    } catch {
      return 0;
    }
  }
  try {
    const studio = getStudioDatabase();
    const row = studio.db.prepare(
      "SELECT COUNT(*) AS count FROM subagent_runs WHERE status IN ('queued', 'running')",
    ).get();
    return Number(row?.count || 0);
  } catch {
    return 0;
  }
}

function summarizeToolArguments(args) {
  if (!args || typeof args !== 'object') return '';
  for (const key of ['filePath', 'file_path', 'path', 'command', 'cmd', 'pattern', 'query', 'url', 'message']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().replace(/\s+/g, ' ').slice(0, 140);
    }
  }
  return '';
}

function extractTurnStateFromTranscript(transcript) {
  if (!Array.isArray(transcript)) return { text: '', thinking: '', toolCalls: [], steps: [] };
  const textParts = [];
  const thinkingParts = [];
  const toolCalls = [];
  const steps = [];
  const seenToolIdx = new Map();

  for (const item of transcript) {
    if (!item || item.role !== 'assistant') continue;
    if (typeof item.content === 'string') {
      const t = item.content.trim();
      if (t) {
        textParts.push(t);
        steps.push({ kind: 'text', text: t.slice(-8_000) });
      }
      continue;
    }
    if (!Array.isArray(item.content)) continue;
    for (const block of item.content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        const t = block.text.trim();
        textParts.push(t);
        steps.push({ kind: 'text', text: t.slice(-8_000) });
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
        const th = block.thinking.trim();
        thinkingParts.push(th);
        steps.push({ kind: 'thinking', text: th.slice(-8_000) });
      } else if (block.type === 'toolCall' && typeof block.name === 'string') {
        const id = String(block.id || `${block.name}-${toolCalls.length + 1}`);
        const entry = {
          id,
          name: block.name,
          summary: summarizeToolArguments(block.arguments),
          status: block.status === 'running' || block.status === 'failed' ? block.status : 'completed',
        };
        if (seenToolIdx.has(id)) {
          toolCalls[seenToolIdx.get(id)] = entry;
        } else {
          seenToolIdx.set(id, toolCalls.length);
          toolCalls.push(entry);
          steps.push({ kind: 'tool', id, name: entry.name, summary: entry.summary, status: entry.status });
        }
      }
    }
  }

  return {
    text: textParts.join('\n\n').trim(),
    thinking: thinkingParts.join('\n\n').trim().slice(-64_000),
    toolCalls: toolCalls.slice(-120),
    steps: steps.slice(-200),
  };
}

function parseJsonFence(text, fenceName) {
  const re = new RegExp('```' + fenceName + '\\s*\\n([\\s\\S]*?)```', 'i');
  const match = String(text || '').match(re);
  if (!match) return null;
  try {
    return JSON.parse(match[1].trim());
  } catch {
    return null;
  }
}

function resolveBotForThread(thread) {
  const preset = thread.botPresetId ? getTeamBot(thread.botPresetId) : null;
  return {
    id: preset?.id || `thread-agent:${thread.id}`,
    name: preset?.name || thread.title,
    title: preset?.title || '',
    avatarId: preset?.avatarId || '',
    roleKind: preset?.roleKind || (thread.kind === 'orchestrator' ? 'lead' : 'worker'),
    description: preset?.description || '',
    instructions: preset?.instructions || '',
    engineId: thread.engineId || preset?.engineId || 'pi-studio',
    engineModel: thread.model || preset?.engineModel || preset?.model || '',
    model: thread.engineId === 'pi-studio' ? (thread.model || preset?.model || '') : '',
    engineReasoning: thread.reasoning || preset?.engineReasoning || 'default',
    enginePermissionMode: thread.permissionMode || preset?.enginePermissionMode || 'cli_default',
    engineLaunchMode: preset?.engineLaunchMode || 'chat',
    executionHostId: thread.executionHostId || preset?.executionHostId || 'local',
    capabilityMode: preset?.capabilityMode || 'cli_native',
    enableTeamMcp: preset ? preset.enableTeamMcp !== false : true,
    customEngine: preset?.customEngine || {},
    mcpServers: preset?.mcpServers ?? null,
    skills: preset?.skills ?? null,
    harnessId: preset?.harnessId || '',
    toolProfileId: preset?.toolProfileId || '',
    permissionProfileId: preset?.permissionProfileId || '',
    runtimeOverrides: preset?.runtimeOverrides || {},
    defaultIsolation: thread.isolation || preset?.defaultIsolation || 'worktree',
  };
}

function buildThreadExecutionPrompt(thread, bot, { extraNote = '', trigger = 'message' } = {}) {
  const lines = [
    `[Pi Studio 智能体线程 #${thread.seqNo} · ${thread.title}]`,
    `- 线程类型：${thread.kind === 'orchestrator' ? '主控统筹线程 (Orchestrator)' : thread.kind === 'worker' ? '隔离子执行线程 (Worker)' : '独立执行线程 (Standalone)'}`,
    `- 项目目录：${thread.workspace}`,
    ...(thread.branchName ? [`- 当前隔离分支：${thread.branchName}`] : []),
  ];

  if (bot.instructions) {
    lines.push('', '[角色专属指令]', bot.instructions);
  }

  if (thread.description) {
    lines.push('', '[核心目标]', thread.description);
  }
  if (thread.acceptanceCriteria) {
    lines.push('', '[验收标准]', thread.acceptanceCriteria);
  }

  // Zero-Pollution Shared Blackboard: Scoped Push ONLY!
  const projection = projectBlackboardForThread(thread);
  if (projection.entries.length > 0) {
    lines.push('', '[共享黑板 · 最小必要上下文投影（Scoped Push）]');
    for (const entry of projection.entries) {
      lines.push(`- 键 \`${entry.key}\`：${entry.summary}`);
      if (entry.data && Object.keys(entry.data).length > 0) {
        lines.push('```json\n' + JSON.stringify(entry.data, null, 2).slice(0, 4_000) + '\n```');
      }
      if (entry.codeRef?.branch || entry.codeRef?.contractFiles?.length) {
        lines.push(`  代码引用：branch=${entry.codeRef.branch || '-'} files=${(entry.codeRef.contractFiles || []).join(', ')}`);
      }
    }
    if (projection.artifactIndex.length > 0) {
      lines.push('', '[可按需拉取的原始产物索引（Pull-on-Demand，仅在确实需要细节时读取）]');
      for (const art of projection.artifactIndex) {
        lines.push(`- [${art.key}] ${art.ref} (${art.kind || 'file'})：${art.desc || ''}`);
      }
    }
  }

  // Include concise recent thread conversation turns (ONLY from THIS thread — zero cross-thread pollution).
  const events = listThreadEvents(thread.id, { limit: 40 });
  const recent = events
    .filter((ev) => !ev.payload?.streaming && ev.content && ev.kind !== 'permission_request')
    .slice(-8);
  if (recent.length > 0) {
    lines.push('', '[当前线程近期记录]');
    for (const ev of recent) {
      const label = ev.kind === 'user_message'
        ? '用户'
        : ev.kind === 'child_receipt'
          ? '子线程回执'
          : ev.kind === 'agent_turn'
            ? '你（上一轮）'
            : '系统';
      lines.push(`${label}：${String(ev.content).slice(0, 1_200)}`);
    }
  }

  if (extraNote) {
    lines.push('', `[本轮补充指令 · ${trigger}]`, extraNote);
  }

  if (thread.kind === 'orchestrator') {
    const children = listChildThreads(thread.id);
    if (children.length > 0) {
      lines.push('', '[当前子线程矩阵状态]');
      for (const c of children) {
        lines.push(`- #${c.seqNo} ${c.title} [${c.displayState}] (+${c.addedLines}/-${c.removedLines})${c.resultEnvelope?.summary ? `：${c.resultEnvelope.summary}` : ''}`);
      }
    }
    lines.push(
      '',
      '[统筹线程协作规范]',
      '1. 当需要拆解并行/依赖子任务时，请先以只读方式调研代码，再调用 `team_propose_plan` 工具（或输出 ```pi-dag JSON``` 代码块），包含 key/title/description/dependsOnKeys/inputKeys。',
      '2. 收到子线程完成回执后，请基于其结构化 Result Envelope 验收并决定继续推进、要求子线程精修或向用户总结交付。',
    );
  } else if (thread.kind === 'worker' && thread.parentThreadId) {
    lines.push(
      '',
      '[子线程零污染交付规范]',
      '完成后请调用 `team_publish_result` 工具（或在回复末尾输出 ```pi-result JSON``` 代码块），提交精简交接包 `{ "key", "summary", "data", "artifacts", "codeRef" }` 写入共享黑板供主控与下游线程消费。',
    );
  }

  return lines.join('\n');
}

async function resolveDefaultEngineId() {
  try {
    const engines = await discoverLocalEngines();
    const firstExternal = engines.find((e) => e.available && e.id !== 'pi-studio' && e.group !== 'custom');
    if (firstExternal) return firstExternal.id;
  } catch {
    // Fall back to built-in Pi Studio engine.
  }
  return 'pi-studio';
}

async function createAndStartThread(workspace, input = {}) {
  const mode = input.launchMode || 'direct'; // 'direct' | 'plan' | 'race'
  const prompt = String(input.prompt || input.description || '').trim();
  const titleFromPrompt = prompt ? prompt.split(/\r?\n/)[0].slice(0, 64) : '';
  const title = String(input.title || titleFromPrompt || '新建智能体线程').trim();
  const settings = getTeamSettings();
  const isolation = input.isolation || settings.defaultIsolation || 'worktree';

  if (mode === 'race') {
    return createRaceGroup(workspace, {
      title,
      prompt,
      isolation,
      variants: Array.isArray(input.variants) ? input.variants : [],
    });
  }

  let engineId = input.engineId || '';
  if (!engineId && input.botPresetId) {
    engineId = getTeamBot(input.botPresetId)?.engineId || '';
  }
  if (!engineId) {
    engineId = await resolveDefaultEngineId();
  }

  const kind = mode === 'plan' ? 'orchestrator' : (input.kind || 'standalone');
  const thread = createThread(workspace, {
    kind,
    parentThreadId: input.parentThreadId || '',
    title,
    description: prompt,
    acceptanceCriteria: input.acceptanceCriteria || '',
    botPresetId: input.botPresetId || '',
    engineId,
    model: input.model || '',
    reasoning: input.reasoning || 'default',
    permissionMode: input.permissionMode || 'cli_default',
    isolation: kind === 'orchestrator' ? 'workspace' : isolation,
    executionHostId: input.executionHostId || 'local',
    inputKeys: input.inputKeys || [],
    dependsOnIds: input.dependsOnIds || [],
    autoAdvance: input.autoAdvance !== false,
    displayState: prompt ? 'pending' : 'pending',
    internalSubstate: prompt ? 'queued' : 'draft',
  });

  if (prompt) {
    appendThreadEvent(thread.id, {
      kind: 'user_message',
      content: prompt,
      payload: { launchMode: mode },
      resolved: true,
    });
    emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id, meta: true });
    if (input.autoStart !== false) {
      dispatchThread(thread.id, { trigger: 'initial' });
    }
  } else {
    emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id, meta: true });
  }

  return getThread(thread.id);
}

async function createRaceGroup(workspace, { title, prompt, isolation = 'worktree', variants = [] } = {}) {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) throw new Error('请输入竞速需求内容');
  if (!Array.isArray(variants) || variants.length < 2) {
    throw new Error('多方案竞速至少需要选择 2 个引擎或 Bot 预设');
  }
  const cappedVariants = variants.slice(0, 4);
  const groupTitle = String(title || cleanPrompt.split(/\r?\n/)[0] || '多方案竞速').slice(0, 80);

  const raceParent = createThread(workspace, {
    kind: 'race_group',
    title: groupTitle,
    description: cleanPrompt,
    displayState: 'running',
    internalSubstate: 'racing',
    isolation: 'workspace',
    engineId: cappedVariants[0]?.engineId || 'pi-studio',
  });

  appendThreadEvent(raceParent.id, {
    kind: 'user_message',
    content: cleanPrompt,
    payload: { raceVariantCount: cappedVariants.length },
    resolved: true,
  });

  const children = [];
  for (let i = 0; i < cappedVariants.length; i += 1) {
    const v = cappedVariants[i] || {};
    const label = String(v.label || `方案 ${String.fromCharCode(65 + i)}`).trim();
    const child = createThread(workspace, {
      kind: 'worker',
      parentThreadId: raceParent.id,
      title: `${label} · ${groupTitle}`.slice(0, 120),
      description: cleanPrompt,
      botPresetId: v.botPresetId || '',
      engineId: v.engineId || 'pi-studio',
      model: v.model || '',
      reasoning: v.reasoning || 'default',
      permissionMode: v.permissionMode || 'cli_default',
      isolation,
      displayState: 'pending',
      internalSubstate: 'queued',
    });
    appendThreadEvent(child.id, {
      kind: 'user_message',
      content: cleanPrompt,
      resolved: true,
    });
    children.push(child);
    dispatchThread(child.id, { trigger: 'race' });
  }

  emitTeamChange({ workspace: raceParent.workspace, kind: 'thread', id: raceParent.id, meta: true });
  return { thread: getThread(raceParent.id), variants: children };
}

function sendThreadMessage(threadId, { content } = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const text = String(content || '').trim();
  if (!text) throw new Error('请输入消息内容');

  const userEvent = appendThreadEvent(thread.id, {
    kind: 'user_message',
    content: text,
    resolved: true,
  });

  const active = activeExecutions.get(thread.id);
  if (active && thread.displayState === 'running') {
    // Direct Steering while running!
    if (typeof active.steer === 'function') {
      try {
        active.steer(text);
        emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
        return { mode: 'steered', event: userEvent, thread: getThread(thread.id) };
      } catch {
        // Fall through to queued follow-up note.
      }
    }
    const queue = pendingSteers.get(thread.id) || [];
    queue.push(text);
    pendingSteers.set(thread.id, queue);
    appendThreadEvent(thread.id, {
      kind: 'system_notice',
      content: '已收到插话指令，将在当前步骤收尾后自动继续执行。',
      resolved: true,
    });
    emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
    return { mode: 'queued_steer', event: userEvent, thread: getThread(thread.id) };
  }

  // If thread was paused at relay_cap or needs_you, human message resets relay count & resumes!
  if (thread.displayState === 'needs_you' || thread.displayState === 'settled') {
    updateThread(thread.id, {
      displayState: 'pending',
      internalSubstate: 'queued',
      autoRelayCount: 0,
      lastError: '',
    });
  }

  dispatchThread(thread.id, { extraNote: text, trigger: 'user_message' });
  emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
  return { mode: 'dispatched', event: userEvent, thread: getThread(thread.id) };
}

function dispatchThread(threadId, { extraNote = '', trigger = 'dispatch' } = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  if (thread.kind === 'race_group') return thread;
  if (activeExecutions.has(thread.id)) return thread;

  if (!areThreadDependenciesSatisfied(thread)) {
    const updated = updateThread(thread.id, {
      displayState: 'pending',
      internalSubstate: 'waiting_deps',
    });
    emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id });
    return updated;
  }

  const settings = getTeamSettings();
  const activeTeamCount = activeExecutions.size;
  const globalActive = activeTeamCount + countExternalSubagentRuns();
  const teamCap = Math.max(1, Number(settings.maxConcurrentTasks || 3));
  const globalCap = Number(settings.globalConcurrencyCap ?? 8);

  if (activeTeamCount >= teamCap || (globalCap > 0 && globalActive >= globalCap)) {
    if (extraNote) {
      const q = pendingSteers.get(thread.id) || [];
      q.push(extraNote);
      pendingSteers.set(thread.id, q);
    }
    const updated = updateThread(thread.id, {
      displayState: 'pending',
      internalSubstate: 'queued',
    });
    emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id });
    return updated;
  }

  launchThreadExecution(thread, { extraNote, trigger });
  return getThread(thread.id);
}

function launchThreadExecution(thread, { extraNote = '', trigger = 'dispatch' } = {}) {
  const controller = new AbortController();
  const bot = resolveBotForThread(thread);
  const startedAt = Date.now();

  updateThread(thread.id, {
    displayState: 'running',
    internalSubstate: 'working',
    lastError: '',
  });

  const placeholderEvent = appendThreadEvent(thread.id, {
    kind: 'agent_turn',
    content: '',
    payload: {
      streaming: true,
      startedAt,
      engineId: bot.engineId,
      model: bot.engineModel,
      thinking: '',
      toolCalls: [],
      steps: [],
      trigger,
    },
    resolved: false,
  });
  emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });

  const entry = {
    controller,
    promise: null,
    steer: null,
  };
  activeExecutions.set(thread.id, entry);

  const runner = customExecutor || executeWithEngineAdapter;

  entry.promise = (async () => {
    try {
      const latestThread = getThread(thread.id) || thread;
      const worktreeInfo = await prepareThreadWorktree(latestThread);
      if (worktreeInfo.isolated && (worktreeInfo.worktreeId !== latestThread.worktreeId || worktreeInfo.branchName !== latestThread.branchName)) {
        updateThread(thread.id, {
          worktreeId: worktreeInfo.worktreeId,
          branchName: worktreeInfo.branchName,
          baseBranch: worktreeInfo.baseBranch,
        });
      }

      const freshThread = getThread(thread.id) || latestThread;
      const queuedNotes = pendingSteers.get(thread.id)?.splice(0) || [];
      const mergedNote = [extraNote, ...queuedNotes].filter(Boolean).join('\n\n');
      const prompt = buildThreadExecutionPrompt(freshThread, bot, { extraNote: mergedNote, trigger });

      let lastLiveKey = '';
      let lastPersistAt = 0;

      // Synthetic task descriptor consumed by existing multi-engine adapters (`engines/`).
      const adapterTask = {
        id: freshThread.id,
        seqNo: freshThread.seqNo,
        workspace: freshThread.workspace,
        roomId: freshThread.parentThreadId || freshThread.id,
        title: freshThread.title,
        conversationId: freshThread.durableConversationId || '',
        engineSessionId: freshThread.engineSessionId || '',
        requirePlanApproval: freshThread.kind === 'orchestrator',
      };

      const outcome = await runner({
        task: adapterTask,
        thread: freshThread,
        bot,
        run: { id: placeholderEvent.id, runNo: placeholderEvent.turnNo },
        worktreeInfo,
        prompt,
        signal: controller.signal,
        onTeamChange: emitTeamChange,
        onPermissionRequest: async (permReq) => {
          const permEvent = appendThreadEvent(thread.id, {
            kind: 'permission_request',
            content: permReq?.title || permReq?.command || permReq?.description || '外部 CLI 请求执行敏感操作权限',
            payload: {
              toolName: permReq?.toolName || permReq?.kind || 'tool',
              command: permReq?.command || '',
              path: permReq?.path || '',
              options: permReq?.options || [],
            },
            resolved: false,
          });
          updateThread(thread.id, {
            displayState: 'needs_you',
            internalSubstate: 'awaiting_permission',
          });
          emitTeamChange({ workspace: freshThread.workspace, kind: 'thread', id: thread.id });

          return new Promise((resolve) => {
            pendingPermissions.set(permEvent.id, { threadId: thread.id, resolve });
            const onAbort = () => {
              if (pendingPermissions.delete(permEvent.id)) {
                updateThreadEvent(permEvent.id, { resolved: true, payload: { decision: 'deny' } });
                resolve({ allowed: false, decision: 'deny' });
              }
            };
            controller.signal.addEventListener('abort', onAbort, { once: true });
          });
        },
        onTranscriptUpdate: (transcript) => {
          const live = extractTurnStateFromTranscript(transcript);
          const lastTool = live.toolCalls.at(-1);
          const liveKey = `${live.text.length}:${live.thinking.length}:${live.toolCalls.length}:${lastTool ? `${lastTool.id}:${lastTool.status}` : ''}`;
          const nowTs = Date.now();
          if (
            (live.text || live.thinking || live.toolCalls.length)
            && liveKey !== lastLiveKey
            && (lastPersistAt === 0 || nowTs - lastPersistAt >= STREAM_PERSIST_INTERVAL_MS)
          ) {
            lastLiveKey = liveKey;
            lastPersistAt = nowTs;
            updateThreadEvent(placeholderEvent.id, {
              content: live.text,
              payload: {
                streaming: true,
                startedAt,
                engineId: bot.engineId,
                model: bot.engineModel,
                thinking: live.thinking,
                toolCalls: live.toolCalls,
                steps: live.steps,
              },
            });
            emitTeamChange({ workspace: freshThread.workspace, kind: 'thread', id: thread.id, streaming: true });
          }
        },
      });

      const durationMs = Math.max(0, Date.now() - startedAt);
      const extracted = extractTurnStateFromTranscript(outcome?.transcript);
      const finalText = extracted.text || String(outcome?.summary || '').trim() || (controller.signal.aborted ? '已停止执行' : '已完成本轮执行');
      const nextSessionId = String(outcome?.engineSessionId || freshThread.engineSessionId || '').trim();
      const nextDurableConvId = String(outcome?.conversationId || freshThread.durableConversationId || '').trim();

      updateThreadEvent(placeholderEvent.id, {
        content: finalText,
        payload: {
          streaming: false,
          error: false,
          startedAt,
          durationMs,
          engineId: bot.engineId,
          model: bot.engineModel,
          thinking: extracted.thinking,
          toolCalls: extracted.toolCalls,
          steps: extracted.steps,
          tokens: Number(outcome?.tokens || 0),
          costUsd: Number(outcome?.costUsd || 0),
        },
        resolved: true,
      });

      // Sync Diff stats if isolated worktree exists.
      let diffStats = { changedFiles: 0, totalAdded: 0, totalRemoved: 0 };
      if (worktreeInfo.isolated && worktreeInfo.worktreeId) {
        const finalized = await finalizeThreadWorktree(thread.id, {
          status: controller.signal.aborted ? 'stopped' : 'finished',
        }).catch(() => null);
        if (finalized) {
          diffStats = {
            changedFiles: Number(finalized.changedFiles || 0),
            totalAdded: Number(finalized.totalAdded || 0),
            totalRemoved: Number(finalized.totalRemoved || 0),
          };
        }
      }

      // Check fallback ```pi-result``` JSON fence for Zero-Pollution Shared Blackboard.
      const fencedResult = parseJsonFence(finalText, 'pi-result');
      if (fencedResult && typeof fencedResult === 'object' && fencedResult.key) {
        try {
          const rootId = freshThread.parentThreadId || freshThread.id;
          upsertBlackboardEntry(rootId, {
            key: fencedResult.key,
            producerThreadId: freshThread.id,
            summary: fencedResult.summary || finalText.slice(0, 200),
            data: fencedResult.data || {},
            artifacts: fencedResult.artifacts || [],
            codeRef: fencedResult.codeRef || (freshThread.branchName ? { branch: freshThread.branchName } : {}),
          });
        } catch {
          // Ignore malformed optional fence.
        }
      }

      // Check fallback ```pi-dag``` JSON fence on orchestrator threads.
      let createdPlanEvent = null;
      const fencedPlan = parseJsonFence(finalText, 'pi-dag');
      if (fencedPlan && Array.isArray(fencedPlan.nodes) && fencedPlan.nodes.length > 0) {
        const existingOpenPlan = listThreadEvents(thread.id)
          .find((ev) => ev.kind === 'plan_proposal' && !ev.resolved);
        if (!existingOpenPlan) {
          createdPlanEvent = proposeThreadPlan(thread.id, {
            summary: fencedPlan.summary || '主控已拆解为以下并行/依赖子线程计划，请审批后派发：',
            nodes: fencedPlan.nodes,
          });
        }
      }

      const afterEvents = listThreadEvents(thread.id);
      const hasOpenHumanBlocker = Boolean(createdPlanEvent)
        || afterEvents.some((ev) => !ev.resolved && (ev.kind === 'plan_proposal' || ev.kind === 'escalation' || ev.kind === 'permission_request'));

      const nextState = controller.signal.aborted
        ? { displayState: 'needs_you', internalSubstate: 'stopped' }
        : hasOpenHumanBlocker
          ? { displayState: 'needs_you', internalSubstate: createdPlanEvent ? 'awaiting_plan' : 'awaiting_answer' }
          : { displayState: 'ready', internalSubstate: 'in_review' };

      const updatedThread = updateThread(thread.id, {
        ...nextState,
        engineSessionId: nextSessionId,
        durableConversationId: nextDurableConvId,
        changedFiles: diffStats.changedFiles,
        addedLines: diffStats.totalAdded,
        removedLines: diffStats.totalRemoved,
        totalTokens: (freshThread.totalTokens || 0) + Number(outcome?.tokens || 0),
        totalCostUsd: Number(((freshThread.totalCostUsd || 0) + Number(outcome?.costUsd || 0)).toFixed(6)),
      });

      // Optional auto-verification if worktree-setup.json is trusted and has verifyCommand.
      if (!controller.signal.aborted && updatedThread.displayState === 'ready' && worktreeInfo.isolated) {
        const setupStatus = readWorktreeSetupStatus(updatedThread.workspace);
        if (setupStatus.exists && setupStatus.trusted && setupStatus.config.verifyCommand) {
          await runThreadVerification(updatedThread.id).catch(() => {});
        }
      }

      // Check if user queued a steering message while running.
      const followUps = pendingSteers.get(thread.id)?.splice(0) || [];
      if (!controller.signal.aborted && followUps.length > 0) {
        activeExecutions.delete(thread.id);
        dispatchThread(thread.id, { extraNote: followUps.join('\n\n'), trigger: 'manual_steer' });
        return;
      }

      // Deterministic Parent Relay (NO text `@` regex!).
      if (!controller.signal.aborted && updatedThread.parentThreadId) {
        notifyParentOfChildSettlement(getThread(thread.id) || updatedThread, finalText);
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      const durationMs = Math.max(0, Date.now() - startedAt);
      updateThreadEvent(placeholderEvent.id, {
        content: controller.signal.aborted ? '执行已手动停止' : errMsg,
        payload: {
          streaming: false,
          error: !controller.signal.aborted,
          startedAt,
          durationMs,
          engineId: bot.engineId,
        },
        resolved: true,
      });
      const failedThread = updateThread(thread.id, {
        displayState: 'needs_you',
        internalSubstate: controller.signal.aborted ? 'stopped' : 'failed',
        lastError: controller.signal.aborted ? '' : errMsg,
      });
      if (!controller.signal.aborted && failedThread.parentThreadId) {
        notifyParentOfChildSettlement(failedThread, `执行失败：${errMsg}`, { failed: true });
      }
    } finally {
      if (activeExecutions.get(thread.id) === entry) {
        activeExecutions.delete(thread.id);
      }
      const cur = getThread(thread.id);
      emitTeamChange({ workspace: cur?.workspace || thread.workspace, kind: 'thread', id: thread.id });
      void pumpThreadQueue();
    }
  })();
}

/**
 * Deterministic Event-Driven Parent Relay (Section 4.5):
 * Delivers a compact `child_receipt` to the parent orchestrator and wakes it
 * cleanly up to `maxAutoRelays` (default 12), without ever relying on text `@`
 * mentions or dumping child raw logs into the parent!
 */
function notifyParentOfChildSettlement(child, summaryText, { failed = false } = {}) {
  const parent = getThread(child.parentThreadId);
  if (!parent) return;

  if (parent.kind === 'race_group') {
    const siblings = listChildThreads(parent.id);
    const allDone = siblings.length > 0 && siblings.every((s) => s.displayState === 'ready' || s.displayState === 'settled' || s.displayState === 'needs_you');
    const anyReady = siblings.some((s) => s.displayState === 'ready');
    if (allDone) {
      updateThread(parent.id, {
        displayState: anyReady ? 'ready' : 'needs_you',
        internalSubstate: anyReady ? 'race_ready' : 'failed',
      });
      emitTeamChange({ workspace: parent.workspace, kind: 'thread', id: parent.id });
    }
    return;
  }

  // Ensure a compact Result Envelope exists on the blackboard even if the child didn't explicitly call `team_publish_result`.
  if (!failed && !child.resultEnvelope) {
    try {
      upsertBlackboardEntry(parent.id, {
        key: `thread_${child.seqNo}`,
        producerThreadId: child.id,
        summary: String(summaryText || '').trim().slice(0, 400) || `子线程 #${child.seqNo} 已完成`,
        data: {
          threadId: child.id,
          seqNo: child.seqNo,
          title: child.title,
          verifyStatus: child.verifyStatus,
          changedFiles: child.changedFiles,
          addedLines: child.addedLines,
          removedLines: child.removedLines,
        },
        codeRef: child.branchName ? { branch: child.branchName, contractFiles: [] } : {},
      });
    } catch {
      // Non-fatal fallback.
    }
  }

  const latestChild = getThread(child.id) || child;
  const envelopeSummary = latestChild.resultEnvelope?.summary || String(summaryText || '').trim().slice(0, 400);

  appendThreadEvent(parent.id, {
    kind: 'child_receipt',
    content: failed
      ? `子线程 #${latestChild.seqNo}「${latestChild.title}」执行受阻：${latestChild.lastError || envelopeSummary}`
      : `子线程 #${latestChild.seqNo}「${latestChild.title}」已完成（+${latestChild.addedLines}/-${latestChild.removedLines}，${latestChild.changedFiles} 文件）：${envelopeSummary}`,
    payload: {
      childThreadId: latestChild.id,
      childSeqNo: latestChild.seqNo,
      childTitle: latestChild.title,
      failed,
      verifyStatus: latestChild.verifyStatus,
      addedLines: latestChild.addedLines,
      removedLines: latestChild.removedLines,
      changedFiles: latestChild.changedFiles,
      branchName: latestChild.branchName,
      blackboardKey: latestChild.resultEnvelope?.key || '',
    },
    resolved: true,
  });

  // Unlock any dependent sibling workers whose dependencies are now ready!
  const siblings = listChildThreads(parent.id);
  let unlockedCount = 0;
  for (const sib of siblings) {
    if (sib.displayState === 'pending' && sib.internalSubstate === 'waiting_deps' && areThreadDependenciesSatisfied(sib)) {
      updateThread(sib.id, { internalSubstate: 'queued' });
      unlockedCount += 1;
    }
  }

  if (parent.autoAdvance && parent.displayState !== 'settled') {
    const settings = getTeamSettings();
    const maxAutoRelays = Math.max(1, Number(settings.maxAutoRelays || 12));
    if (parent.autoRelayCount >= maxAutoRelays) {
      updateThread(parent.id, {
        displayState: 'needs_you',
        internalSubstate: 'relay_cap',
        lastError: `已达到连续自动推进轮次上限（${maxAutoRelays} 轮），请确认进展后点击「继续推进」。`,
      });
      emitTeamChange({ workspace: parent.workspace, kind: 'thread', id: parent.id });
      return;
    }
    updateThread(parent.id, { autoRelayCount: (parent.autoRelayCount || 0) + 1 });
    const receiptNote = [
      `[确定性子线程回执 · #${latestChild.seqNo} ${latestChild.title}]`,
      failed ? `状态：失败（${latestChild.lastError || '未知错误'}）` : `状态：已完成（待验收，+${latestChild.addedLines}/-${latestChild.removedLines}）`,
      `结构化摘要：${envelopeSummary}`,
      ...(unlockedCount > 0 ? [`已自动解锁 ${unlockedCount} 条下游依赖子线程。`] : []),
      '请基于最新黑板与子线程矩阵状态决定下一步行动（继续等待并行子线程、下发补充计划或汇总验收结论）。',
    ].join('\n');
    if (activeExecutions.has(parent.id)) {
      const q = pendingSteers.get(parent.id) || [];
      q.push(receiptNote);
      pendingSteers.set(parent.id, q);
    } else {
      dispatchThread(parent.id, { extraNote: receiptNote, trigger: 'child_receipt' });
    }
  }

  emitTeamChange({ workspace: parent.workspace, kind: 'thread', id: parent.id });
}

function proposeThreadPlan(threadId, { summary = '', nodes = [] } = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > 24) {
    throw new Error('拆解计划需包含 1 至 24 个子线程节点');
  }
  const normalized = [];
  const keySet = new Set();
  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i] || {};
    const key = String(raw.key || `step-${i + 1}`).trim();
    const title = String(raw.title || '').trim();
    if (!title) throw new Error(`第 ${i + 1} 个子线程缺少标题`);
    if (keySet.has(key)) throw new Error(`计划节点键重复：${key}`);
    keySet.add(key);
    normalized.push({
      key,
      title: title.slice(0, 160),
      description: String(raw.description || '').trim().slice(0, 8_000),
      acceptanceCriteria: String(raw.acceptanceCriteria || '').trim().slice(0, 4_000),
      engineId: typeof raw.engineId === 'string' ? raw.engineId.trim() : '',
      botPresetId: typeof raw.botPresetId === 'string' ? raw.botPresetId.trim() : '',
      assigneeName: typeof raw.assigneeName === 'string' ? raw.assigneeName.trim() : '',
      isolation: raw.isolation === 'workspace' ? 'workspace' : 'worktree',
      dependsOnKeys: Array.isArray(raw.dependsOnKeys)
        ? [...new Set(raw.dependsOnKeys.map((k) => String(k || '').trim()).filter(Boolean))]
        : [],
      inputKeys: Array.isArray(raw.inputKeys)
        ? [...new Set(raw.inputKeys.map((k) => String(k || '').trim()).filter(Boolean))]
        : [],
    });
  }

  // Validate acyclic plan.
  const adj = new Map();
  for (const node of normalized) {
    for (const dep of node.dependsOnKeys) {
      if (!keySet.has(dep)) throw new Error(`节点「${node.title}」引用了不存在的前置键：${dep}`);
      if (dep === node.key) throw new Error(`节点「${node.title}」不能依赖自身`);
    }
    adj.set(node.key, node.dependsOnKeys);
  }
  const color = new Map();
  const dfs = (k) => {
    const c = color.get(k) || 0;
    if (c === 1) throw new Error('拆解计划存在循环依赖');
    if (c === 2) return;
    color.set(k, 1);
    for (const next of adj.get(k) || []) dfs(next);
    color.set(k, 2);
  };
  for (const k of keySet) dfs(k);

  // Promote standalone thread to orchestrator if it proposes a plan!
  if (thread.kind === 'standalone') {
    const studio = getStudioDatabase();
    studio.db.prepare("UPDATE team_threads SET kind = 'orchestrator', updated_at = ? WHERE id = ?").run(Date.now(), thread.id);
  }

  const text = String(summary || '').trim() || `已拆解为 ${normalized.length} 条子线程，请审批后派发`;
  const ev = appendThreadEvent(thread.id, {
    kind: 'plan_proposal',
    content: text,
    payload: {
      summary: text,
      nodes: normalized,
      createdThreadIds: [],
    },
    resolved: false,
  });
  updateThread(thread.id, {
    displayState: 'needs_you',
    internalSubstate: 'awaiting_plan',
  });
  emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
  return ev;
}

function approveThreadPlan(threadId, eventId, { nodesOverride = null, autoAdvance = true } = {}) {
  const parent = getThread(threadId);
  if (!parent) throw new Error('统筹线程不存在');
  const event = getThreadEvent(eventId);
  if (!event || event.threadId !== parent.id || event.kind !== 'plan_proposal') {
    throw new Error('未找到待审批的计划卡片');
  }
  if (event.resolved) throw new Error('该计划已审批通过');

  const nodes = Array.isArray(nodesOverride) && nodesOverride.length > 0
    ? nodesOverride
    : (Array.isArray(event.payload?.nodes) ? event.payload.nodes : []);
  if (!nodes.length) throw new Error('计划节点不能为空');

  const allBots = listTeamBots();
  const botById = new Map(allBots.map((b) => [b.id, b]));
  const botByName = new Map(allBots.map((b) => [b.name.toLocaleLowerCase(), b]));

  const createdByKey = new Map();
  const createdThreads = [];

  for (const node of nodes) {
    const bot = (node.botPresetId && botById.get(node.botPresetId))
      || (node.assigneeName && botByName.get(String(node.assigneeName).toLocaleLowerCase()))
      || null;
    const child = createThread(parent.workspace, {
      kind: 'worker',
      parentThreadId: parent.id,
      title: node.title,
      description: node.description || node.title,
      acceptanceCriteria: node.acceptanceCriteria || '',
      botPresetId: bot?.id || '',
      engineId: node.engineId || bot?.engineId || parent.engineId || 'pi-studio',
      model: node.model || bot?.engineModel || bot?.model || '',
      reasoning: bot?.engineReasoning || parent.reasoning || 'default',
      permissionMode: bot?.enginePermissionMode || parent.permissionMode || 'cli_default',
      isolation: node.isolation === 'workspace' ? 'workspace' : 'worktree',
      inputKeys: Array.isArray(node.inputKeys) ? node.inputKeys : [],
      displayState: 'pending',
      internalSubstate: Array.isArray(node.dependsOnKeys) && node.dependsOnKeys.length > 0 ? 'waiting_deps' : 'queued',
    });
    createdByKey.set(node.key, child);
    createdThreads.push({ node, thread: child });
  }

  for (const { node, thread } of createdThreads) {
    if (Array.isArray(node.dependsOnKeys) && node.dependsOnKeys.length > 0) {
      const depIds = node.dependsOnKeys.map((k) => createdByKey.get(k)?.id).filter(Boolean);
      if (depIds.length > 0) setThreadDependencies(thread.id, depIds);
    }
  }

  const updatedEvent = updateThreadEvent(event.id, {
    resolved: true,
    payload: {
      approvedAt: Date.now(),
      autoAdvance: Boolean(autoAdvance),
      createdThreadIds: createdThreads.map((item) => item.thread.id),
    },
  });

  updateThread(parent.id, {
    displayState: 'running',
    internalSubstate: 'orchestrating',
    autoAdvance: Boolean(autoAdvance),
    autoRelayCount: 0,
  });

  emitTeamChange({ workspace: parent.workspace, kind: 'thread', id: parent.id, meta: true });
  void pumpThreadQueue();
  return {
    event: updatedEvent,
    threads: createdThreads.map((item) => getThread(item.thread.id)),
  };
}

function postThreadEscalation(threadId, { question, options = [] } = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const cleanQuestion = String(question || '').trim();
  if (!cleanQuestion) throw new Error('提问内容不能为空');
  const cleanOptions = Array.isArray(options)
    ? options.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 6)
    : [];
  const ev = appendThreadEvent(thread.id, {
    kind: 'escalation',
    content: cleanQuestion,
    payload: { options: cleanOptions },
    resolved: false,
  });
  updateThread(thread.id, {
    displayState: 'needs_you',
    internalSubstate: 'awaiting_answer',
    lastError: cleanQuestion,
  });
  emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
  return ev;
}

function replyThreadEscalation(threadId, eventId, { reply, resume = true } = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const ev = getThreadEvent(eventId);
  if (!ev || ev.threadId !== thread.id || ev.kind !== 'escalation') {
    throw new Error('未找到对应的提问阻塞卡');
  }
  const answer = String(reply || '').trim();
  if (!answer) throw new Error('请输入回复内容');

  const updatedEvent = updateThreadEvent(ev.id, {
    resolved: true,
    payload: { reply: answer, repliedAt: Date.now() },
  });
  appendThreadEvent(thread.id, {
    kind: 'user_message',
    content: `[回复提问] ${answer}`,
    resolved: true,
  });
  updateThread(thread.id, { lastError: '' });
  if (resume) {
    dispatchThread(thread.id, { extraNote: `人类对阻塞问题的决策回复：${answer}`, trigger: 'escalation_reply' });
  }
  emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
  return { event: updatedEvent, thread: getThread(thread.id) };
}

function resolveThreadPermission(threadId, eventId, decision = 'allow_once') {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const ev = getThreadEvent(eventId);
  if (!ev || ev.threadId !== thread.id || ev.kind !== 'permission_request') {
    throw new Error('未找到待确认的权限请求');
  }
  const allowed = decision === 'allow_once' || decision === 'allow_turn' || decision === 'allow_always';
  if (decision === 'allow_always') {
    updateThread(thread.id, { permissionMode: 'full_auto' });
  }
  const updatedEvent = updateThreadEvent(ev.id, {
    resolved: true,
    payload: {
      decision,
      allowed,
      hiddenAfterAllow: allowed,
      resolvedAt: Date.now(),
    },
  });
  const pending = pendingPermissions.get(ev.id);
  if (pending) {
    pendingPermissions.delete(ev.id);
    pending.resolve({ allowed, decision });
  }
  if (allowed && activeExecutions.has(thread.id)) {
    updateThread(thread.id, {
      displayState: 'running',
      internalSubstate: 'working',
    });
  }
  emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
  return { ok: true, event: updatedEvent, thread: getThread(thread.id) };
}

function continueOrchestratorRelay(threadId) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  updateThread(thread.id, {
    autoRelayCount: 0,
    lastError: '',
    displayState: 'pending',
    internalSubstate: 'queued',
  });
  return dispatchThread(thread.id, {
    extraNote: '人类已确认放行下一周期自动推进，请继续统筹后续步骤。',
    trigger: 'continue_relay',
  });
}

function rerunWorkerFromBlackboard(threadId, note = '') {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  if (activeExecutions.has(thread.id)) {
    throw new Error('该线程正在运行中，请先停止后再重跑');
  }
  updateThread(thread.id, {
    displayState: 'pending',
    internalSubstate: 'queued',
    lastError: '',
  });
  appendThreadEvent(thread.id, {
    kind: 'system_notice',
    content: note ? `基于最新共享黑板重跑：${note}` : '人类已微调共享黑板字段，正在使用最新输入投影重跑本线程。',
    resolved: true,
  });
  return dispatchThread(thread.id, {
    extraNote: note || '共享黑板已由人工更新，请严格以本轮最新投影的黑板数据为准重新执行。',
    trigger: 'blackboard_rerun',
  });
}

async function inspectRaceGroup(raceThreadId) {
  const parent = getThread(raceThreadId);
  if (!parent || parent.kind !== 'race_group') throw new Error('竞速组不存在');
  const children = listChildThreads(parent.id);
  const bots = new Map(listTeamBots().map((b) => [b.id, b]));

  const variants = await Promise.all(children.map(async (child) => {
    const diff = await inspectThreadDiff(child.id).catch(() => ({
      threadId: child.id,
      worktreeId: child.worktreeId,
      branchName: child.branchName,
      baseBranch: child.baseBranch,
      status: '',
      changed: false,
      changedFiles: child.changedFiles,
      totalAdded: child.addedLines,
      totalRemoved: child.removedLines,
      files: [],
      patch: '',
    }));
    const events = listThreadEvents(child.id, { limit: 30 });
    const lastTurn = [...events].reverse().find((ev) => ev.kind === 'agent_turn');
    const bot = child.botPresetId ? bots.get(child.botPresetId) : null;
    return {
      thread: child,
      bot: bot ? { id: bot.id, name: bot.name, avatarId: bot.avatarId, engineId: bot.engineId } : null,
      diff,
      metrics: {
        verifyStatus: child.verifyStatus,
        changedFiles: diff.changedFiles || child.changedFiles,
        totalAdded: diff.totalAdded || child.addedLines,
        totalRemoved: diff.totalRemoved || child.removedLines,
        tokens: child.totalTokens,
        costUsd: child.totalCostUsd,
        durationMs: Number(lastTurn?.payload?.durationMs || 0),
        summary: String(lastTurn?.content || child.resultEnvelope?.summary || '').slice(0, 600),
      },
    };
  }));

  return {
    raceThreadId: parent.id,
    title: parent.title,
    workspace: parent.workspace,
    winnerThreadId: parent.winnerThreadId,
    displayState: parent.displayState,
    variants,
  };
}

async function selectRaceWinner(raceThreadId, winnerThreadId, { deliverMode = 'merge', commitMessage = '', discardLosers = true } = {}) {
  const parent = getThread(raceThreadId);
  if (!parent || parent.kind !== 'race_group') throw new Error('竞速组不存在');
  const children = listChildThreads(parent.id);
  const winner = children.find((c) => c.id === winnerThreadId);
  if (!winner) throw new Error('胜出方案不在当前竞速组内');

  let delivery = null;
  if (deliverMode && deliverMode !== 'none') {
    delivery = await deliverThreadWorktree(winner.id, { mode: deliverMode, commitMessage });
  } else {
    updateThread(winner.id, { displayState: 'settled', internalSubstate: 'winner' });
  }

  const discardedIds = [];
  if (discardLosers) {
    for (const child of children) {
      if (child.id === winner.id) continue;
      await stopThread(child.id).catch(() => {});
      disposeThreadTerminal(child.id);
      await discardThreadWorktree(child.id, { force: true, markSettled: true }).catch(() => {});
      discardedIds.push(child.id);
    }
  }

  const updatedParent = updateThread(parent.id, {
    winnerThreadId: winner.id,
    displayState: 'settled',
    internalSubstate: 'race_settled',
  });
  emitTeamChange({ workspace: parent.workspace, kind: 'thread', id: parent.id, meta: true });
  return {
    ok: true,
    raceThread: updatedParent,
    winnerThread: getThread(winner.id),
    delivery,
    discardedIds,
  };
}

async function stopThread(threadId) {
  const entry = activeExecutions.get(threadId);
  if (entry) {
    entry.controller.abort();
    await entry.promise?.catch(() => {});
  }
  const thread = getThread(threadId);
  if (thread && thread.displayState === 'running') {
    updateThread(thread.id, { displayState: 'needs_you', internalSubstate: 'stopped' });
    emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
  }
  return getThread(threadId);
}

function archiveThread(threadId) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const updated = updateThread(thread.id, {
    displayState: 'settled',
    internalSubstate: 'archived',
  });
  emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id, meta: true });
  return updated;
}

async function deleteThreadCascade(threadId) {
  const thread = getThread(threadId);
  if (!thread) return { ok: false, id: threadId };
  const children = listChildThreads(thread.id);
  const allTargets = [...children, thread];

  for (const target of allTargets) {
    await stopThread(target.id).catch(() => {});
    disposeThreadTerminal(target.id);
    if (target.worktreeId) {
      await discardThreadWorktree(target.id, { force: true }).catch(() => {});
    }
  }

  if (!thread.parentThreadId) {
    cleanupThreadArtifacts(thread.workspace, thread.id);
  }
  const res = deleteThreadRows(thread.id);
  emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id, meta: true, deleted: true });
  void pumpThreadQueue();
  return res;
}

async function triggerThreadAutoReview(threadId, { reviewerBotId = '' } = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const diff = await inspectThreadDiff(thread.id);
  if (!diff.changed) throw new Error('当前线程暂无代码改动，无法发起 AI 审查');

  const allBots = listTeamBots();
  const settings = getTeamSettings();
  const reviewer = (reviewerBotId && getTeamBot(reviewerBotId))
    || (settings.defaultReviewerBotId && getTeamBot(settings.defaultReviewerBotId))
    || allBots.find((b) => b.roleKind === 'reviewer')
    || allBots[0]
    || { id: 'builtin-reviewer', name: '独立审阅官', engineId: 'pi-studio', roleKind: 'reviewer' };

  const reviewPrompt = [
    `[独立只读代码审查 · 线程 #${thread.seqNo} ${thread.title}]`,
    '请仅以只读方式审查以下 Diff，按 JSON 返回 `{"verdict":"approved|commented|changes_requested","summary":"...","notes":[{"filePath":"...","startLine":1,"severity":"must_fix|suggestion|question","body":"..."}]}`：',
    '```diff',
    String(diff.patch || '').slice(0, 24_000),
    '```',
  ].join('\n');

  const runner = customExecutor || executeWithEngineAdapter;
  const outcome = await runner({
    task: { id: `review-${thread.id}`, seqNo: thread.seqNo, workspace: thread.workspace, title: `审查 ${thread.title}`, ephemeral: true },
    bot: { ...reviewer, enableTeamMcp: false },
    run: { id: `review-run-${Date.now()}`, runNo: 1, ephemeral: true },
    worktreeInfo: { isolated: false, cwd: thread.workspace, worktreePath: thread.workspace, branchName: '', baseBranch: '', port: 0 },
    prompt: reviewPrompt,
  });

  const text = extractTurnStateFromTranscript(outcome?.transcript).text || outcome?.summary || '';
  let parsed = null;
  try {
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) parsed = JSON.parse(jsonMatch[0]);
  } catch {
    parsed = null;
  }

  const verdict = ['approved', 'commented', 'changes_requested'].includes(parsed?.verdict)
    ? parsed.verdict
    : 'commented';
  const notes = Array.isArray(parsed?.notes) ? parsed.notes.slice(0, 24) : [];
  let savedCount = 0;
  for (const n of notes) {
    if (!n?.body) continue;
    try {
      saveReviewAnnotation({
        scopeKind: 'team_thread',
        scopeId: thread.id,
        targetKind: 'diff_line',
        filePath: String(n.filePath || ''),
        startLine: Number(n.startLine || 1),
        endLine: Number(n.endLine || n.startLine || 1),
        severity: ['must_fix', 'suggestion', 'question'].includes(n.severity) ? n.severity : 'suggestion',
        authorType: 'reviewer_bot',
        authorId: reviewer.id,
        body: String(n.body),
      });
      savedCount += 1;
    } catch {
      // Skip invalid annotation entries.
    }
  }

  const summary = String(parsed?.summary || text.slice(0, 500) || 'AI 审查已完成');
  updateThread(thread.id, { reviewVerdict: verdict });
  appendThreadEvent(thread.id, {
    kind: 'system_notice',
    content: `[AI 审查 · ${reviewer.name}] ${verdict === 'approved' ? '审查通过' : verdict === 'changes_requested' ? '建议修改' : '已批注'}（写入 ${savedCount} 条批注）：${summary}`,
    payload: { reviewVerdict: verdict, notesCount: savedCount },
    resolved: true,
  });
  emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
  return { ok: true, verdict, summary, notesCount: savedCount, thread: getThread(thread.id) };
}

async function pumpThreadQueue() {
  if (pumping) {
    pumpAgain = true;
    return;
  }
  pumping = true;
  try {
    const settings = getTeamSettings();
    const teamCap = Math.max(1, Number(settings.maxConcurrentTasks || 3));
    const globalCap = Number(settings.globalConcurrencyCap ?? 8);
    const pending = listThreads(undefined, { includeSettled: false })
      .filter((t) => t.displayState === 'pending' && t.kind !== 'race_group' && (t.internalSubstate === 'queued' || t.internalSubstate === 'waiting_deps'))
      .sort((a, b) => a.createdAt - b.createdAt);

    for (const thread of pending) {
      if (activeExecutions.has(thread.id)) continue;
      if (!areThreadDependenciesSatisfied(thread)) continue;
      const activeTeam = activeExecutions.size;
      const globalActive = activeTeam + countExternalSubagentRuns();
      if (activeTeam >= teamCap || (globalCap > 0 && globalActive >= globalCap)) break;
      launchThreadExecution(thread, { trigger: 'queue_unlock' });
    }
  } finally {
    pumping = false;
    if (pumpAgain) {
      pumpAgain = false;
      void pumpThreadQueue();
    }
  }
}

function recoverTeamThreadsOnStartup() {
  try {
    const studio = getStudioDatabase();
    const stuckThreads = studio.db.prepare(
      "SELECT id, workspace FROM team_threads WHERE display_state = 'running'",
    ).all();
    for (const row of stuckThreads) {
      updateThread(row.id, {
        displayState: 'needs_you',
        internalSubstate: 'interrupted',
        lastError: '上次应用退出时该线程正在运行，已安全暂停，点击即可继续执行。',
      });
    }
    const streamingEvents = studio.db.prepare(
      "SELECT id, content, payload_json FROM team_thread_events WHERE kind = 'agent_turn' AND payload_json LIKE '%\"streaming\":true%'",
    ).all();
    for (const ev of streamingEvents) {
      updateThreadEvent(ev.id, {
        content: ev.content || '上次生成因应用重启而中断。',
        payload: { streaming: false, interrupted: true },
        resolved: true,
      });
    }
    return { recoveredThreads: stuckThreads.length, recoveredEvents: streamingEvents.length };
  } catch {
    return { recoveredThreads: 0, recoveredEvents: 0 };
  }
}

async function shutdownTeamOrchestrator() {
  for (const [eventId, pending] of [...pendingPermissions.entries()]) {
    pendingPermissions.delete(eventId);
    try {
      pending.resolve({ allowed: false, decision: 'deny' });
    } catch {
      // ignore
    }
  }
  const waiting = [];
  for (const entry of activeExecutions.values()) {
    entry.controller.abort();
    if (entry.promise) waiting.push(entry.promise.catch(() => {}));
  }
  await Promise.allSettled(waiting);
  shutdownThreadTerminals();
  await shutdownTeamMcpBridge().catch(() => {});
}

async function waitForTeamExecutionsForTest() {
  while (activeExecutions.size > 0) {
    await Promise.allSettled([...activeExecutions.values()].map((e) => e.promise));
  }
}

module.exports = {
  approveThreadPlan,
  archiveThread,
  buildThreadExecutionPrompt,
  continueOrchestratorRelay,
  createAndStartThread,
  createRaceGroup,
  deleteThreadCascade,
  dispatchThread,
  emitTeamChange,
  inspectRaceGroup,
  onTeamStateChanged,
  postThreadEscalation,
  proposeThreadPlan,
  pumpThreadQueue,
  recoverTeamThreadsOnStartup,
  replyThreadEscalation,
  rerunWorkerFromBlackboard,
  resolveThreadPermission,
  selectRaceWinner,
  sendThreadMessage,
  setSubagentActiveCounterForTest,
  setThreadExecutorForTest,
  shutdownTeamOrchestrator,
  stopThread,
  triggerThreadAutoReview,
  waitForTeamExecutionsForTest,
};
