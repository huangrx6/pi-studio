'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { getTeamBot, listTeamBots } = require('../team-store.cjs');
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
} = require('../team-thread-store.cjs');
const { listReviewAnnotations, saveReviewAnnotation } = require('../review-annotations.cjs');

/**
 * Loopback-only MCP JSON-RPC bridge exposing Weave v2.0's zero-pollution
 * thread collaboration & Shared Blackboard tools (`team_*`) to any external CLI
 * agent with per-execution random Bearer tokens.
 */

const TEAM_BRIDGE_TOOLS = Object.freeze([
  {
    name: 'team_read_context',
    description: '读取当前线程目标、验收标准、共享黑板最小投影切片（Scoped Push）、产物索引与未解决的代码批注。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'team_publish_result',
    description: '向统筹线程共享黑板写入精简 Result Envelope（1 句话摘要 + 结构化字段 + 可选产物与代码引用），实现零污染跨线程交接。',
    inputSchema: {
      type: 'object',
      required: ['key', 'summary'],
      properties: {
        key: { type: 'string', minLength: 1, maxLength: 80 },
        summary: { type: 'string', minLength: 1, maxLength: 1_000 },
        data: { type: 'object', additionalProperties: true },
        artifactFilename: { type: 'string' },
        artifactContent: { type: 'string' },
        artifactDesc: { type: 'string' },
        artifacts: {
          type: 'array',
          items: {
            type: 'object',
            required: ['ref'],
            properties: {
              ref: { type: 'string' },
              kind: { type: 'string' },
              desc: { type: 'string' },
            },
          },
        },
        codeRef: {
          type: 'object',
          properties: {
            branch: { type: 'string' },
            commit: { type: 'string' },
            contractFiles: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
  {
    name: 'team_read_blackboard',
    description: '按需拉取（Pull-on-Demand）：按 key 读取共享黑板完整条目，或按 artifactRef 读取 .weave/threads/<rootId>/artifacts/（开发模式 .weave-dev/）原始产物。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        artifactRef: { type: 'string' },
      },
    },
  },
  {
    name: 'team_propose_plan',
    description: '提交结构化子线程拆解与依赖关系 DAG（含 inputKeys），经人类审批后一键创建并自动并行解锁。',
    inputSchema: {
      type: 'object',
      required: ['summary', 'nodes'],
      properties: {
        summary: { type: 'string', minLength: 1, maxLength: 1_000 },
        nodes: {
          type: 'array',
          minItems: 1,
          maxItems: 24,
          items: {
            type: 'object',
            required: ['key', 'title'],
            properties: {
              key: { type: 'string' },
              title: { type: 'string' },
              description: { type: 'string' },
              acceptanceCriteria: { type: 'string' },
              engineId: { type: 'string' },
              botPresetId: { type: 'string' },
              assigneeName: { type: 'string' },
              isolation: { type: 'string' },
              dependsOnKeys: { type: 'array', items: { type: 'string' } },
              inputKeys: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    },
  },
  {
    name: 'team_ask_human',
    description: '遇关键架构抉择或阻塞时暂停当前线程并向待处理收件箱发送结构化求助卡片。',
    inputSchema: {
      type: 'object',
      required: ['question'],
      properties: {
        question: { type: 'string', minLength: 1, maxLength: 2_000 },
        options: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 6 },
      },
    },
  },
  {
    name: 'team_ask_peer',
    description: '向指定上游/兄弟线程发起点对点窄问答（绝不广播）。',
    inputSchema: {
      type: 'object',
      required: ['targetThreadId', 'question'],
      properties: {
        targetThreadId: { type: 'string', minLength: 1, maxLength: 128 },
        question: { type: 'string', minLength: 1, maxLength: 2_000 },
      },
    },
  },
  {
    name: 'team_submit_review_notes',
    description: '写入结构化行级代码审阅批注，供原线程精修或人类验收参考。',
    inputSchema: {
      type: 'object',
      required: ['notes'],
      properties: {
        notes: {
          type: 'array',
          minItems: 1,
          maxItems: 32,
          items: {
            type: 'object',
            required: ['filePath', 'severity', 'body'],
            properties: {
              filePath: { type: 'string' },
              startLine: { type: 'number' },
              endLine: { type: 'number' },
              severity: { type: 'string' },
              body: { type: 'string' },
            },
          },
        },
      },
    },
  },
]);

let server = null;
let serverUrl = '';
let startingPromise = null;
const tokenGrants = new Map(); // token -> { taskId (threadId), botId, onChange }

function executeTeamBridgeTool(toolName, args = {}, grant) {
  const thread = getThread(grant.taskId);
  if (!thread) throw new Error('线程不存在或已删除');
  const bot = grant.botId ? getTeamBot(grant.botId) : (thread.botPresetId ? getTeamBot(thread.botPresetId) : null);
  const rootId = thread.parentThreadId || thread.id;
  const notify = (payload) => {
    try {
      grant.onChange?.(payload);
    } catch {
      // ignore listener errors
    }
  };

  if (toolName === 'team_read_context') {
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
    const presets = listTeamBots().map((b) => ({
      id: b.id,
      name: b.name,
      roleKind: b.roleKind,
      title: b.title,
      engineId: b.engineId,
    }));
    return JSON.stringify({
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
      bot: bot ? { id: bot.id, name: bot.name, roleKind: bot.roleKind, engineId: bot.engineId } : null,
      blackboard,
      annotations,
      children,
      presets,
    }, null, 2);
  }

  if (toolName === 'team_publish_result') {
    const artifacts = Array.isArray(args.artifacts) ? [...args.artifacts] : [];
    if (args.artifactFilename && args.artifactContent !== undefined) {
      const written = writeThreadArtifact(thread.workspace, rootId, args.artifactFilename, args.artifactContent);
      artifacts.push({
        ref: written.ref,
        kind: String(args.artifactFilename).endsWith('.json') ? 'json' : 'file',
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
    notify({ workspace: thread.workspace, kind: 'blackboard', id: rootId });
    return `已向共享黑板写入交接包 \`${entry.key}\`（${artifacts.length} 个产物引用）。`;
  }

  if (toolName === 'team_read_blackboard') {
    if (args.artifactRef) {
      const file = readThreadArtifact(thread.workspace, rootId, args.artifactRef);
      return file.content;
    }
    if (args.key) {
      const entry = getBlackboardEntry(rootId, args.key);
      return entry ? JSON.stringify(entry, null, 2) : `未找到黑板条目：${args.key}`;
    }
    return JSON.stringify(
      listBlackboardEntries(rootId).map((e) => ({
        key: e.key,
        summary: e.summary,
        artifacts: e.artifacts,
        codeRef: e.codeRef,
      })),
      null,
      2,
    );
  }

  if (toolName === 'team_ask_human') {
    const { postThreadEscalation } = require('../team-thread-orchestrator.cjs');
    postThreadEscalation(thread.id, {
      question: args.question,
      options: args.options || [],
    });
    notify({ workspace: thread.workspace, kind: 'thread', id: thread.id });
    return '已向待处理收件箱发起求助并挂起等待人工回复。';
  }

  if (toolName === 'team_propose_plan') {
    const { proposeThreadPlan } = require('../team-thread-orchestrator.cjs');
    const ev = proposeThreadPlan(thread.id, {
      summary: args.summary,
      nodes: args.nodes,
    });
    notify({ workspace: thread.workspace, kind: 'thread', id: thread.id });
    return `已提交含 ${Array.isArray(args.nodes) ? args.nodes.length : 0} 条子线程的拆解计划审批卡（ID: ${ev.id}）。`;
  }

  if (toolName === 'team_ask_peer') {
    const target = getThread(args.targetThreadId);
    if (!target || target.workspace !== thread.workspace) {
      throw new Error(`未找到目标线程：${args.targetThreadId}`);
    }
    const ev = appendThreadEvent(target.id, {
      kind: 'system_notice',
      content: `[来自线程 #${thread.seqNo}「${thread.title}」的窄问答] ${String(args.question || '').trim()}`,
      payload: { fromThreadId: thread.id, kind: 'peer_question' },
      resolved: false,
    });
    notify({ workspace: thread.workspace, kind: 'thread', id: target.id });
    return `已向线程 #${target.seqNo} 发送点对点窄问题（事件 ID: ${ev.id}）。`;
  }

  if (toolName === 'team_submit_review_notes') {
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
    notify({ workspace: thread.workspace, kind: 'thread', id: thread.id });
    return `已提交 ${notes.length} 条行级代码审阅批注。`;
  }

  throw new Error(`未知团队工具：${toolName}`);
}

function handleJsonRpc(rpc, grant) {
  const id = rpc?.id ?? null;
  const method = String(rpc?.method || '');

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'pi-studio-team', version: '1.0.0' },
      },
    };
  }
  if (method === 'notifications/initialized' || method === 'ping') {
    return id !== null ? { jsonrpc: '2.0', id, result: {} } : null;
  }
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: TEAM_BRIDGE_TOOLS },
    };
  }
  if (method === 'tools/call') {
    const name = String(rpc?.params?.name || '');
    const args = rpc?.params?.arguments || {};
    try {
      const text = executeTeamBridgeTool(name, args, grant);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
        },
      };
    } catch (cause) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: cause instanceof Error ? cause.message : String(cause) }],
        },
      };
    }
  }
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

function readRequestBody(req, limitBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function ensureTeamMcpBridgeServer() {
  if (server && serverUrl) return serverUrl;
  if (startingPromise) return startingPromise;
  startingPromise = new Promise((resolve, reject) => {
    const srv = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/mcp') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }
      const auth = String(req.headers.authorization || '');
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const grant = token ? tokenGrants.get(token) : null;
      if (!grant) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      try {
        const raw = await readRequestBody(req);
        const rpc = JSON.parse(raw);
        const reply = handleJsonRpc(rpc, grant);
        if (!reply) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
      } catch (cause) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: cause instanceof Error ? cause.message : 'Parse error' },
        }));
      }
    });
    srv.on('error', (err) => {
      startingPromise = null;
      reject(err);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      server = srv;
      serverUrl = `http://127.0.0.1:${addr.port}/mcp`;
      startingPromise = null;
      resolve(serverUrl);
    });
  });
  return startingPromise;
}

function resolveStdioBridgeScript() {
  const raw = path.join(__dirname, 'team-mcp-stdio.cjs');
  const unpacked = raw.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
  if (unpacked !== raw && fs.existsSync(unpacked)) return unpacked;
  return raw;
}

async function issueTaskMcpBridgeGrant({ taskId, botId = '', onChange } = {}) {
  const url = await ensureTeamMcpBridgeServer();
  const token = crypto.randomBytes(24).toString('hex');
  tokenGrants.set(token, { taskId, botId, onChange });
  const stdioScript = resolveStdioBridgeScript();
  return {
    url,
    token,
    stdioServerSpec: {
      name: 'pi-studio-team',
      transport: 'stdio',
      command: process.execPath,
      args: [stdioScript],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        PI_TEAM_BRIDGE_URL: url,
        PI_TEAM_BRIDGE_TOKEN: token,
      },
    },
    revoke() {
      tokenGrants.delete(token);
    },
  };
}

async function shutdownTeamMcpBridge() {
  tokenGrants.clear();
  if (!server) return;
  const active = server;
  server = null;
  serverUrl = '';
  if (typeof active.closeAllConnections === 'function') {
    active.closeAllConnections();
  }
  await new Promise((resolve) => active.close(() => resolve()));
}

module.exports = {
  TEAM_BRIDGE_TOOLS,
  ensureTeamMcpBridgeServer,
  executeTeamBridgeTool,
  issueTaskMcpBridgeGrant,
  shutdownTeamMcpBridge,
};
