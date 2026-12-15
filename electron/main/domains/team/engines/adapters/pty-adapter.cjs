'use strict';

const { spawn } = require('node:child_process');
const { resolveEngineBinary } = require('../discovery.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const { DETACHED_SPAWN, createTailBuffer, killProcessTree } = require('./process-utils.cjs');

const MAX_PTY_OUTPUT_CHARS = 196_608;

/**
 * Fallback / terminal-mode CLI execution adapter for interactive or PTY-first
 * official CLIs (e.g. `aider`, `custom-cli`, or any engine configured with
 * `engineLaunchMode = 'terminal'`).
 */

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

function buildTerminalCliArgs(spec, { bot, prompt, overlay }) {
  const model = String(bot?.engineModel || '').trim();
  const customArgs = Array.isArray(bot?.customEngine?.args) ? bot.customEngine.args : [];
  const extraOverlayArgs = Array.isArray(overlay?.extraArgs) ? overlay.extraArgs : [];

  if (spec.id === 'aider') {
    const args = [...(bot?.enginePermissionMode === 'full_auto' ? ['--yes'] : []), '--message', prompt];
    if (model) args.push('--model', model);
    args.push(...customArgs);
    return args;
  }

  if (customArgs.length) {
    const mapped = customArgs.map((arg) => arg.replace(/\{\{prompt\}\}/g, () => prompt));
    if (!customArgs.some((arg) => arg.includes('{{prompt}}'))) mapped.push(prompt);
    return [...extraOverlayArgs, ...mapped];
  }

  return [...extraOverlayArgs, prompt];
}

async function executePtyAdapter({
  task,
  bot,
  worktreeInfo,
  prompt,
  overlay,
  signal,
  onTranscriptUpdate,
}) {
  const { spec, probe, env } = await resolveEngineBinary(bot.engineId, bot.customEngine);
  if (!probe.available || !probe.binaryPath) {
    throw new Error(`未检测到 CLI「${spec.name}」，请先安装（${spec.installHint}）`);
  }

  const args = buildTerminalCliArgs(spec, { bot, prompt, overlay });
  const childEnv = {
    ...env,
    TERM: 'xterm-256color',
    ...(worktreeInfo?.port ? { PI_WORKTREE_PORT: String(worktreeInfo.port) } : {}),
    ...(bot.customEngine?.env || {}),
    ...(overlay?.extraEnv || {}),
  };

  const startedAt = Date.now();
  const outputBuf = createTailBuffer(MAX_PTY_OUTPUT_CHARS, '');

  const buildTranscript = () => {
    const output = stripAnsi(outputBuf.toString()).trim().slice(-16_000);
    return [
      { role: 'user', content: [{ type: 'text', text: String(prompt || '').slice(0, 8_000) }], timestamp: startedAt },
      ...(output ? [{ role: 'assistant', content: [{ type: 'text', text: output }], timestamp: Date.now() }] : []),
    ];
  };

  return new Promise((resolve, reject) => {
    const child = spawn(probe.binaryPath, args, {
      cwd: worktreeInfo.cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: DETACHED_SPAWN,
      windowsHide: true,
    });

    let settled = false;
    let killTimer = null;
    const updates = createStreamUpdates(250, () => onTranscriptUpdate?.(buildTranscript()));
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      updates.flush();
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };

    const onAbort = () => {
      killProcessTree(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        killProcessTree(child, 'SIGKILL');
      }, 3_000);
      killTimer.unref?.();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const push = (buf) => {
      outputBuf.push(buf.toString('utf8'));
      if (onTranscriptUpdate) updates.schedule();
    };
    child.stdout.on('data', push);
    child.stderr.on('data', push);

    child.on('error', (err) => {
      finish(reject, new Error(`启动 ${spec.name} 失败：${err.message}`));
    });

    child.on('close', (code) => {
      const transcript = buildTranscript();
      const cleanOutput = stripAnsi(outputBuf.toString()).trim();
      if (signal?.aborted) {
        finish(resolve, {
          conversationId: '',
          engineSessionId: task.engineSessionId || '',
          status: 'stopped',
          summary: '任务已手动停止',
          tokens: 0,
          costUsd: 0,
          transcript,
        });
        return;
      }
      if (code !== 0) {
        finish(reject, new Error(`${spec.name} 退出码 ${code}：${cleanOutput.slice(-500) || '执行失败'}`));
        return;
      }
      finish(resolve, {
        conversationId: '',
        engineSessionId: task.engineSessionId || '',
        status: 'completed',
        summary: (cleanOutput.slice(-600) || '已完成终端执行'),
        tokens: 0,
        costUsd: 0,
        transcript,
      });
    });
  });
}

module.exports = {
  buildTerminalCliArgs,
  executePtyAdapter,
  stripAnsi,
};
