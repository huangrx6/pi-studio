'use strict';

const { toolSchema: Type } = require('../tools/index.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getTeamBot, listTeamBots } = require('./team-store.cjs');
const {
  appendThreadEvent,
  getBlackboardEntry,
  getThread,
  listBlackboardEntries,
  listChildThreads,
  projectBlackboardForThread,
  readThreadArtifact,
  upsertBlackboardEntry,
  writeThreadArtifact,
} = require('./team-thread-store.cjs');
const {
  emitTeamChange,
  postThreadEscalation,
  proposeThreadPlan,
} = require('./team-thread-orchestrator.cjs');
const { listReviewAnnotations, saveReviewAnnotation } = require('./review-annotations.cjs');

function resolveThreadForConversation(conversationId) {
  const studio = getStudioDatabase();
  const conv = studio.getConversation(String(conversationId));
  const candidates = [String(conversationId), conv?.publicId].filter(Boolean);
  for (const candidate of candidates) {
    const row = studio.db.prepare('SELECT id FROM weave_team_threads WHERE durable_conversation_id = ?').get(candidate);
    if (row?.id) return getThread(row.id);
  }
  return null;
}

function requireThreadContext(api) {
  const thread = resolveThreadForConversation(api.conversationId);
  if (!thread) {
    throw new Error('当前会话未绑定多智能体线程，无法调用团队协作工具');
  }
  const bot = thread.botPresetId ? getTeamBot(thread.botPresetId) : null;
  return { thread, bot };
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
    label: '读取线程最小契约上下文',
    description: '读取当前线程目标、验收标准、共享黑板最小投影切片（Scoped Push）、产物索引与未解决的代码批注。',
    parameters: Type.Object({}),
    replay: 'safe',
    async execute(_args, api) {
      const { thread, bot } = requireThreadContext(api);
      const blackboard = projectBlackboardForThread(thread);
      const annotations = listReviewAnnotations('team_thread', thread.id, { includeResolved: false });
      const children = thread.kind === 'orchestrator'
        ? listChildThreads(thread.id).map((c) => ({
            id: c.id,
            seqNo: c.seqNo,
            title: c.title,
            displayState: c.displayState,
            branchName: c.branchName,
            summary: c.resultEnvelope?.summary || '',
          }))
        : [];
      const presets = listTeamBots().map((b) => ({ id: b.id, name: b.name, roleKind: b.roleKind, engineId: b.engineId }));
      const payload = {
        thread: {
          id: thread.id,
          seqNo: thread.seqNo,
          kind: thread.kind,
          parentThreadId: thread.parentThreadId,
          title: thread.title,
          description: thread.description,
          acceptanceCriteria: thread.acceptanceCriteria,
          branchName: thread.branchName,
          inputKeys: thread.inputKeys,
        },
        bot: bot ? { id: bot.id, name: bot.name, roleKind: bot.roleKind } : null,
        blackboard,
        annotations,
        children,
        presets,
      };
      return textResult(JSON.stringify(payload, null, 2), payload);
    },
  });

  const teamPublishResult = defineTool({
    name: 'team_publish_result',
    label: '写入共享黑板交接包',
    description: '向统筹线程共享黑板写入精简 Result Envelope（1 句话摘要 + 精准结构化字段 + 可选产物与代码引用），实现零污染跨线程交接。',
    parameters: Type.Object({
      key: Type.String({ minLength: 1, maxLength: 80, description: '黑板条目键名，如 order / api_contract' }),
      summary: Type.String({ minLength: 1, maxLength: 1_000, description: '一句话精确摘要' }),
      data: Type.Optional(Type.Object({}, { additionalProperties: true, description: '精准结构化字段（<=128KB）' })),
      artifactFilename: Type.Optional(Type.String({ description: '可选：同时写入 artifacts/ 的原始产物文件名' })),
      artifactContent: Type.Optional(Type.String({ description: '可选：写入 artifacts/ 的原始产物正文' })),
      artifactDesc: Type.Optional(Type.String({ description: '可选：产物说明' })),
      artifacts: Type.Optional(Type.Array(Type.Object({
        ref: Type.String(),
        kind: Type.Optional(Type.String()),
        desc: Type.Optional(Type.String()),
      }))),
      codeRef: Type.Optional(Type.Object({
        branch: Type.Optional(Type.String()),
        commit: Type.Optional(Type.String()),
        contractFiles: Type.Optional(Type.Array(Type.String())),
      })),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread } = requireThreadContext(api);
      const rootId = thread.parentThreadId || thread.id;
      const artifacts = Array.isArray(args.artifacts) ? [...args.artifacts] : [];
      if (args.artifactFilename && args.artifactContent !== undefined) {
        const written = writeThreadArtifact(thread.workspace, rootId, args.artifactFilename, args.artifactContent);
        artifacts.push({
          ref: written.ref,
          kind: args.artifactFilename.endsWith('.json') ? 'json' : 'file',
          desc: args.artifactDesc || args.artifactFilename,
        });
      }
      const entry = upsertBlackboardEntry(rootId, {
        key: args.key,
        producerThreadId: thread.id,
        summary: args.summary,
        data: args.data || {},
        artifacts,
        codeRef: args.codeRef || (thread.branchName ? { branch: thread.branchName, contractFiles: [] } : {}),
      });
      emitTeamChange({ workspace: thread.workspace, kind: 'blackboard', id: rootId });
      return textResult(`已向共享黑板写入交接包 \`${entry.key}\`（${artifacts.length} 个产物引用）。`, entry);
    },
  });

  const teamReadBlackboard = defineTool({
    name: 'team_read_blackboard',
    label: '按需拉取共享黑板或产物',
    description: 'Pull-on-Demand：按 key 读取共享黑板完整条目，或按 ref 读取 .weave/threads/<rootId>/artifacts/（开发模式 .weave-dev/）下的原始产物。',
    parameters: Type.Object({
      key: Type.Optional(Type.String({ description: '可选：指定黑板条目键名；留空返回全部键索引' })),
      artifactRef: Type.Optional(Type.String({ description: '可选：要按需读取的产物相对路径' })),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread } = requireThreadContext(api);
      const rootId = thread.parentThreadId || thread.id;
      if (args.artifactRef) {
        const file = readThreadArtifact(thread.workspace, rootId, args.artifactRef);
        return textResult(file.content, file);
      }
      if (args.key) {
        const entry = getBlackboardEntry(rootId, args.key);
        if (!entry) return textResult(`未找到黑板条目：${args.key}`, { found: false });
        return textResult(JSON.stringify(entry, null, 2), entry);
      }
      const list = listBlackboardEntries(rootId).map((e) => ({
        key: e.key,
        summary: e.summary,
        artifacts: e.artifacts,
        codeRef: e.codeRef,
        updatedAt: e.updatedAt,
      }));
      return textResult(JSON.stringify(list, null, 2), { entries: list });
    },
  });

  const teamProposePlan = defineTool({
    name: 'team_propose_plan',
    label: '提交结构化子线程拆解计划',
    description: '将复杂需求拆解为带依赖关系与最小黑板输入键（inputKeys）的子线程 DAG 计划卡，供人类一键审批派发。',
    parameters: Type.Object({
      summary: Type.String({ minLength: 1, maxLength: 1_000 }),
      nodes: Type.Array(Type.Object({
        key: Type.String({ minLength: 1, maxLength: 64 }),
        title: Type.String({ minLength: 1, maxLength: 160 }),
        description: Type.Optional(Type.String({ maxLength: 8_000 })),
        acceptanceCriteria: Type.Optional(Type.String({ maxLength: 4_000 })),
        engineId: Type.Optional(Type.String()),
        botPresetId: Type.Optional(Type.String()),
        assigneeName: Type.Optional(Type.String()),
        isolation: Type.Optional(Type.String()),
        dependsOnKeys: Type.Optional(Type.Array(Type.String())),
        inputKeys: Type.Optional(Type.Array(Type.String())),
      }), { minItems: 1, maxItems: 24 }),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread } = requireThreadContext(api);
      const ev = proposeThreadPlan(thread.id, {
        summary: args.summary,
        nodes: args.nodes,
      });
      return textResult(`已提交含 ${args.nodes.length} 条子线程的拆解计划审批卡（ID: ${ev.id}），等待人类批准。`, { eventId: ev.id });
    },
  });

  const teamAskHuman = defineTool({
    name: 'team_ask_human',
    label: '挂起并请求人类决策',
    description: '遇关键架构抉择或阻塞时暂停当前线程并冒泡至全局待处理收件箱等待人类回复。',
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 2_000 }),
      options: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 6 })),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread } = requireThreadContext(api);
      const ev = postThreadEscalation(thread.id, {
        question: args.question,
        options: args.options || [],
      });
      return textResult(`已向收件箱发起求助并挂起等待人工回复（ID: ${ev.id}）。`, { eventId: ev.id });
    },
  });

  const teamAskPeer = defineTool({
    name: 'team_ask_peer',
    label: '点对点窄问答',
    description: '当共享黑板和产物仍缺某项细节时，向指定上游或兄弟线程记录一条点对点窄问题（绝不广播）。',
    parameters: Type.Object({
      targetThreadId: Type.String({ minLength: 1, maxLength: 128 }),
      question: Type.String({ minLength: 1, maxLength: 2_000 }),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread } = requireThreadContext(api);
      const target = getThread(args.targetThreadId);
      if (!target || target.workspace !== thread.workspace) {
        throw new Error('目标线程不存在或不属于同一项目');
      }
      const ev = appendThreadEvent(target.id, {
        kind: 'system_notice',
        content: `[来自线程 #${thread.seqNo}「${thread.title}」的窄问答] ${String(args.question).trim()}`,
        payload: { fromThreadId: thread.id, kind: 'peer_question' },
        resolved: false,
      });
      emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: target.id });
      return textResult(`已向线程 #${target.seqNo} 发送点对点窄问题（事件 ID: ${ev.id}）。`, { eventId: ev.id });
    },
  });

  const teamSubmitReviewNotes = defineTool({
    name: 'team_submit_review_notes',
    label: '写入行级代码审阅批注',
    description: '为当前线程的代码变更写入行级审阅批注。',
    parameters: Type.Object({
      notes: Type.Array(Type.Object({
        filePath: Type.String(),
        startLine: Type.Optional(Type.Number()),
        endLine: Type.Optional(Type.Number()),
        severity: Type.String(),
        body: Type.String(),
      }), { minItems: 1, maxItems: 32 }),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread, bot } = requireThreadContext(api);
      const notes = Array.isArray(args.notes) ? args.notes : [];
      for (const note of notes) {
        saveReviewAnnotation({
          scopeKind: 'team_thread',
          scopeId: thread.id,
          targetKind: 'diff_line',
          filePath: note.filePath || '',
          side: 'right',
          startLine: note.startLine,
          endLine: note.endLine,
          authorType: 'reviewer_bot',
          authorId: bot?.id || '',
          severity: note.severity || 'suggestion',
          body: note.body || '',
          status: 'submitted',
        });
      }
      emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
      return textResult(`已写入 ${notes.length} 条行级代码审阅批注。`, { count: notes.length });
    },
  });

  return defineExtension({
    id: 'builtin:studio-team',
    name: 'studio-team',
    tools: [
      teamReadContext,
      teamPublishResult,
      teamReadBlackboard,
      teamProposePlan,
      teamAskHuman,
      teamAskPeer,
      teamSubmitReviewNotes,
    ],
  });
}

module.exports = {
  createStudioTeamExtension,
  resolveThreadForConversation,
};
