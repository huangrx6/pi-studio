const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  createTeamTask,
  getTeamBot,
  getTeamTask,
  listTeamBots,
  setTeamTaskDependencies,
  updateTeamTask,
} = require('./team-store.cjs');

const MAX_PEER_MESSAGES_PER_TASK = 6;
const MAX_AUTO_REVIEW_ROUNDS = 2;

const SENDER_TYPES = new Set(['human', 'bot', 'system']);
const MESSAGE_KINDS = new Set([
  'chat',
  'task_card',
  'plan_approval',
  'escalation',
  'review_ready',
  'peer_handoff',
  'merge_receipt',
]);

function parseJson(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function mapMessageRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    roomId: row.room_id,
    taskId: row.task_id || '',
    senderType: row.sender_type,
    senderBotId: row.sender_bot_id || '',
    targetBotId: row.target_bot_id || '',
    messageKind: row.message_kind || 'chat',
    content: row.content || '',
    payload: parseJson(row.payload_json, {}),
    resolved: Boolean(row.resolved),
    createdAt: Number(row.created_at || 0),
  };
}

function requireRoom(studio, roomId) {
  if (typeof roomId !== 'string' || !roomId.trim()) throw new Error('请选择群聊频道');
  const room = studio.db.prepare('SELECT * FROM team_rooms WHERE id = ?').get(roomId);
  if (!room) throw new Error('群聊频道不存在');
  return room;
}

function listRoomMessages(roomId, { limit = 120 } = {}) {
  const studio = getStudioDatabase();
  requireRoom(studio, roomId);
  const clamped = Math.max(1, Math.min(500, Math.floor(Number(limit) || 120)));
  const rows = studio.db.prepare(`
    SELECT * FROM (
      SELECT *, rowid AS _ord FROM team_room_messages
      WHERE room_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    ) ORDER BY created_at ASC, _ord ASC
  `).all(roomId, clamped);
  return rows.map(mapMessageRow);
}

function getRoomMessage(messageId) {
  if (typeof messageId !== 'string' || !messageId) return null;
  const studio = getStudioDatabase();
  return mapMessageRow(studio.db.prepare('SELECT * FROM team_room_messages WHERE id = ?').get(messageId));
}

function postRoomMessage(roomId, input = {}) {
  const studio = getStudioDatabase();
  const room = requireRoom(studio, roomId);
  const senderType = SENDER_TYPES.has(input.senderType) ? input.senderType : 'human';
  const messageKind = MESSAGE_KINDS.has(input.messageKind) ? input.messageKind : 'chat';
  const content = String(input.content ?? '').trim().slice(0, 16_000);
  if (!content && messageKind === 'chat') {
    throw new Error('消息内容不能为空');
  }
  const id = randomUUID();
  const now = Date.now();
  studio.db.prepare(`
    INSERT INTO team_room_messages(
      id, room_id, task_id, sender_type, sender_bot_id, target_bot_id,
      message_kind, content, payload_json, resolved, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    room.id,
    input.taskId || null,
    senderType,
    input.senderBotId || null,
    input.targetBotId || null,
    messageKind,
    content,
    JSON.stringify(input.payload || {}),
    input.resolved ? 1 : 0,
    now,
  );
  return getRoomMessage(id);
}

function countTaskPeerMessages(taskId) {
  if (!taskId) return 0;
  const studio = getStudioDatabase();
  const row = studio.db.prepare(
    "SELECT COUNT(*) AS count FROM team_room_messages WHERE task_id = ? AND message_kind = 'peer_handoff'",
  ).get(taskId);
  return Number(row?.count || 0);
}

function postPeerMessage({ taskId = '', roomId = '', fromBotId, toBotId, content }) {
  const text = String(content || '').trim();
  if (!text) throw new Error('跨成员协作消息不能为空');
  const fromBot = getTeamBot(fromBotId);
  const toBot = getTeamBot(toBotId);
  if (!fromBot) throw new Error('发送方 AI 成员不存在');
  if (!toBot) throw new Error('目标 AI 成员不存在');

  const task = taskId ? getTeamTask(taskId) : null;
  const effectiveRoomId = roomId || task?.roomId || '';
  if (!effectiveRoomId) throw new Error('跨成员协作消息需要关联一个项目群聊频道');

  if (task) {
    const existingCount = countTaskPeerMessages(task.id);
    if (existingCount >= MAX_PEER_MESSAGES_PER_TASK) {
      const reason = `跨 Bot 协作消息已达上限（${MAX_PEER_MESSAGES_PER_TASK} 条），已触发防死循环熔断并上报人工介入`;
      updateTeamTask(task.id, { status: 'blocked', lastError: reason });
      const escalation = postRoomMessage(effectiveRoomId, {
        taskId: task.id,
        senderType: 'system',
        senderBotId: fromBot.id,
        messageKind: 'escalation',
        content: reason,
        payload: {
          reason: 'peer_loop_circuit_breaker',
          limit: MAX_PEER_MESSAGES_PER_TASK,
          options: ['继续当前方案并直接交付', '停止任务并由我人工调整'],
        },
        resolved: false,
      });
      return { ok: false, circuitBroken: true, reason, escalation };
    }
  }

  const message = postRoomMessage(effectiveRoomId, {
    taskId: task?.id || '',
    senderType: 'bot',
    senderBotId: fromBot.id,
    targetBotId: toBot.id,
    messageKind: 'peer_handoff',
    content: text,
    payload: {
      fromName: fromBot.name,
      toName: toBot.name,
    },
  });
  return { ok: true, circuitBroken: false, message };
}

function postEscalation({ taskId = '', roomId = '', botId = '', question, options = [] }) {
  const cleanQuestion = String(question || '').trim();
  if (!cleanQuestion) throw new Error('求助问题不能为空');
  const task = taskId ? getTeamTask(taskId) : null;
  const effectiveRoomId = roomId || task?.roomId || '';
  const cleanOptions = Array.isArray(options)
    ? options.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 6)
    : [];

  let updatedTask = task;
  if (task) {
    updatedTask = updateTeamTask(task.id, {
      status: 'blocked',
      lastError: cleanQuestion,
    });
  }

  let message = null;
  if (effectiveRoomId) {
    message = postRoomMessage(effectiveRoomId, {
      taskId: task?.id || '',
      senderType: botId ? 'bot' : 'system',
      senderBotId: botId || '',
      messageKind: 'escalation',
      content: cleanQuestion,
      payload: { options: cleanOptions },
      resolved: false,
    });
  }
  return { task: updatedTask, message };
}

function validateDagProposalNodes(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > 24) {
    throw new Error('DAG 计划需包含 1 至 24 个子任务节点');
  }
  const normalized = [];
  const keySet = new Set();
  for (let index = 0; index < nodes.length; index += 1) {
    const raw = nodes[index] || {};
    const key = String(raw.key || `step-${index + 1}`).trim();
    const title = String(raw.title || '').trim();
    if (!title) throw new Error(`第 ${index + 1} 个任务节点缺少标题`);
    if (keySet.has(key)) throw new Error(`DAG 节点键重复：${key}`);
    keySet.add(key);
    normalized.push({
      key,
      title: title.slice(0, 180),
      description: String(raw.description || '').trim().slice(0, 8_000),
      acceptanceCriteria: String(raw.acceptanceCriteria || '').trim().slice(0, 4_000),
      priority: ['urgent', 'high', 'medium', 'low'].includes(raw.priority) ? raw.priority : 'medium',
      assigneeBotId: typeof raw.assigneeBotId === 'string' ? raw.assigneeBotId.trim() : '',
      assigneeName: typeof raw.assigneeName === 'string' ? raw.assigneeName.trim() : '',
      reviewerBotId: typeof raw.reviewerBotId === 'string' ? raw.reviewerBotId.trim() : '',
      dependsOnKeys: Array.isArray(raw.dependsOnKeys)
        ? [...new Set(raw.dependsOnKeys.map((k) => String(k || '').trim()).filter(Boolean))]
        : [],
    });
  }
  // Verify referenced keys exist and graph is acyclic.
  const adj = new Map();
  for (const node of normalized) {
    for (const depKey of node.dependsOnKeys) {
      if (!keySet.has(depKey)) throw new Error(`节点「${node.title}」引用了不存在的前置键：${depKey}`);
      if (depKey === node.key) throw new Error(`节点「${node.title}」不能依赖自身`);
    }
    adj.set(node.key, node.dependsOnKeys);
  }
  const state = new Map(); // 0/undef=unvisited, 1=visiting, 2=visited
  const dfs = (k) => {
    const cur = state.get(k) || 0;
    if (cur === 1) throw new Error('DAG 计划包含循环依赖，请修正后再提交');
    if (cur === 2) return;
    state.set(k, 1);
    for (const next of adj.get(k) || []) dfs(next);
    state.set(k, 2);
  };
  for (const k of keySet) dfs(k);
  return normalized;
}

function proposeDagPlan({ roomId, botId = '', summary = '', nodes = [] }) {
  const studio = getStudioDatabase();
  requireRoom(studio, roomId);
  const cleanNodes = validateDagProposalNodes(nodes);
  const text = String(summary || '').trim() || `已拆解为 ${cleanNodes.length} 个协同子任务，请审批后启动执行`;
  return postRoomMessage(roomId, {
    senderType: botId ? 'bot' : 'system',
    senderBotId: botId || '',
    messageKind: 'plan_approval',
    content: text,
    payload: {
      summary: text,
      nodes: cleanNodes,
      createdTaskIds: [],
    },
    resolved: false,
  });
}

function approveDagPlan(messageId, { nodesOverride, autoDispatch } = {}, { dispatchTask } = {}) {
  let effectiveAutoDispatch = autoDispatch;
  if (effectiveAutoDispatch === undefined) {
    try {
      const { getTeamSettings } = require('./team-store.cjs');
      effectiveAutoDispatch = getTeamSettings().autoDispatchDag !== false;
    } catch {
      effectiveAutoDispatch = true;
    }
  }
  const studio = getStudioDatabase();
  const msg = getRoomMessage(messageId);
  if (!msg || msg.messageKind !== 'plan_approval') {
    throw new Error('未找到待审批的 DAG 计划卡片');
  }
  if (msg.resolved) {
    throw new Error('该 DAG 计划已经审批通过');
  }
  const room = requireRoom(studio, msg.roomId);
  const nodes = validateDagProposalNodes(nodesOverride || msg.payload?.nodes || []);
  const allBots = listTeamBots();
  const botById = new Map(allBots.map((b) => [b.id, b]));
  const botByName = new Map(allBots.map((b) => [b.name.toLocaleLowerCase(), b]));

  const createdByKey = new Map();
  const createdTasks = [];

  const defaultReviewer = allBots.find((b) => b.roleKind === 'reviewer')
    || allBots.find((b) => b.roleKind === 'lead')
    || null;

  for (const node of nodes) {
    const assignee = (node.assigneeBotId && botById.get(node.assigneeBotId))
      || (node.assigneeName && botByName.get(node.assigneeName.toLocaleLowerCase()))
      || null;
    const explicitReviewer = node.reviewerBotId && botById.get(node.reviewerBotId) ? node.reviewerBotId : '';
    const autoReviewer = !explicitReviewer && defaultReviewer && defaultReviewer.id !== assignee?.id
      ? defaultReviewer.id
      : '';
    const task = createTeamTask(room.workspace, {
      title: node.title,
      description: node.description,
      acceptanceCriteria: node.acceptanceCriteria,
      priority: node.priority,
      assigneeBotId: assignee?.id || undefined,
      reviewerBotId: explicitReviewer || autoReviewer || undefined,
      roomId: room.id,
      status: 'backlog',
    });
    createdByKey.set(node.key, task);
    createdTasks.push({ node, task });
  }

  for (const { node, task } of createdTasks) {
    if (!node.dependsOnKeys.length) continue;
    const depIds = node.dependsOnKeys
      .map((depKey) => createdByKey.get(depKey)?.id)
      .filter(Boolean);
    if (depIds.length) setTeamTaskDependencies(task.id, depIds);
  }

  const createdIds = createdTasks.map(({ task }) => task.id);
  const nextPayload = {
    ...msg.payload,
    nodes,
    createdTaskIds: createdIds,
    approvedAt: Date.now(),
  };
  studio.db.prepare('UPDATE team_room_messages SET resolved = 1, payload_json = ? WHERE id = ?')
    .run(JSON.stringify(nextPayload), msg.id);

  postRoomMessage(room.id, {
    senderType: 'system',
    messageKind: 'task_card',
    content: `已批准 DAG 计划并创建 ${createdTasks.length} 个任务：${createdTasks.map(({ task }) => `#${task.seqNo} ${task.title}`).join(' · ')}`,
    payload: { createdTaskIds: createdIds },
    resolved: true,
  });

  if (effectiveAutoDispatch && typeof dispatchTask === 'function') {
    for (const { task } of createdTasks) {
      const fresh = getTeamTask(task.id);
      if (fresh?.assigneeBotId) {
        try {
          dispatchTask(fresh.id);
        } catch {
          // Keep created task in backlog/queued if dispatch cannot start yet.
        }
      }
    }
  }

  return {
    message: getRoomMessage(msg.id),
    tasks: createdIds.map((id) => getTeamTask(id)).filter(Boolean),
  };
}

function replyEscalationMessage(messageId, { reply, resume = true } = {}, { dispatchTask } = {}) {
  const text = String(reply || '').trim();
  if (!text) throw new Error('请输入决策回复内容');
  const studio = getStudioDatabase();
  const msg = getRoomMessage(messageId);
  if (!msg || msg.messageKind !== 'escalation') {
    throw new Error('未找到对应的遇阻求助消息');
  }

  const nextPayload = {
    ...msg.payload,
    reply: text,
    repliedAt: Date.now(),
  };
  studio.db.prepare('UPDATE team_room_messages SET resolved = 1, payload_json = ? WHERE id = ?')
    .run(JSON.stringify(nextPayload), msg.id);

  const replyMessage = postRoomMessage(msg.roomId, {
    taskId: msg.taskId || '',
    senderType: 'human',
    messageKind: 'chat',
    content: `回复求助：${text}`,
    payload: { replyToMessageId: msg.id },
  });

  let task = msg.taskId ? getTeamTask(msg.taskId) : null;
  if (task && resume && typeof dispatchTask === 'function' && task.assigneeBotId) {
    task = dispatchTask(task.id, {
      extraNote: `[人工决策回复]\n问题：${msg.content}\n决定：${text}`,
      trigger: 'manual_steer',
    });
  } else if (task && task.status === 'blocked') {
    task = updateTeamTask(task.id, { lastError: '' });
  }

  return {
    escalation: getRoomMessage(msg.id),
    replyMessage,
    task,
  };
}

function promoteMessageToTask(messageId, overrides = {}) {
  const studio = getStudioDatabase();
  const msg = getRoomMessage(messageId);
  if (!msg) throw new Error('消息不存在');
  const room = requireRoom(studio, msg.roomId);
  const firstLine = msg.content.split(/\r?\n/)[0]?.trim() || '来自群聊的任务';
  const task = createTeamTask(room.workspace, {
    title: overrides.title || firstLine.slice(0, 120),
    description: overrides.description ?? msg.content,
    priority: overrides.priority || 'medium',
    assigneeBotId: overrides.assigneeBotId || msg.targetBotId || msg.senderBotId || undefined,
    roomId: room.id,
  });
  postRoomMessage(room.id, {
    taskId: task.id,
    senderType: 'system',
    messageKind: 'task_card',
    content: `已将消息转为看板任务 #${task.seqNo}：${task.title}`,
    payload: { seqNo: task.seqNo, title: task.title, status: task.status },
    resolved: true,
  });
  return { task };
}

function updateRoomMessage(messageId, { content, payload, resolved } = {}) {
  const studio = getStudioDatabase();
  const current = getRoomMessage(messageId);
  if (!current) return null;
  const nextContent = content !== undefined ? String(content) : current.content;
  const nextPayload = payload !== undefined
    ? { ...(current.payload || {}), ...(payload && typeof payload === 'object' ? payload : {}) }
    : current.payload;
  const nextResolved = resolved !== undefined ? (resolved ? 1 : 0) : (current.resolved ? 1 : 0);
  studio.db.prepare(
    'UPDATE team_room_messages SET content = ?, payload_json = ?, resolved = ? WHERE id = ?',
  ).run(nextContent, JSON.stringify(nextPayload || {}), nextResolved, messageId);
  return getRoomMessage(messageId);
}

function extractMentionedBots(content, roomBots) {
  const lower = String(content || '').toLowerCase();
  if (/(?:^|\s)@(?:all|所有人)(?=\s|$|[，。！？,.!?:：])/.test(lower)) {
    return [...roomBots];
  }
  const ordered = [...roomBots].sort((a, b) => String(b.name || '').length - String(a.name || '').length);
  const matched = [];
  let masked = lower;
  for (const bot of ordered) {
    const token = `@${String(bot.name || '').trim().toLowerCase()}`;
    if (token.length <= 1) continue;
    const pos = masked.indexOf(token);
    if (pos !== -1) {
      matched.push({ bot, pos });
      masked = masked.split(token).join(' '.repeat(token.length));
    }
  }
  // Preserve the exact mention order written by the user so `@A 先...后 @B ...` stays ordered.
  matched.sort((a, b) => a.pos - b.pos);
  return matched.map((item) => item.bot);
}

function isSequentialMentionPipeline(content, targets) {
  if (!Array.isArray(targets) || targets.length < 2) return false;
  const text = String(content || '');
  if (/(?:^|\s)@(?:all|所有人)(?=\s|$|[，。！？,.!?:：])/i.test(text)) return false;
  // Detect explicit handoff / staged ordering cues like `先...后`, `再`, `然后`, `接着`, `随后`, `完成后`, `->`, `→`, `then`.
  return /(?:先[\s\S]{1,160}(?:后|再|然后|接着|随后|完成后)|完成后[\s\S]{0,40}@|(?:->|→)\s*@|\bthen\s+@)/i.test(text);
}

function sendHumanRoomMessage(
  roomId,
  { content, mentionBotIds = [], createTask = false } = {},
  { dispatchTask, triggerChatReplies } = {},
) {
  const studio = getStudioDatabase();
  const room = requireRoom(studio, roomId);
  const text = String(content || '').trim();
  if (!text) throw new Error('请输入消息内容');

  const memberIds = studio.db.prepare(
    'SELECT bot_id FROM team_room_bots WHERE room_id = ? ORDER BY position ASC',
  ).all(room.id).map((row) => row.bot_id);
  const allBots = listTeamBots();
  const memberSet = new Set(memberIds);
  const joinedBots = memberIds.length
    ? memberIds.map((id) => allBots.find((b) => b.id === id)).filter(Boolean)
    : [];
  const roomBots = joinedBots.length ? joinedBots : allBots;

  const explicitMentions = mentionBotIds
    .map((id) => allBots.find((b) => b.id === id))
    .filter(Boolean);
  const textMentions = extractMentionedBots(text, roomBots);
  const targets = [...new Map([...explicitMentions, ...textMentions].map((b) => [b.id, b])).values()];

  const message = postRoomMessage(room.id, {
    senderType: 'human',
    targetBotId: targets[0]?.id || '',
    messageKind: 'chat',
    content: text,
    payload: { mentionBotIds: targets.map((b) => b.id) },
  });

  const isPlanCommand = /^\/plan\s+/i.test(text);
  const isTaskCommand = /^\/task\s+/i.test(text);
  const createdTasks = [];

  if (createTask || isPlanCommand || isTaskCommand) {
    const cleanBody = text.replace(/^\/(?:plan|task)\s+/i, '').trim() || text;
    const leadBot = room.lead_bot_id
      ? allBots.find((b) => b.id === room.lead_bot_id)
      : roomBots.find((b) => b.roleKind === 'lead');
    const assignedTargets = isPlanCommand
      ? [leadBot || targets[0] || roomBots[0]].filter(Boolean)
      : (targets.length ? targets : [leadBot || roomBots[0]].filter(Boolean));

    const reviewerCandidate = roomBots.find((b) => b.roleKind === 'reviewer')
      || roomBots.find((b) => b.roleKind === 'lead')
      || allBots.find((b) => b.roleKind === 'reviewer')
      || null;

    for (const bot of assignedTargets) {
      const titleLine = cleanBody.replace(new RegExp(`@${bot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gi'), '').trim().split(/\r?\n/)[0] || cleanBody;
      const autoReviewerId = !isPlanCommand && reviewerCandidate && reviewerCandidate.id !== bot.id
        ? reviewerCandidate.id
        : undefined;
      const task = createTeamTask(room.workspace, {
        title: titleLine.slice(0, 120) || '群聊分派任务',
        description: isPlanCommand
          ? `${cleanBody}\n\n[编排提示] 请仅做只读代码调研，不要直接修改代码文件；分析完毕后使用 team_propose_dag 工具向当前频道提交结构化子任务依赖图供人类审批。`
          : cleanBody,
        assigneeBotId: bot.id,
        reviewerBotId: autoReviewerId,
        roomId: room.id,
        requirePlanApproval: isPlanCommand,
      });
      postRoomMessage(room.id, {
        taskId: task.id,
        senderType: 'system',
        senderBotId: bot.id,
        messageKind: 'task_card',
        content: `已分派 #${task.seqNo} 给 ${bot.name}：${task.title}`,
        payload: { seqNo: task.seqNo, title: task.title, assigneeName: bot.name },
        resolved: true,
      });
      if (typeof dispatchTask === 'function') {
        try {
          dispatchTask(task.id);
        } catch {
          // Leave queued/backlog on capacity or missing prerequisites.
        }
      }
      createdTasks.push(getTeamTask(task.id) || task);
    }
  } else if (typeof triggerChatReplies === 'function') {
    const leadInRoom = room.lead_bot_id && memberSet.has(room.lead_bot_id)
      ? joinedBots.find((b) => b.id === room.lead_bot_id)
      : joinedBots.find((b) => b.roleKind === 'lead');
    const replyTargets = targets.length > 0
      ? targets.slice(0, 3)
      : (joinedBots.length > 0 ? [leadInRoom || joinedBots[0]].filter(Boolean) : []);
    if (replyTargets.length > 0) {
      const sequential = isSequentialMentionPipeline(text, replyTargets);
      triggerChatReplies({
        room: {
          id: room.id,
          workspace: room.workspace,
          name: room.name || '群聊频道',
          leadBotId: room.lead_bot_id || '',
        },
        message,
        targets: sequential ? [replyTargets[0]] : replyTargets,
        pipelineTargets: sequential ? replyTargets.slice(1) : [],
        roomBots: joinedBots.length ? joinedBots : targets,
      });
    }
  }

  return { message, createdTasks };
}

module.exports = {
  MAX_AUTO_REVIEW_ROUNDS,
  MAX_PEER_MESSAGES_PER_TASK,
  approveDagPlan,
  countTaskPeerMessages,
  extractMentionedBots,
  getRoomMessage,
  listRoomMessages,
  postEscalation,
  postPeerMessage,
  postRoomMessage,
  promoteMessageToTask,
  proposeDagPlan,
  replyEscalationMessage,
  sendHumanRoomMessage,
  updateRoomMessage,
};
