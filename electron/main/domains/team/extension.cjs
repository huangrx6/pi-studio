const { toolSchema: Type } = require('../tools/index.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getTeamBot, getTeamTask, listTeamBots, listTeamTasks } = require('./team-store.cjs');
const {
  postEscalation,
  postPeerMessage,
  postRoomMessage,
  proposeDagPlan,
} = require('./team-mailbox.cjs');
const { listReviewAnnotations, saveReviewAnnotation } = require('./review-annotations.cjs');
const { emitTeamChange } = require('./team-orchestrator.cjs');

function resolveTeamTaskForConversation(conversationId) {
  const studio = getStudioDatabase();
  const conv = studio.getConversation(String(conversationId));
  const candidates = [String(conversationId), conv?.publicId].filter(Boolean);
  for (const candidate of candidates) {
    const row = studio.db.prepare('SELECT id FROM team_board_tasks WHERE conversation_id = ?').get(candidate);
    if (row?.id) return getTeamTask(row.id);
  }
  return null;
}

function requireTeamTaskContext(api) {
  const task = resolveTeamTaskForConversation(api.conversationId);
  if (!task) {
    throw new Error('当前会话未绑定多智能体团队任务，无法调用团队协作工具');
  }
  const bot = task.assigneeBotId ? getTeamBot(task.assigneeBotId) : null;
  return { task, bot };
}

function textResult(text, details = {}) {
  return {
    output: [{ type: 'text', text }],
    details,
  };
}

function createStudioTeamExtension(durable) {
  const { defineExtension, defineTool } = durable;

  const teamReadContext = defineTool({
    name: 'team_read_context',
    label: '读取团队任务上下文',
    description: '读取当前团队任务需求、验收标准、前置依赖任务摘要与未解决的代码审阅批注。',
    parameters: Type.Object({}),
    replay: 'safe',
    async execute(_args, api) {
      const { task, bot } = requireTeamTaskContext(api);
      const upstream = task.dependsOnIds
        .map((id) => getTeamTask(id))
        .filter(Boolean)
        .map((dep) => ({
          seqNo: dep.seqNo,
          title: dep.title,
          status: dep.status,
          branchName: dep.branchName,
          summary: dep.latestRun?.summary || '',
        }));
      const annotations = listReviewAnnotations('team_task', task.id, { includeResolved: false });
      const peers = listTeamBots().map((b) => ({ id: b.id, name: b.name, roleKind: b.roleKind, title: b.title }));
      const siblingTasks = listTeamTasks(task.workspace, task.roomId ? { roomId: task.roomId } : {})
        .slice(0, 20)
        .map((t) => ({ id: t.id, seqNo: t.seqNo, title: t.title, status: t.status, assigneeBotId: t.assigneeBotId }));
      const payload = {
        task: {
          id: task.id,
          seqNo: task.seqNo,
          title: task.title,
          description: task.description,
          acceptanceCriteria: task.acceptanceCriteria,
          branchName: task.branchName,
          roomId: task.roomId,
        },
        bot: bot ? { id: bot.id, name: bot.name, roleKind: bot.roleKind } : null,
        upstream,
        annotations,
        peers,
        siblingTasks,
      };
      return textResult(JSON.stringify(payload, null, 2), payload);
    },
  });

  const teamPostUpdate = defineTool({
    name: 'team_post_update',
    label: '播报团队里程碑进展',
    description: '向所属项目群聊频道发送一条简洁的里程碑进展更新。',
    parameters: Type.Object({
      message: Type.String({ minLength: 1, maxLength: 2_000, description: '简明进展说明' }),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { task, bot } = requireTeamTaskContext(api);
      if (!task.roomId) {
        return textResult('当前任务未关联群聊频道，进展已仅记录于任务日志。', { posted: false });
      }
      const msg = postRoomMessage(task.roomId, {
        taskId: task.id,
        senderType: 'bot',
        senderBotId: bot?.id || '',
        messageKind: 'chat',
        content: `[#${task.seqNo}] ${String(args.message || '').trim()}`,
      });
      emitTeamChange({ workspace: task.workspace, kind: 'room', id: task.roomId });
      return textResult(`已向群聊频道播报进展（消息 ID: ${msg.id}）。`, { messageId: msg.id });
    },
  });

  const teamMessagePeer = defineTool({
    name: 'team_message_peer',
    label: '向队友发送协作消息',
    description: '向同频道另一名 AI 成员发送定向协作消息对齐接口或方案（透明投影至群聊，单任务上限 6 条防死循环）。',
    parameters: Type.Object({
      targetBotId: Type.String({ minLength: 1, maxLength: 128, description: '目标 AI 成员 ID 或名称' }),
      message: Type.String({ minLength: 1, maxLength: 4_000, description: '要对齐的契约、结论或协作内容' }),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { task, bot } = requireTeamTaskContext(api);
      if (!bot) throw new Error('当前任务未绑定执行成员');
      const allBots = listTeamBots();
      const target = allBots.find((b) => b.id === args.targetBotId)
        || allBots.find((b) => b.name.toLocaleLowerCase() === String(args.targetBotId).trim().toLocaleLowerCase());
      if (!target) throw new Error(`未找到目标 AI 成员：${args.targetBotId}`);
      const res = postPeerMessage({
        taskId: task.id,
        roomId: task.roomId,
        fromBotId: bot.id,
        toBotId: target.id,
        content: args.message,
      });
      emitTeamChange({ workspace: task.workspace, kind: 'room', id: task.roomId });
      if (res.circuitBroken) {
        return textResult(res.reason, { circuitBroken: true });
      }
      return textResult(`已向 ${target.name} 发送协作消息并投影至群聊。`, { messageId: res.message.id });
    },
  });

  const teamAskHuman = defineTool({
    name: 'team_ask_human',
    label: '向人类发起决策求助',
    description: '遇关键架构抉择或阻塞时暂停当前任务，并向指挥台收件箱与群聊发送结构化求助卡片。',
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 2_000, description: '需要人类拍板的具体问题' }),
      options: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 6, description: '推荐快捷选项列表' })),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { task, bot } = requireTeamTaskContext(api);
      const res = postEscalation({
        taskId: task.id,
        roomId: task.roomId,
        botId: bot?.id || '',
        question: args.question,
        options: args.options || [],
      });
      emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
      return textResult('已将求助上报至指挥台收件箱并挂起等待人工回复。', {
        taskId: task.id,
        messageId: res.message?.id || '',
      });
    },
  });

  const teamProposeDag = defineTool({
    name: 'team_propose_dag',
    label: '提交子任务依赖 DAG 草案',
    description: '由团队负责人提交结构化的子任务拆解与依赖关系 DAG，经人类审批后一键创建看板任务并自动并行解锁。',
    parameters: Type.Object({
      summary: Type.String({ minLength: 1, maxLength: 1_000, description: '整体编排思路摘要' }),
      nodes: Type.Array(
        Type.Object({
          key: Type.String({ minLength: 1, maxLength: 64 }),
          title: Type.String({ minLength: 1, maxLength: 180 }),
          description: Type.Optional(Type.String({ maxLength: 4_000 })),
          acceptanceCriteria: Type.Optional(Type.String({ maxLength: 2_000 })),
          priority: Type.Optional(Type.Union([
            Type.Literal('urgent'),
            Type.Literal('high'),
            Type.Literal('medium'),
            Type.Literal('low'),
          ])),
          assigneeName: Type.Optional(Type.String({ maxLength: 100 })),
          assigneeBotId: Type.Optional(Type.String({ maxLength: 128 })),
          dependsOnKeys: Type.Optional(Type.Array(Type.String({ maxLength: 64 }), { maxItems: 16 })),
        }),
        { minItems: 1, maxItems: 24 },
      ),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { task, bot } = requireTeamTaskContext(api);
      if (!task.roomId) throw new Error('提交 DAG 计划需要任务关联一个项目群聊频道');
      const msg = proposeDagPlan({
        roomId: task.roomId,
        taskId: task.id,
        botId: bot?.id || '',
        summary: args.summary,
        nodes: args.nodes,
      });
      emitTeamChange({ workspace: task.workspace, kind: 'room', id: task.roomId });
      return textResult(`已向群聊与指挥台提交含 ${args.nodes.length} 个节点的 DAG 审批卡片。`, {
        messageId: msg.id,
        nodeCount: args.nodes.length,
      });
    },
  });

  const teamSubmitReviewNotes = defineTool({
    name: 'team_submit_review_notes',
    label: '提交代码初审批注',
    description: '写入结构化行级代码审阅批注，供原执行成员精修或人类最终验收参考。',
    parameters: Type.Object({
      notes: Type.Array(
        Type.Object({
          filePath: Type.String({ maxLength: 512 }),
          startLine: Type.Optional(Type.Number({ minimum: 1 })),
          endLine: Type.Optional(Type.Number({ minimum: 1 })),
          severity: Type.Union([
            Type.Literal('must_fix'),
            Type.Literal('suggestion'),
            Type.Literal('question'),
          ]),
          body: Type.String({ minLength: 1, maxLength: 2_000 }),
        }),
        { minItems: 1, maxItems: 32 },
      ),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { task, bot } = requireTeamTaskContext(api);
      const saved = [];
      for (const note of args.notes) {
        saved.push(saveReviewAnnotation({
          scopeKind: 'team_task',
          scopeId: task.id,
          targetKind: 'diff_line',
          filePath: note.filePath,
          side: 'right',
          startLine: note.startLine,
          endLine: note.endLine,
          authorType: 'reviewer_bot',
          authorId: bot?.id || '',
          severity: note.severity,
          body: note.body,
          status: 'submitted',
        }));
      }
      emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
      return textResult(`已提交 ${saved.length} 条行级代码审阅批注。`, { count: saved.length });
    },
  });

  return defineExtension({
    name: 'studio-team',
    tools: [
      teamReadContext,
      teamPostUpdate,
      teamMessagePeer,
      teamAskHuman,
      teamProposeDag,
      teamSubmitReviewNotes,
    ],
  });
}

module.exports = {
  createStudioTeamExtension,
  resolveTeamTaskForConversation,
};
