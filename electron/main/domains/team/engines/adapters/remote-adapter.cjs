'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { getEngineSpec } = require('../catalog.cjs');
const { buildStreamCliInvocation, createStreamAccumulator } = require('./stream-cli-adapter.cjs');

// Placement commands are executed by sh -c. Quote each argv element, including
// the executable and the entire user/role prompt, exactly once at this layer.
function shellWord(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'";
}

async function executeRemoteHostTask({ task, bot, prompt, signal, userImages },
  hosts = require('../../../remote-hosts/index.cjs')) {
  signal?.throwIfAborted();
  const spec = getEngineSpec(bot.engineId);
  if (spec.protocol !== 'stream-json' || bot.engineLaunchMode === 'terminal') {
    throw new Error('远程主机仅支持以对话模式运行的流式 CLI，请重新选择引擎或主机');
  }
  if (bot.defaultIsolation === 'worktree') throw new Error('远程执行不支持本地 Worktree，请明确选择工作区模式');
  if (userImages?.length) throw new Error('远程 CLI 暂不支持图片附件');
  const host = hosts.getHost(bot.executionHostId);
  if (!host) throw new Error('智能体绑定的远程主机不存在，请重新选择执行主机');
  const workspaces = hosts.listWorkspaces(host.id) || [];
  const workdir = host.defaultWorkdir || (workspaces.length === 1 && workspaces[0].remotePath);
  if (!workdir) throw new Error('请为远程主机设置明确的默认工作目录');
  const workspace = workspaces.find(w => w.remotePath === workdir);
  const sessionId = !task.resetSession && spec.supportsResume ? task.engineSessionId || '' : '';
  const { args } = buildStreamCliInvocation(spec, { bot, prompt, sessionId, isolated: false });
  const binary = bot.customEngine?.binaryPath || spec.binaries[0];
  const launch = await hosts.launchPlacement({
    hostId: host.id,
    workspaceId: workspace?.id,
    workdir,
    taskTitle: `${spec.name} · #${task.seqNo}`,
    command: 'exec ' + [binary, ...args].map(shellWord).join(' '),
  }, { commandSummary: spec.name });
  const key = launch?.placement?.requestKey;
  if (!launch?.ok || !key) throw new Error(launch?.message || '远程任务启动失败');

  // An SSH receipt (including start_unknown) is never an answer. Reconcile
  // this placement only. Never retry the launch after a lost receipt.
  let placement = launch.placement;
  try {
    while (['start_unknown', 'accepted', 'running', 'stopping', 'stop_unknown'].includes(placement.state)) {
      signal?.throwIfAborted();
      const result = await hosts.reconcilePlacement(key);
      if (!result?.ok || !result.placement) throw new Error(result?.message || '无法确认远程任务状态，请在远程主机查看');
      placement = result.placement;
      if (placement.state === 'start_unknown' || placement.state === 'stop_unknown') {
        throw new Error('远程任务状态待确认，请在远程主机核对后再操作');
      }
      if (['accepted', 'running', 'stopping'].includes(placement.state)) await delay(1500, undefined, { signal });
    }
    signal?.throwIfAborted();
  } catch (err) {
    if (signal?.aborted) await hosts.stopPlacement(key);
    throw err;
  }
  if (placement.state !== 'exited') throw new Error(placement.failureReason || `远程任务未正常完成（${placement.state}）`);
  const output = await hosts.readPlacementOutput(key);
  signal?.throwIfAborted();
  if (!output?.ok || output.truncated) throw new Error(output?.message || '远程输出不完整，请查看主机日志');
  const acc = createStreamAccumulator(prompt);
  for (const line of output.stdout.split(/\r?\n/)) acc.ingestLine(line);
  const transcript = acc.buildTranscript();
  if (acc.state.terminalError || !transcript.some(m => m.role === 'assistant' && m.content.some(b => b.type === 'text' && b.text.trim()))) {
    throw new Error('远程 CLI 未返回有效回答，请查看主机日志');
  }
  return {
    conversationId: '', engineSessionId: acc.state.sessionId || sessionId,
    status: 'completed', summary: acc.summary(), tokens: acc.state.tokens,
    costUsd: acc.state.costUsd, transcript,
  };
}

module.exports = { executeRemoteHostTask };
