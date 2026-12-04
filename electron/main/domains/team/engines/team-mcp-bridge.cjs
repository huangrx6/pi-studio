'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { getTeamBot, getTeamTask, listTeamBots, listTeamTasks } = require('../team-store.cjs');
const {
  postEscalation,
  postPeerMessage,
  postRoomMessage,
  proposeDagPlan,
} = require('../team-mailbox.cjs');
const { listReviewAnnotations, saveReviewAnnotation } = require('../review-annotations.cjs');

/**
 * Loopback-only MCP JSON-RPC bridge exposing Pi Studio's 6 team collaboration
 * tools (`team_*`) to any external CLI agent (Claude Code, Codex, Gemini,
 * OpenCode, Qwen, Kimi, Kiro, ACP, etc.) with per-task random Bearer tokens.
 */

const TEAM_BRIDGE_TOOLS = Object.freeze([
  {
    name: 'team_read_context',
    description: '读取当前团队任务需求、验收标准、前置依赖任务摘要与未解决的代码审阅批注。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'team_post_update',
    description: '向所属项目群聊频道发送一条简洁的里程碑进展更新。',
    inputSchema: {
      type: 'object',
      required: ['message'],
      properties: {
        message: { type: 'string', minLength: 1, maxLength: 2_000, description: '简明进展说明' },
      },
    },
  },
  {
    name: 'team_message_peer',
    description: '向同频道另一名 AI 成员发送定向协作消息对齐接口或方案（透明投影至群聊，单任务上限 6 条防死循环）。',
    inputSchema: {
      type: 'object',
      required: ['targetBotId', 'message'],
      properties: {
        targetBotId: { type: 'string', minLength: 1, maxLength: 128, description: '目标 AI 成员 ID 或名称' },
        message: { type: 'string', minLength: 1, maxLength: 4_000, description: '协作内容' },
      },
    },
  },
  {
    name: 'team_ask_human',
    description: '遇关键架构抉择或阻塞时暂停当前任务，并向指挥台收件箱与群聊发送结构化求助卡片。',
    inputSchema: {
      type: 'object',
      required: ['question'],
      properties: {
        question: { type: 'string', minLength: 1, maxLength: 2_000, description: '需要人类拍板的具体问题' },
        options: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 6 },
      },
    },
  },
  {
    name: 'team_propose_dag',
    description: '提交结构化的子任务拆解与依赖关系 DAG，经人类审批后一键创建看板任务并自动并行解锁。',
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
              priority: { type: 'string' },
              assigneeName: { type: 'string' },
              assigneeBotId: { type: 'string' },
              dependsOnKeys: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    },
  },
  {
    name: 'team_submit_review_notes',
    description: '写入结构化行级代码审阅批注，供原执行成员精修或人类最终验收参考。',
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
const tokenGrants = new Map(); // token -> { taskId, botId, onChange }

function executeTeamBridgeTool(toolName, args = {}, grant) {
  const task = getTeamTask(grant.taskId);
  if (!task) throw new Error('任务不存在或已删除');
  const bot = grant.botId ? getTeamBot(grant.botId) : (task.assigneeBotId ? getTeamBot(task.assigneeBotId) : null);
  const notify = (payload) => {
    try {
      grant.onChange?.(payload);
    } catch {
      // ignore listener errors
    }
  };

  if (toolName === 'team_read_context') {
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
    const peers = listTeamBots().map((b) => ({
      id: b.id,
      name: b.name,
      roleKind: b.roleKind,
      title: b.title,
      engineId: b.engineId,
    }));
    const siblingTasks = listTeamTasks(task.workspace, task.roomId ? { roomId: task.roomId } : {})
      .slice(0, 20)
      .map((t) => ({ id: t.id, seqNo: t.seqNo, title: t.title, status: t.status, assigneeBotId: t.assigneeBotId }));
    return JSON.stringify({
      task: {
        id: task.id,
        seqNo: task.seqNo,
        title: task.title,
        description: task.description,
        acceptanceCriteria: task.acceptanceCriteria,
        branchName: task.branchName,
        roomId: task.roomId,
      },
      bot: bot ? { id: bot.id, name: bot.name, roleKind: bot.roleKind, engineId: bot.engineId } : null,
      upstream,
      annotations,
      peers,
      siblingTasks,
    }, null, 2);
  }

  if (toolName === 'team_post_update') {
    if (!task.roomId) return '当前任务未关联群聊频道，进展已仅记录于任务日志。';
    const msg = postRoomMessage(task.roomId, {
      taskId: task.id,
      senderType: 'bot',
      senderBotId: bot?.id || '',
      messageKind: 'chat',
      content: `[#${task.seqNo}] ${String(args.message || '').trim()}`,
    });
    notify({ workspace: task.workspace, kind: 'room', id: task.roomId });
    return `已向群聊频道播报进展（消息 ID: ${msg.id}）。`;
  }

  if (toolName === 'team_message_peer') {
    if (!bot) throw new Error('当前任务未绑定执行成员');
    const allBots = listTeamBots();
    const target = allBots.find((b) => b.id === args.targetBotId)
      || allBots.find((b) => b.name.toLocaleLowerCase() === String(args.targetBotId || '').trim().toLocaleLowerCase());
    if (!target) throw new Error(`未找到目标 AI 成员：${args.targetBotId}`);
    const res = postPeerMessage({
      taskId: task.id,
      roomId: task.roomId,
      fromBotId: bot.id,
      toBotId: target.id,
      content: args.message,
    });
    notify({ workspace: task.workspace, kind: 'room', id: task.roomId });
    if (res.circuitBroken) return res.reason;
    return `已向 ${target.name} 发送协作消息并投影至群聊（消息 ID: ${res.message.id}）。`;
  }

  if (toolName === 'team_ask_human') {
    postEscalation({
      taskId: task.id,
      roomId: task.roomId,
      botId: bot?.id || '',
      question: args.question,
      options: args.options || [],
    });
    notify({ workspace: task.workspace, kind: 'task', id: task.id });
    return '已将求助上报至指挥台收件箱并挂起等待人工回复。';
  }

  if (toolName === 'team_propose_dag') {
    if (!task.roomId) throw new Error('提交 DAG 计划需要任务关联一个项目群聊频道');
    const msg = proposeDagPlan({
      roomId: task.roomId,
      taskId: task.id,
      botId: bot?.id || '',
      summary: args.summary,
      nodes: args.nodes,
    });
    notify({ workspace: task.workspace, kind: 'room', id: task.roomId });
    return `已向群聊与指挥台提交含 ${Array.isArray(args.nodes) ? args.nodes.length : 0} 个节点的 DAG 审批卡片（ID: ${msg.id}）。`;
  }

  if (toolName === 'team_submit_review_notes') {
    const notes = Array.isArray(args.notes) ? args.notes : [];
    for (const note of notes) {
      saveReviewAnnotation({
        scopeKind: 'team_task',
        scopeId: task.id,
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
    notify({ workspace: task.workspace, kind: 'task', id: task.id });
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

async function issueTaskMcpBridgeGrant({ taskId, botId = '', onChange } = {}) {
  const url = await ensureTeamMcpBridgeServer();
  const token = crypto.randomBytes(24).toString('hex');
  tokenGrants.set(token, { taskId, botId, onChange });
  const stdioScript = path.join(__dirname, 'team-mcp-stdio.cjs');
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
