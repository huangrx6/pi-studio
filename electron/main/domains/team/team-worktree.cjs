const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { promisify } = require('node:util');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  acquireManagedWorktree,
  applyManagedWorktree,
  completeManagedWorktree,
  discardManagedWorktree,
  inspectManagedWorktree,
  isGitRepository,
  repositoryInfo,
} = require('../subagents/index.cjs');
const { getTeamSettings, setProjectDefaultDelivery } = require('./team-store.cjs');
const { appendThreadEvent, getThread, updateThread } = require('./team-thread-store.cjs');

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT = 30_000;
const HOOK_TIMEOUT = 180_000;
const MAX_CMD_OUTPUT = 16_000;
const SETUP_REL_PATH = path.join('.pi-studio', 'worktree-setup.json');
const TRUST_SETTING_KEY = 'studio.worktreeSetupTrust.v1';

const allocatedPorts = new Map(); // taskId -> number

async function git(cwd, args, { allowFailure = false } = {}) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
      timeout: GIT_TIMEOUT,
      maxBuffer: 32 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    if (allowFailure) return '';
    const message = error?.stderr?.toString().trim()
      || error?.stdout?.toString().trim()
      || error?.message
      || 'Git 操作失败';
    throw new Error(message);
  }
}

function slug(value, fallback = 'task') {
  const normalized = String(value || '')
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 40);
  return normalized || fallback;
}

function trimOutput(text, limit = MAX_CMD_OUTPUT) {
  const raw = String(text || '');
  if (raw.length <= limit) return raw;
  return `...[前文已截断 ${raw.length - limit} 字符]\n${raw.slice(-limit)}`;
}

function probeFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function allocateWorktreePort(taskId) {
  if (allocatedPorts.has(taskId)) return allocatedPorts.get(taskId);
  const port = await probeFreePort();
  allocatedPorts.set(taskId, port);
  return port;
}

function getAllocatedWorktreePort(taskId) {
  return allocatedPorts.get(taskId) || 0;
}

function releaseWorktreePort(taskId) {
  allocatedPorts.delete(taskId);
}

function normalizeRelativeCopyPath(relPath) {
  if (typeof relPath !== 'string') return '';
  const trimmed = relPath.trim();
  if (!trimmed || path.isAbsolute(trimmed)) return '';
  const normalized = path.normalize(trimmed);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('..' + path.sep)) return '';
  return normalized;
}

function readWorktreeSetupStatus(workspace, options = {}) {
  const resolvedWorkspace = path.resolve(workspace);
  const filePath = path.join(resolvedWorkspace, SETUP_REL_PATH);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return {
      exists: false,
      trusted: false,
      hasCommands: false,
      contentHash: '',
      config: {
        copyFiles: [],
        setupCommand: '',
        verifyCommand: '',
        devCommand: '',
        teardownCommand: '',
      },
      parseError: '',
    };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const contentHash = createHash('sha256').update(raw).digest('hex');
  let parsed;
  try {
    parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('配置根节点必须是 JSON 对象');
    }
  } catch (error) {
    return {
      exists: true,
      trusted: false,
      hasCommands: false,
      contentHash,
      config: {
        copyFiles: [],
        setupCommand: '',
        verifyCommand: '',
        devCommand: '',
        teardownCommand: '',
      },
      parseError: error instanceof Error ? error.message : String(error),
    };
  }

  const copyFiles = Array.isArray(parsed.copyFiles)
    ? [...new Set(parsed.copyFiles.map(normalizeRelativeCopyPath).filter(Boolean))]
    : [];
  const config = {
    copyFiles,
    setupCommand: typeof parsed.setupCommand === 'string' ? parsed.setupCommand.trim() : '',
    verifyCommand: typeof parsed.verifyCommand === 'string' ? parsed.verifyCommand.trim() : '',
    devCommand: typeof parsed.devCommand === 'string' ? parsed.devCommand.trim() : '',
    teardownCommand: typeof parsed.teardownCommand === 'string' ? parsed.teardownCommand.trim() : '',
  };
  const hasCommands = Boolean(
    config.setupCommand || config.verifyCommand || config.devCommand || config.teardownCommand,
  );
  const database = options.database || getStudioDatabase();
  const trustMap = database.getSetting(TRUST_SETTING_KEY, {});
  const trustRecord = trustMap && typeof trustMap === 'object' ? trustMap[resolvedWorkspace] : undefined;
  const trusted = Boolean(trustRecord?.trusted && trustRecord.contentHash === contentHash);

  return {
    exists: true,
    trusted,
    hasCommands,
    contentHash,
    config,
    parseError: '',
  };
}

function trustWorktreeSetupConfig(workspace, trusted = true, options = {}) {
  const status = readWorktreeSetupStatus(workspace, options);
  if (!status.exists) throw new Error('当前项目不存在 .pi-studio/worktree-setup.json');
  if (status.parseError) throw new Error(`worktree-setup.json 解析失败：${status.parseError}`);
  const database = options.database || getStudioDatabase();
  const resolvedWorkspace = path.resolve(workspace);
  const current = database.getSetting(TRUST_SETTING_KEY, {});
  const next = {
    ...(current && typeof current === 'object' ? current : {}),
    [resolvedWorkspace]: {
      contentHash: status.contentHash,
      trusted: Boolean(trusted),
      updatedAt: Date.now(),
    },
  };
  database.setSetting(TRUST_SETTING_KEY, next);
  return readWorktreeSetupStatus(workspace, options);
}

function copyDeclaredFiles(workspaceRoot, targetDir, copyFiles = []) {
  const copied = [];
  for (const rel of copyFiles) {
    const safeRel = normalizeRelativeCopyPath(rel);
    if (!safeRel) continue;
    const src = path.resolve(workspaceRoot, safeRel);
    const dst = path.resolve(targetDir, safeRel);
    const relSrc = path.relative(workspaceRoot, src);
    const relDst = path.relative(targetDir, dst);
    if (relSrc.startsWith('..') || path.isAbsolute(relSrc) || relDst.startsWith('..') || path.isAbsolute(relDst)) {
      continue;
    }
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
    if (fs.existsSync(dst)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    copied.push(safeRel);
  }
  return copied;
}

async function execShellCommand(cwd, command, { env = {}, timeout = HOOK_TIMEOUT } = {}) {
  const shell = process.platform === 'win32' ? (process.env.COMSPEC || 'cmd.exe') : (process.env.SHELL || '/bin/sh');
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];
  const startedAt = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(shell, args, {
      cwd,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, ...env },
    });
    return {
      ok: true,
      exitCode: 0,
      durationMs: Date.now() - startedAt,
      stdout: trimOutput(stdout),
      stderr: trimOutput(stderr),
    };
  } catch (error) {
    return {
      ok: false,
      exitCode: typeof error?.code === 'number' ? error.code : 1,
      durationMs: Date.now() - startedAt,
      stdout: trimOutput(error?.stdout || ''),
      stderr: trimOutput(error?.stderr || error?.message || '命令执行失败'),
    };
  }
}

async function currentBranchName(workspace) {
  const name = (await git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFailure: true })).trim();
  if (name && name !== 'HEAD') return name;
  return (await git(workspace, ['rev-parse', '--short', 'HEAD'], { allowFailure: true })).trim();
}

async function prepareThreadWorktree(thread, options = {}) {
  const defaultIsolation = getTeamSettings().defaultIsolation || 'worktree';
  const isolation = thread.isolation || defaultIsolation;
  const port = await allocateWorktreePort(thread.id);
  // Orchestrator planning threads & race_group containers do not create a code worktree.
  if (
    thread.kind === 'orchestrator'
    || thread.kind === 'race_group'
    || isolation !== 'worktree'
    || !(await isGitRepository(thread.workspace))
  ) {
    return {
      isolated: false,
      cwd: thread.workspace,
      worktreeId: '',
      branchName: '',
      baseBranch: '',
      port,
      copiedFiles: [],
      setupRan: false,
      setupSkippedUntrusted: false,
    };
  }
  const info = await repositoryInfo(thread.workspace);
  const baseBranch = thread.baseBranch || await currentBranchName(info.repositoryRoot);
  const branchSlug = `pi-team/t${thread.seqNo}-${slug(thread.title, 'thread')}`;
  const existedBefore = Boolean(thread.worktreeId);
  const tree = await acquireManagedWorktree(thread.worktreeId || '', {
    id: `team-thread-${thread.id}`,
    workspace: info.repositoryRoot,
    name: `t${thread.seqNo}-${slug(thread.title, 'thread')}`,
    branchName: thread.branchName || branchSlug,
    parentConversationId: `team:${info.repositoryRoot}`,
    childConversationId: thread.durableConversationId || '',
    limit: 16,
  }, options);

  const setupStatus = readWorktreeSetupStatus(thread.workspace, options);
  const copiedFiles = setupStatus.exists && !setupStatus.parseError
    ? copyDeclaredFiles(thread.workspace, tree.path, setupStatus.config.copyFiles)
    : [];

  let setupRan = false;
  let setupSkippedUntrusted = false;
  if (!existedBefore && setupStatus.exists && !setupStatus.parseError && setupStatus.config.setupCommand) {
    if (setupStatus.trusted) {
      const res = await execShellCommand(tree.path, setupStatus.config.setupCommand, {
        env: { PI_WORKTREE_PORT: String(port) },
      });
      if (!res.ok) {
        throw new Error(`Worktree 初始化命令失败（退出码 ${res.exitCode}）：${res.stderr || res.stdout}`);
      }
      setupRan = true;
    } else {
      setupSkippedUntrusted = true;
    }
  }

  return {
    isolated: true,
    cwd: tree.path,
    worktreeId: tree.id,
    branchName: tree.branchName || thread.branchName || branchSlug,
    baseBranch,
    port,
    copiedFiles,
    setupRan,
    setupSkippedUntrusted,
  };
}

function resolveThreadExecutionCwd(thread, options = {}) {
  const database = options.database || getStudioDatabase();
  if (thread.worktreeId) {
    const record = database.getManagedWorktree(thread.worktreeId);
    if (record && fs.existsSync(record.path)) {
      return {
        cwd: record.path,
        isolated: true,
        cwdLabel: record.branchName || thread.branchName || `worktree:${record.name}`,
      };
    }
  }
  return {
    cwd: thread.workspace,
    isolated: false,
    cwdLabel: path.basename(thread.workspace),
  };
}

async function runThreadVerification(threadId, { command = '' } = {}, options = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const setupStatus = readWorktreeSetupStatus(thread.workspace, options);
  let effectiveCommand = typeof command === 'string' ? command.trim() : '';
  if (!effectiveCommand) {
    if (!setupStatus.exists || !setupStatus.config.verifyCommand) {
      throw new Error('未在 .pi-studio/worktree-setup.json 中配置 verifyCommand');
    }
    if (!setupStatus.trusted) {
      throw new Error('请先信任 .pi-studio/worktree-setup.json 后再执行自动验证命令');
    }
    effectiveCommand = setupStatus.config.verifyCommand;
  }

  const target = resolveThreadExecutionCwd(thread, options);
  const port = await allocateWorktreePort(thread.id);
  updateThread(thread.id, { verifyStatus: 'running' });

  const result = await execShellCommand(target.cwd, effectiveCommand, {
    env: { PI_WORKTREE_PORT: String(port) },
  });
  const summary = {
    command: effectiveCommand,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    stdout: result.stdout,
    stderr: result.stderr,
    ranAt: Date.now(),
    port,
  };
  const updated = updateThread(thread.id, {
    verifyStatus: result.ok ? 'passed' : 'failed',
    verifySummary: summary,
  });
  return {
    ok: result.ok,
    summary,
    thread: updated,
  };
}

async function runThreadWorktreeCommand(threadId, command, options = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const cmd = typeof command === 'string' ? command.trim() : '';
  if (!cmd || cmd.length > 4_000) throw new Error('请输入有效的终端命令');
  const target = resolveThreadExecutionCwd(thread, options);
  const port = await allocateWorktreePort(thread.id);
  const result = await execShellCommand(target.cwd, cmd, {
    env: { PI_WORKTREE_PORT: String(port) },
  });
  return {
    ...result,
    command: cmd,
    isolated: target.isolated,
    cwdLabel: target.cwdLabel,
    port,
  };
}

async function finalizeThreadWorktree(threadId, { status = 'finished', error = '' } = {}, options = {}) {
  const thread = getThread(threadId);
  if (!thread?.worktreeId) return null;
  await completeManagedWorktree(thread.worktreeId, { status, error }, options);
  try {
    return await inspectManagedWorktree(thread.worktreeId, options);
  } catch {
    return null;
  }
}

async function inspectThreadDiff(threadId, options = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  if (!thread.worktreeId) {
    return {
      threadId: thread.id,
      worktreeId: '',
      branchName: thread.branchName || '',
      baseBranch: thread.baseBranch || '',
      status: '',
      changed: false,
      changedFiles: 0,
      totalAdded: 0,
      totalRemoved: 0,
      files: [],
      patch: '',
    };
  }
  const detail = await inspectManagedWorktree(thread.worktreeId, options);
  return {
    threadId: thread.id,
    worktreeId: detail.id,
    branchName: detail.branchName || thread.branchName || '',
    baseBranch: thread.baseBranch || '',
    status: detail.status,
    changed: Boolean(detail.changed),
    changedFiles: Number(detail.changedFiles || 0),
    totalAdded: Number(detail.totalAdded || 0),
    totalRemoved: Number(detail.totalRemoved || 0),
    files: detail.files || [],
    patch: detail.patch || '',
    inspectionError: detail.inspectionError || '',
  };
}

async function deleteLocalBranch(repositoryRoot, branchName) {
  if (!repositoryRoot || !branchName || !branchName.startsWith('pi-team/')) return;
  await git(repositoryRoot, ['branch', '-D', branchName], { allowFailure: true });
}

async function commitWorktreeChanges(worktreePath, message) {
  const status = (await git(worktreePath, ['status', '--porcelain'])).trim();
  if (!status) return false;
  await git(worktreePath, ['add', '-A']);
  await git(worktreePath, [
    '-c', 'user.name=Pi Studio Team',
    '-c', 'user.email=team@pi-studio.local',
    'commit',
    '-m', message,
  ]);
  return true;
}

async function deliverThreadWorktree(
  threadId,
  { mode = 'merge', commitMessage = '', conflictStrategy = 'abort', resolvedFiles = null } = {},
  options = {},
) {
  const task = getThread(threadId);
  if (!task) throw new Error('线程不存在');
  if (task.displayState === 'running') {
    throw new Error('线程仍在运行中，请等待完成或先停止后再交付');
  }

  if (!['merge', 'apply', 'pr'].includes(mode)) throw new Error('不支持的交付方式');
  function finish(changedFiles, releaseWorktree, details = {}) {
    const substate = mode === 'merge' ? 'merged' : mode === 'apply' ? 'applied' : 'pr_opened';
    const updated = updateThread(task.id, {
      displayState: 'settled',
      internalSubstate: substate,
      ...(releaseWorktree ? { worktreeId: '', branchName: '' } : {}),
    });
    const modeLabel = mode === 'merge' ? '合并到分支' : mode === 'apply' ? '应用到工作区' : '推送并创建 PR';
    appendThreadEvent(task.id, {
      kind: 'system_notice',
      content: `已完成交付（${modeLabel}，变更 ${changedFiles} 个文件）${details.branchName ? ` · ${details.branchName}` : ''}`,
      payload: { deliveryMode: mode, changedFiles, ...details },
      resolved: true,
    });
    if (!details.prTitle) releaseWorktreePort(task.id);
    setProjectDefaultDelivery(task.workspace, mode);
    return { ok: true, mode, changedFiles, thread: updated, ...details };
  }

  if (!task.worktreeId) return finish(0, false);

  const database = options.database || getStudioDatabase();
  const record = database.getManagedWorktree(task.worktreeId);
  if (!record) throw new Error('找不到任务工作树，请检查变更后再交付');

  if (mode === 'apply') {
    const applied = await applyManagedWorktree(record.id, options);
    await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    return finish(applied.changedFiles || 0, true);
  }

  const finalMessage = String(commitMessage || '').trim() || `feat(team): #${task.seqNo} ${task.title}`;
  const detail = await inspectManagedWorktree(record.id, options);
  if (!detail.changed) {
    await discardManagedWorktree(record.id, { force: true, missingOk: true }, options);
    await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    return finish(0, true);
  }

  if (mode === 'merge') {
    const taskFiles = (detail.files || []).map((f) => f.path).filter(Boolean);
    const stagedMain = (await git(record.repositoryRoot, ['diff', '--cached', '--name-only'], { allowFailure: true })).trim();
    const overlappingDirty = taskFiles.length
      ? (await git(record.repositoryRoot, ['status', '--porcelain', '--', ...taskFiles], { allowFailure: true })).trim()
      : '';
    let autoStashed = false;
    let stashPopConflict = false;
    const restoreAutoStash = async () => {
      if (!autoStashed) return;
      try {
        await git(record.repositoryRoot, ['stash', 'pop']);
      } catch {
        // Keep the stash entry intact so zero local changes are ever lost.
        stashPopConflict = true;
      }
    };

    // Only stash when index already has staged entries or the main tree has dirty files overlapping this task.
    // Unrelated uncommitted/untracked files stay completely untouched on disk (avoiding dev watcher reloads).
    if (stagedMain) {
      await git(record.repositoryRoot, [
        'stash', 'push', '--staged', '-m', `pi-studio-auto-stash-t${task.seqNo}`,
      ]);
      autoStashed = true;
    } else if (overlappingDirty) {
      await git(record.repositoryRoot, [
        'stash', 'push', '--include-untracked', '-m', `pi-studio-auto-stash-t${task.seqNo}`, '--', ...taskFiles,
      ]);
      autoStashed = true;
    }

    const branchName = record.branchName || task.branchName;
    if (!branchName) {
      try {
        const applied = await applyManagedWorktree(record.id, options);
        if (taskFiles.length) {
          await git(record.repositoryRoot, ['add', '--', ...taskFiles]);
          await git(record.repositoryRoot, [
            '-c', 'user.name=Pi Studio Team',
            '-c', 'user.email=team@pi-studio.local',
            'commit', '-m', finalMessage,
          ]);
        } else {
          await commitWorktreeChanges(record.repositoryRoot, finalMessage);
        }
        await restoreAutoStash();
        return finish(applied.changedFiles || 0, true, { autoStashed, stashPopConflict });
      } catch (error) {
        await restoreAutoStash();
        throw error;
      }
    }

    await commitWorktreeChanges(record.path, finalMessage);
    try {
      await git(record.repositoryRoot, ['merge', '--squash', branchName]);
    } catch (error) {
      const conflicts = (await git(record.repositoryRoot, ['diff', '--name-only', '--diff-filter=U'], { allowFailure: true }))
        .split(/\r?\n/)
        .filter(Boolean);
      const hasResolvedMap = resolvedFiles && typeof resolvedFiles === 'object' && !Array.isArray(resolvedFiles);
      if (hasResolvedMap && conflicts.length > 0) {
        const repoRootResolved = path.resolve(record.repositoryRoot);
        const unresolved = [];
        for (const file of conflicts) {
          if (!Object.prototype.hasOwnProperty.call(resolvedFiles, file)) {
            unresolved.push(file);
            continue;
          }
          const absTarget = path.resolve(repoRootResolved, file);
          if (absTarget !== repoRootResolved && !absTarget.startsWith(`${repoRootResolved}${path.sep}`)) {
            throw new Error(`非法冲突文件路径：${file}`);
          }
          const content = resolvedFiles[file];
          if (content === null) {
            await git(record.repositoryRoot, ['rm', '-f', '--', file], { allowFailure: true });
          } else {
            fs.mkdirSync(path.dirname(absTarget), { recursive: true });
            fs.writeFileSync(absTarget, String(content), 'utf8');
            await git(record.repositoryRoot, ['add', '--', file]);
          }
        }
        if (unresolved.length > 0) {
          await git(record.repositoryRoot, ['reset', '--merge'], { allowFailure: true });
          await restoreAutoStash();
          throw new Error(`仍有 ${unresolved.length} 个冲突文件未解决：${unresolved.slice(0, 4).join('、')}`);
        }
      } else if (conflictStrategy === 'theirs' && conflicts.length > 0) {
        for (const file of conflicts) {
          try {
            await git(record.repositoryRoot, ['checkout', '--theirs', '--', file]);
            await git(record.repositoryRoot, ['add', '--', file]);
          } catch {
            await git(record.repositoryRoot, ['rm', '-f', '--', file], { allowFailure: true });
          }
        }
      } else {
        await git(record.repositoryRoot, ['reset', '--merge'], { allowFailure: true });
        await restoreAutoStash();
        const fileList = conflicts.length
          ? `${conflicts.length} 个文件：${conflicts.slice(0, 4).join('、')}${conflicts.length > 4 ? ' 等' : ''}`
          : (error.message || '未知合并冲突').split(/\r?\n/)[0].slice(0, 120);
        throw new Error(`合并存在冲突（${fileList}）`);
      }
    }
    const stagedAfterSquash = (await git(record.repositoryRoot, ['diff', '--cached', '--name-only'], { allowFailure: true })).trim();
    if (stagedAfterSquash) {
      await git(record.repositoryRoot, [
        '-c', 'user.name=Pi Studio Team',
        '-c', 'user.email=team@pi-studio.local',
        'commit',
        '-m', finalMessage,
      ]);
    }
    let autoCleanupWorktree = true;
    try {
      const { getTeamSettings } = require('./team-store.cjs');
      autoCleanupWorktree = getTeamSettings().autoCleanupWorktreeOnDelivery !== false;
    } catch {
      autoCleanupWorktree = true;
    }
    if (autoCleanupWorktree) {
      await discardManagedWorktree(record.id, { force: true, missingOk: true }, options);
      await deleteLocalBranch(record.repositoryRoot, branchName);
    }
    await restoreAutoStash();
    return finish(detail.changedFiles || 0, autoCleanupWorktree, { branchName, autoStashed, stashPopConflict });
  }

  if (mode === 'pr') {
    const branchName = record.branchName || task.branchName;
    if (!branchName) throw new Error('当前工作树未绑定特性分支，无法推送 PR');
    await commitWorktreeChanges(record.path, finalMessage);
    await git(record.path, ['push', '-u', 'origin', branchName]);
    const prTitle = `#${task.seqNo} ${task.title}`;
    const prBody = [
      `## 任务说明`,
      task.description || task.title,
      ...(task.acceptanceCriteria ? ['', '## 验收标准', task.acceptanceCriteria] : []),
      '',
      `## 变更概览`,
      `- 分支：\`${branchName}\``,
      `- 变更文件：${detail.changedFiles || 0} 个（+${detail.totalAdded || 0} / -${detail.totalRemoved || 0}）`,
    ].join('\n');
    return finish(detail.changedFiles || 0, false, { branchName, prTitle, prBody });
  }

  throw new Error('不支持的交付方式');
}

/**
 * Inspect 3-way merge conflicts between the current main branch (`HEAD`) and a
 * task's isolated branch completely in Git's object store (`git merge-tree --write-tree`)
 * without touching any files in the working tree (zero file-watcher reloads).
 */
async function inspectThreadMergeConflicts(threadId, options = {}) {
  const task = getThread(threadId);
  if (!task) throw new Error('线程不存在');
  if (!task.worktreeId) {
    return { threadId: task.id, branchName: task.branchName || '', baseBranch: task.baseBranch || '', conflicts: [] };
  }
  const database = options.database || getStudioDatabase();
  const record = database.getManagedWorktree(task.worktreeId);
  if (!record) {
    return { threadId: task.id, branchName: task.branchName || '', baseBranch: task.baseBranch || '', conflicts: [] };
  }
  const branchName = record.branchName || task.branchName;
  const baseBranch = await currentBranchName(record.repositoryRoot) || task.baseBranch || 'HEAD';
  if (!branchName) {
    return { threadId: task.id, branchName: '', baseBranch, conflicts: [] };
  }

  // Ensure any latest worktree edits are committed on the thread branch so merge-tree sees them.
  const finalMessage = `feat(team): #${task.seqNo} ${task.title}`;
  await commitWorktreeChanges(record.path, finalMessage);

  let rawOut = '';
  let hasConflict = false;
  try {
    const res = await execFileAsync('git', ['-C', record.repositoryRoot, 'merge-tree', '--write-tree', 'HEAD', branchName], {
      timeout: GIT_TIMEOUT,
      maxBuffer: 32 * 1024 * 1024,
    });
    rawOut = String(res.stdout || '');
    hasConflict = false;
  } catch (error) {
    rawOut = `${error?.stdout || ''}\n${error?.stderr || ''}\n${error?.message || ''}`;
    hasConflict = true;
  }

  if (!hasConflict) {
    return { threadId: task.id, branchName, baseBranch, conflicts: [] };
  }

  // Parse stage entries: `<mode> <sha> <stage>\t<path>`
  const byFile = new Map();
  const kindByFile = new Map();
  for (const line of rawOut.split(/\r?\n/)) {
    const stageMatch = /^(\d{6})\s+([0-9a-f]{40})\s+([123])\t(.+)$/.exec(line);
    if (stageMatch) {
      const [, , sha, stage, filePath] = stageMatch;
      if (!byFile.has(filePath)) byFile.set(filePath, { baseSha: '', oursSha: '', theirsSha: '' });
      const entry = byFile.get(filePath);
      if (stage === '1') entry.baseSha = sha;
      else if (stage === '2') entry.oursSha = sha;
      else if (stage === '3') entry.theirsSha = sha;
      continue;
    }
    const conflictMatch = /^CONFLICT\s*\(([^)]+)\):.*?in\s+(.+)$/.exec(line.trim());
    if (conflictMatch) {
      kindByFile.set(conflictMatch[2].trim(), conflictMatch[1].trim());
    }
  }

  const readBlob = async (sha) => {
    if (!sha) return '';
    try {
      return await git(record.repositoryRoot, ['cat-file', '-p', sha]);
    } catch {
      return '';
    }
  };

  const conflicts = [];
  for (const [filePath, shas] of byFile.entries()) {
    const [baseContent, oursContent, theirsContent] = await Promise.all([
      readBlob(shas.baseSha),
      readBlob(shas.oursSha),
      readBlob(shas.theirsSha),
    ]);
    conflicts.push({
      filePath,
      kind: kindByFile.get(filePath) || (shas.baseSha ? 'content' : 'add/add'),
      oursLabel: `当前分支 (${baseBranch})`,
      theirsLabel: `线程 #${task.seqNo} (${branchName})`,
      baseContent,
      oursContent,
      theirsContent,
    });
  }

  return {
    threadId: task.id,
    branchName,
    baseBranch,
    conflicts,
  };
}

async function discardThreadWorktree(threadId, { force = false, markSettled = false } = {}, options = {}) {
  const task = getThread(threadId);
  if (!task) throw new Error('线程不存在');
  const database = options.database || getStudioDatabase();
  const record = task.worktreeId ? database.getManagedWorktree(task.worktreeId) : null;
  if (task.worktreeId) {
    await discardManagedWorktree(task.worktreeId, { force, missingOk: true }, options);
    if (record) {
      await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    }
  }
  releaseWorktreePort(task.id);
  const updated = updateThread(task.id, {
    worktreeId: '',
    branchName: '',
    ...(markSettled ? { displayState: 'settled', internalSubstate: 'discarded' } : {}),
  });
  return { ok: true, thread: updated };
}

module.exports = {
  allocateWorktreePort,
  deliverThreadWorktree,
  discardThreadWorktree,
  finalizeThreadWorktree,
  getAllocatedWorktreePort,
  inspectThreadDiff,
  inspectThreadMergeConflicts,
  prepareThreadWorktree,
  readWorktreeSetupStatus,
  resolveThreadExecutionCwd,
  runThreadVerification,
  runThreadWorktreeCommand,
  trustWorktreeSetupConfig,
};
