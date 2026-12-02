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
const {
  getTeamTask,
  setProjectDefaultDelivery,
  updateTeamTask,
} = require('./team-store.cjs');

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

async function prepareTaskWorktree(task, bot, options = {}) {
  let defaultIsolation = 'worktree';
  try {
    const { getTeamSettings } = require('./team-store.cjs');
    defaultIsolation = getTeamSettings().defaultIsolation || 'worktree';
  } catch {
    defaultIsolation = 'worktree';
  }
  const isolation = bot?.defaultIsolation || defaultIsolation;
  const port = await allocateWorktreePort(task.id);
  // Planning tasks (/plan) are strictly read-only DAG proposals: never create a worktree or feature branch.
  if (task.requirePlanApproval || isolation !== 'worktree' || !(await isGitRepository(task.workspace))) {
    return {
      isolated: false,
      cwd: task.workspace,
      worktreeId: '',
      branchName: '',
      baseBranch: '',
      port,
      copiedFiles: [],
      setupRan: false,
      setupSkippedUntrusted: false,
    };
  }
  const info = await repositoryInfo(task.workspace);
  const baseBranch = task.baseBranch || await currentBranchName(info.repositoryRoot);
  const branchSlug = `pi-team/t${task.seqNo}-${slug(task.title, 'task')}`;
  const existedBefore = Boolean(task.worktreeId);
  const tree = await acquireManagedWorktree(task.worktreeId || '', {
    id: `team-task-${task.id}`,
    workspace: info.repositoryRoot,
    name: `t${task.seqNo}-${slug(task.title, 'task')}`,
    branchName: task.branchName || branchSlug,
    parentConversationId: `team:${info.repositoryRoot}`,
    childConversationId: task.conversationId || '',
    limit: 16,
  }, options);

  const setupStatus = readWorktreeSetupStatus(task.workspace, options);
  const copiedFiles = setupStatus.exists && !setupStatus.parseError
    ? copyDeclaredFiles(task.workspace, tree.path, setupStatus.config.copyFiles)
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
    branchName: tree.branchName || task.branchName || branchSlug,
    baseBranch,
    port,
    copiedFiles,
    setupRan,
    setupSkippedUntrusted,
  };
}

function resolveTaskExecutionCwd(task, options = {}) {
  const database = options.database || getStudioDatabase();
  if (task.worktreeId) {
    const record = database.getManagedWorktree(task.worktreeId);
    if (record && fs.existsSync(record.path)) {
      return {
        cwd: record.path,
        isolated: true,
        cwdLabel: record.branchName || task.branchName || `worktree:${record.name}`,
      };
    }
  }
  return {
    cwd: task.workspace,
    isolated: false,
    cwdLabel: path.basename(task.workspace),
  };
}

async function runTaskVerification(taskId, { command = '' } = {}, options = {}) {
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  const setupStatus = readWorktreeSetupStatus(task.workspace, options);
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

  const target = resolveTaskExecutionCwd(task, options);
  const port = await allocateWorktreePort(task.id);
  updateTeamTask(task.id, { verifyStatus: 'running' });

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
  const updated = updateTeamTask(task.id, {
    verifyStatus: result.ok ? 'passed' : 'failed',
    verifySummary: summary,
  });
  return {
    ok: result.ok,
    summary,
    task: updated,
  };
}

async function runWorktreeCommand(taskId, command, options = {}) {
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  const cmd = typeof command === 'string' ? command.trim() : '';
  if (!cmd || cmd.length > 4_000) throw new Error('请输入有效的终端命令');
  const target = resolveTaskExecutionCwd(task, options);
  const port = await allocateWorktreePort(task.id);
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

async function finalizeTaskWorktree(taskId, { status = 'finished', error = '' } = {}, options = {}) {
  const task = getTeamTask(taskId);
  if (!task?.worktreeId) return null;
  await completeManagedWorktree(task.worktreeId, { status, error }, options);
  try {
    return await inspectManagedWorktree(task.worktreeId, options);
  } catch {
    return null;
  }
}

async function inspectTaskDiff(taskId, options = {}) {
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  if (!task.worktreeId) {
    return {
      taskId: task.id,
      worktreeId: '',
      branchName: task.branchName || '',
      baseBranch: task.baseBranch || '',
      status: '',
      changed: false,
      changedFiles: 0,
      totalAdded: 0,
      totalRemoved: 0,
      files: [],
      patch: '',
    };
  }
  const detail = await inspectManagedWorktree(task.worktreeId, options);
  return {
    taskId: task.id,
    worktreeId: detail.id,
    branchName: detail.branchName || task.branchName || '',
    baseBranch: task.baseBranch || '',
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

async function deliverTaskWorktree(
  taskId,
  { mode = 'merge', commitMessage = '', conflictStrategy = 'abort', resolvedFiles = null } = {},
  options = {},
) {
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  if (task.status === 'in_progress' || task.status === 'auto_reviewing') {
    throw new Error('任务仍在运行中，请等待完成或先停止后再交付');
  }

  setProjectDefaultDelivery(task.workspace, mode);

  if (!task.worktreeId) {
    const updated = updateTeamTask(task.id, { status: 'done', reviewVerdict: 'approved', lastError: '' });
    releaseWorktreePort(task.id);
    return { ok: true, mode, changedFiles: 0, task: updated };
  }

  const database = options.database || getStudioDatabase();
  const record = database.getManagedWorktree(task.worktreeId);
  if (!record) {
    const updated = updateTeamTask(task.id, { status: 'done', reviewVerdict: 'approved', worktreeId: '' });
    releaseWorktreePort(task.id);
    return { ok: true, mode, changedFiles: 0, task: updated };
  }

  if (mode === 'apply') {
    const applied = await applyManagedWorktree(record.id, options);
    await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    releaseWorktreePort(task.id);
    const updated = updateTeamTask(task.id, {
      status: 'done',
      reviewVerdict: 'approved',
      worktreeId: '',
      lastError: '',
    });
    return { ok: true, mode: 'apply', changedFiles: applied.changedFiles || 0, task: updated };
  }

  const finalMessage = String(commitMessage || '').trim() || `feat(team): #${task.seqNo} ${task.title}`;
  const detail = await inspectManagedWorktree(record.id, options);
  if (!detail.changed) {
    await discardManagedWorktree(record.id, { force: true, missingOk: true }, options);
    await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    releaseWorktreePort(task.id);
    const updated = updateTeamTask(task.id, {
      status: 'done',
      reviewVerdict: 'approved',
      worktreeId: '',
      lastError: '',
    });
    return { ok: true, mode, changedFiles: 0, task: updated };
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
        releaseWorktreePort(task.id);
        const updated = updateTeamTask(task.id, {
          status: 'done',
          reviewVerdict: 'approved',
          worktreeId: '',
          lastError: '',
        });
        return {
          ok: true,
          mode: 'merge',
          changedFiles: applied.changedFiles || 0,
          autoStashed,
          stashPopConflict,
          task: updated,
        };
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
    releaseWorktreePort(task.id);
    const updated = updateTeamTask(task.id, {
      status: 'done',
      reviewVerdict: 'approved',
      ...(autoCleanupWorktree ? { worktreeId: '' } : {}),
      lastError: '',
    });
    return {
      ok: true,
      mode: 'merge',
      changedFiles: detail.changedFiles || 0,
      branchName,
      autoStashed,
      stashPopConflict,
      task: updated,
    };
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
    const updated = updateTeamTask(task.id, {
      status: 'done',
      reviewVerdict: 'approved',
      lastError: '',
    });
    return {
      ok: true,
      mode: 'pr',
      branchName,
      changedFiles: detail.changedFiles || 0,
      prTitle,
      prBody,
      task: updated,
    };
  }

  throw new Error('不支持的交付方式');
}

/**
 * Inspect 3-way merge conflicts between the current main branch (`HEAD`) and a
 * task's isolated branch completely in Git's object store (`git merge-tree --write-tree`)
 * without touching any files in the working tree (zero file-watcher reloads).
 */
async function inspectTaskMergeConflicts(taskId, options = {}) {
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  if (!task.worktreeId) {
    return { taskId: task.id, branchName: task.branchName || '', baseBranch: task.baseBranch || '', conflicts: [] };
  }
  const database = options.database || getStudioDatabase();
  const record = database.getManagedWorktree(task.worktreeId);
  if (!record) {
    return { taskId: task.id, branchName: task.branchName || '', baseBranch: task.baseBranch || '', conflicts: [] };
  }
  const branchName = record.branchName || task.branchName;
  const baseBranch = await currentBranchName(record.repositoryRoot) || task.baseBranch || 'HEAD';
  if (!branchName) {
    return { taskId: task.id, branchName: '', baseBranch, conflicts: [] };
  }

  // Ensure any latest worktree edits are committed on the task branch so merge-tree sees them.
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
    return { taskId: task.id, branchName, baseBranch, conflicts: [] };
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
      theirsLabel: `任务 #${task.seqNo} (${branchName})`,
      baseContent,
      oursContent,
      theirsContent,
    });
  }

  return {
    taskId: task.id,
    branchName,
    baseBranch,
    conflicts,
  };
}

async function discardTaskWorktree(taskId, { force = false, markCancelled = false } = {}, options = {}) {
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  const database = options.database || getStudioDatabase();
  const record = task.worktreeId ? database.getManagedWorktree(task.worktreeId) : null;
  if (task.worktreeId) {
    await discardManagedWorktree(task.worktreeId, { force, missingOk: true }, options);
    if (record) {
      await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    }
  }
  releaseWorktreePort(task.id);
  const updated = updateTeamTask(task.id, {
    worktreeId: '',
    branchName: '',
    ...(markCancelled ? { status: 'cancelled' } : {}),
  });
  return { ok: true, task: updated };
}

module.exports = {
  allocateWorktreePort,
  deliverTaskWorktree,
  discardTaskWorktree,
  finalizeTaskWorktree,
  getAllocatedWorktreePort,
  inspectTaskDiff,
  inspectTaskMergeConflicts,
  prepareTaskWorktree,
  readWorktreeSetupStatus,
  runTaskVerification,
  runWorktreeCommand,
  trustWorktreeSetupConfig,
};
