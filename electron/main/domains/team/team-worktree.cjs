const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { promisify } = require('node:util');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { projectDataDirectoryName } = require('../../core/studio-paths.cjs');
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
const { git, commitWorktreeChanges, GIT_TIMEOUT } = require('./team-git.cjs');
const HOOK_TIMEOUT = 180_000;
const MAX_CMD_OUTPUT = 16_000;
function worktreeSetupRelPath() {
  return path.join(projectDataDirectoryName(), 'worktree-setup.json');
}
const TRUST_SETTING_KEY = 'studio.worktreeSetupTrust.v1';

const allocatedPorts = new Map(); // taskId -> number

function slug(value, fallback = 'task') {
  const normalized = String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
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
  const filePath = path.join(resolvedWorkspace, worktreeSetupRelPath());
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
  if (!status.exists) throw new Error(`当前项目不存在 ${projectDataDirectoryName()}/worktree-setup.json`);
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

/**
 * Read-only live Git location of a thread's actual execution directory.
 * Never mutates or rebinds a worktree-isolated thread onto another branch.
 */
async function inspectThreadRuntimeLocation(thread, options = {}) {
  if (!thread?.workspace) return null;
  const database = options.database || getStudioDatabase();
  const defaultIsolation = getTeamSettings().defaultIsolation || 'worktree';
  const isolation = thread.isolation || defaultIsolation;
  const usesWorktree = isolation === 'worktree'
    && thread.kind !== 'orchestrator'
    && thread.kind !== 'race_group';

  if (thread.worktreeId) {
    const record = database.getManagedWorktree(thread.worktreeId);
    if (record && fs.existsSync(record.path)) {
      const liveBranch = (await currentBranchName(record.path)) || record.branchName || thread.branchName || '';
      return {
        kind: 'worktree',
        branch: liveBranch,
        cwd: record.path,
        baseBranch: thread.baseBranch || record.baseBranch || '',
        hadMissingWorktree: false,
      };
    }
  }

  const isGit = await isGitRepository(thread.workspace).catch(() => false);
  if (!isGit) {
    if (thread.worktreeId) {
      return {
        kind: 'worktree_pending',
        branch: '',
        cwd: thread.workspace,
        baseBranch: thread.baseBranch || '',
        hadMissingWorktree: true,
      };
    }
    return null;
  }

  const mainBranch = (await currentBranchName(thread.workspace)) || thread.baseBranch || '';
  if (usesWorktree) {
    return {
      kind: 'worktree_pending',
      branch: mainBranch,
      cwd: thread.workspace,
      baseBranch: mainBranch,
      hadMissingWorktree: Boolean(thread.worktreeId),
    };
  }
  if (!mainBranch) return null;
  return {
    kind: 'shared',
    branch: mainBranch,
    cwd: thread.workspace,
    baseBranch: mainBranch,
    hadMissingWorktree: false,
  };
}

async function runThreadVerification(threadId, { command = '' } = {}, options = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  const setupStatus = readWorktreeSetupStatus(thread.workspace, options);
  let effectiveCommand = typeof command === 'string' ? command.trim() : '';
  if (!effectiveCommand) {
    if (!setupStatus.exists || !setupStatus.config.verifyCommand) {
      throw new Error(`未在 ${projectDataDirectoryName()}/worktree-setup.json 中配置 verifyCommand`);
    }
    if (!setupStatus.trusted) {
      throw new Error(`请先信任 ${projectDataDirectoryName()}/worktree-setup.json 后再执行自动验证命令`);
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
  const completed = await completeManagedWorktree(thread.worktreeId, { status, error }, options);
  if (completed?.status === 'removed') {
    // A read-only run leaves no diff to deliver. Delete only its own unchanged
    // branch, and keep the ref if a user advanced it after the snapshot.
    if (completed.branchName?.startsWith(`pi-team/t${thread.seqNo}-`) && completed.branchName === thread.branchName && completed.baseCommit) {
      await git(completed.repositoryRoot, ['update-ref', '-d', `refs/heads/${completed.branchName}`, completed.baseCommit], { allowFailure: true });
    }
    releaseWorktreePort(thread.id);
    return completed;
  }
  // If AI or user already merged this pi-team/* branch externally (e.g. via bash `git merge`)
  // and left the worktree clean, honor autoCleanupWorktreeOnDelivery by reclaiming it.
  if (
    completed
    && completed.path
    && fs.existsSync(completed.path)
    && completed.repositoryRoot
    && completed.branchName?.startsWith('pi-team/')
    && getTeamSettings().autoCleanupWorktreeOnDelivery !== false
  ) {
    const dirty = (await git(completed.path, ['status', '--porcelain'], { allowFailure: true })).trim();
    if (!dirty) {
      const worktreeHead = (await git(completed.path, ['rev-parse', 'HEAD'], { allowFailure: true })).trim();
      const mainHead = (await git(completed.repositoryRoot, ['rev-parse', 'HEAD'], { allowFailure: true })).trim();
      if (worktreeHead && mainHead && worktreeHead !== completed.baseCommit) {
        let isMerged = false;
        try {
          await git(completed.repositoryRoot, ['merge-base', '--is-ancestor', worktreeHead, mainHead]);
          isMerged = true;
        } catch {
          isMerged = false;
        }
        if (isMerged) {
          await discardManagedWorktree(thread.worktreeId, { force: false, missingOk: true }, options);
          await deleteLocalBranch(completed.repositoryRoot, completed.branchName);
          releaseWorktreePort(thread.id);
          return {
            ...completed,
            status: 'removed',
            mergedExternally: true,
            changedFiles: 0,
            totalAdded: 0,
            totalRemoved: 0,
          };
        }
      }
    }
  }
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
  const detail = await inspectManagedWorktree(thread.worktreeId, {
    ...options,
    includePatch: options.summaryOnly !== true,
    includeSize: false,
  });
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

async function resolveSquashConflicts(root, conflicts, resolvedFiles, conflictStrategy) {
  const hasResolvedMap = resolvedFiles && typeof resolvedFiles === 'object' && !Array.isArray(resolvedFiles);
  if (hasResolvedMap) {
    const repoRootResolved = path.resolve(root);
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
        await git(root, ['--literal-pathspecs', 'rm', '-f', '--', file]);
      } else {
        fs.mkdirSync(path.dirname(absTarget), { recursive: true });
        fs.writeFileSync(absTarget, String(content), 'utf8');
        await git(root, ['--literal-pathspecs', 'add', '--', file]);
      }
    }
    if (unresolved.length > 0) {
      throw new Error(`仍有 ${unresolved.length} 个冲突文件未解决：${unresolved.slice(0, 4).join('、')}`);
    }
  } else if (conflictStrategy === 'theirs') {
    for (const file of conflicts) {
      try {
        await git(root, ['--literal-pathspecs', 'checkout', '--theirs', '--', file]);
      } catch (error) {
        if ((await git(root, ['--literal-pathspecs', 'ls-files', '-u', '--', file])).includes(' 3\t')) throw error;
        await git(root, ['--literal-pathspecs', 'rm', '-f', '--', file]);
        continue;
      }
      await git(root, ['--literal-pathspecs', 'add', '--', file]);
    }
  } else {
    const fileList = `${conflicts.length} 个文件：${conflicts.slice(0, 4).join('、')}${conflicts.length > 4 ? ' 等' : ''}`;
    throw new Error(`合并存在冲突（${fileList}）`);
  }
}

// Worktrees can run in parallel, but squash/commit and stash restoration share
// the main index. Serialize the entire delivery, including failure cleanup.
const deliveryQueues = new Map();

async function deliverThreadWorktree(threadId, input = {}, options = {}) {
  const task = getThread(threadId);
  if (!task?.worktreeId) return runDelivery(threadId, input, options);
  const record = (options.database || getStudioDatabase()).getManagedWorktree(task.worktreeId);
  if (!record) throw new Error('找不到任务工作树，请检查变更后再交付');
  const root = fs.realpathSync(record.repositoryRoot);
  const previous = deliveryQueues.get(root) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => {
    if (getThread(threadId)?.worktreeId !== task.worktreeId) throw new Error('工作树已变化，请刷新后再交付');
    return runDelivery(threadId, input, options);
  });
  deliveryQueues.set(root, current);
  try {
    return await current;
  } finally {
    if (deliveryQueues.get(root) === current) deliveryQueues.delete(root);
  }
}

async function runDelivery(
  threadId,
  { mode = 'merge', commitMessage = '', conflictStrategy = 'abort', resolvedFiles = null } = {},
  options = {},
) {
  const task = getThread(threadId);
  if (!task) throw new Error('线程不存在');
  if (task.displayState === 'running' && !options.validate) {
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
    if (!options.validate) setProjectDefaultDelivery(task.workspace, mode);
    return { ok: true, mode, changedFiles, thread: updated, ...details };
  }

  if (options.validate) await options.validate();
  if (!task.worktreeId && options.validate) throw new Error('集成工作树已失效，未合并');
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
    if (options.validate) throw new Error('集成变更已失效，未合并');
    await discardManagedWorktree(record.id, { force: true, missingOk: true }, options);
    await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    return finish(0, true);
  }

  if (mode === 'merge') {
    const root = record.repositoryRoot;
    const taskFiles = (detail.files || []).map((f) => f.path).filter(Boolean);
    const branchName = record.branchName || task.branchName;
    if (branchName && !options.validate) await commitWorktreeChanges(record.path, finalMessage);
    if ((await git(root, ['ls-files', '-u'])).length) throw new Error('请先解决主工作区的冲突');

    // Keep both halves of partially staged files together. Unrelated unstaged
    // files must stay on disk, including during a failed squash.
    const staged = (await git(root, ['diff', '--cached', '--name-only', '--no-renames', '-z'])).split('\0').filter(Boolean);
    const dirty = taskFiles.length
      ? await git(root, ['--literal-pathspecs', 'status', '--porcelain', '-z', '--no-renames', '-uall', '--', ...taskFiles])
      : '';
    const paths = [...new Set([...staged, ...dirty.split('\0').filter(Boolean).map(entry => entry.slice(3))])];
    const stashHead = async () => (await git(root, ['rev-parse', '--verify', 'refs/stash'], { allowFailure: true })).trim();
    let stashId = '';
    let stashPopConflict = false;
    let squashStarted = false;
    let autoCleanupWorktree = true;
    let changedFiles = detail.changedFiles || 0;
    if (options.validate && paths.length) throw new Error('主工作区已有改动，已取消自动合并');
    if (paths.length) {
      const before = await stashHead();
      await git(root, ['--literal-pathspecs', 'stash', 'push', '--include-untracked', '-m', `pi-studio-auto-stash-t${task.seqNo}`, '--', ...paths]);
      stashId = await stashHead();
      if (!stashId || stashId === before) throw new Error('无法暂存主工作区改动，已停止合并');
    }

    try {
      if (!branchName) {
        const applied = await applyManagedWorktree(record.id, options);
        changedFiles = applied.changedFiles || 0;
        if (taskFiles.length) {
          await git(root, ['--literal-pathspecs', 'add', '--', ...taskFiles]);
          await git(root, [
            '-c', 'user.name=Weave Team',
            '-c', 'user.email=team@pi-studio.local',
            'commit', '-m', finalMessage,
          ]);
        }
      } else {
        try {
          if (options.validate) await options.validate();
          await git(root, ['merge', '--squash', ...(options.validate ? ['--no-overwrite-ignore'] : []), options.candidate || branchName]);
          squashStarted = true;
        } catch (error) {
          const conflicts = (await git(record.repositoryRoot, ['diff', '--name-only', '-z', '--diff-filter=U']))
            .split('\0')
            .filter(Boolean);
          if (!conflicts.length) throw error;
          squashStarted = true;
          await resolveSquashConflicts(root, conflicts, resolvedFiles, conflictStrategy);
        }
        if (options.validate) {
          // Do not commit or reset an index changed concurrently by another writer.
          squashStarted = false;
          const [index, reviewed, head, branch] = await Promise.all([
            git(root, ['write-tree']), git(root, ['rev-parse', options.candidate + '^{tree}']),
            git(root, ['rev-parse', 'HEAD']), git(root, ['symbolic-ref', '--short', 'HEAD']),
          ]);
          if (index !== reviewed || head.trim() !== record.baseCommit || branch.trim() !== options.targetBranch) {
            throw new Error('待提交内容或目标分支已变化，请检查主工作区暂存区');
          }
          squashStarted = true;
        }
        const stagedAfterSquash = (await git(record.repositoryRoot, ['diff', '--cached', '--name-only'])).trim();
        if (stagedAfterSquash) {
          await git(record.repositoryRoot, [
            '-c', 'user.name=Weave Team',
            '-c', 'user.email=team@pi-studio.local',
            'commit',
            '-m', finalMessage,
          ]);
        }
        squashStarted = false;
        try {
          autoCleanupWorktree = getTeamSettings().autoCleanupWorktreeOnDelivery !== false;
        } catch {
          autoCleanupWorktree = true;
        }
        if (autoCleanupWorktree) {
          await discardManagedWorktree(record.id, { force: true, missingOk: true }, options);
          await deleteLocalBranch(record.repositoryRoot, branchName);
        }
      }
    } catch (error) {
      if (squashStarted) await git(root, ['reset', '--merge']);
      throw error;
    } finally {
      if (stashId) {
        try {
          if (await stashHead() !== stashId) throw new Error('stash 已变化');
          await git(root, ['stash', 'pop', '--index']);
        } catch {
          stashPopConflict = true;
          appendThreadEvent(task.id, {
            kind: 'system_notice', resolved: true,
            content: `主工作区改动未能自动恢复，请检查 git stash list 中的 pi-studio-auto-stash-t${task.seqNo}。`,
          });
        }
      }
    }
    return finish(changedFiles, autoCleanupWorktree, { branchName, autoStashed: !!stashId, stashPopConflict });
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
  inspectThreadRuntimeLocation,
  prepareThreadWorktree,
  readWorktreeSetupStatus,
  resolveThreadExecutionCwd,
  runThreadVerification,
  runThreadWorktreeCommand,
  trustWorktreeSetupConfig,
};
