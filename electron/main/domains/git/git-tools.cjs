'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const remoteTools = require('./git-remotes.cjs');
const { resolveGitRepository } = require('./git-repositories.cjs');
const { previewGitVersion } = require('./git-file-preview.cjs');
const exec = promisify(execFile);
const locks = new Set();
const conflictCodes = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const diffFlags = ['--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short'];
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const pageSize = 60;

function gitError(err, remote) {
  const detail = String(err.stderr || '');
  if (/authentication failed|permission denied|could not read (?:username|password)|terminal prompts disabled|access denied|returned error: (401|403)|publickey/i.test(detail)) {
    return new Error('远程认证失败。请检查此远程的 Git 凭据或 SSH 密钥，然后重试。');
  }
  if (/CONFLICT|automatic merge failed|unmerged files/i.test(detail + err.stdout)) return new Error('存在合并冲突。请在工作区解决冲突文件，暂存后提交合并。');
  if (/would be overwritten|would be lost/i.test(detail)) return new Error('本地修改会被覆盖。请先提交这些修改，或在终端中暂存到 stash，再重试。');
  if (/already (checked out|used by worktree)/i.test(detail)) return new Error('该分支已由另一工作树使用。');
  if (/stale info|stale lease/i.test(detail)) return new Error('远程分支已变化，请重新预览后推送。');
  if (/non-fast-forward|fetch first|not possible to fast-forward/i.test(detail)) return new Error('本地与远程历史已分叉。请先获取并审阅远程提交。');
  if (/couldn't find remote ref/i.test(detail)) return new Error('远程尚无该分支。首次发布请先推送。');
  if (err.killed) return new Error('Git 操作超时，请刷新仓库状态后再试。');
  if (remote) return new Error('远程操作失败。请检查网络、远程地址及访问权限，再刷新仓库状态。');
  // Never include the spawned command or arbitrary hook output in the renderer.
  if (/author identity unknown|please tell me who you are/i.test(detail)) return new Error('请先配置 Git 提交者姓名和邮箱。');
  if (/index\.lock/i.test(detail)) return new Error('另一个 Git 操作正在使用暂存区，请稍后重试。');
  if (/nothing to commit/i.test(detail + err.stdout)) return new Error('没有可提交的暂存修改。');
  if (/already exists/i.test(detail)) return new Error('同名分支已存在。');
  if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return new Error('结果过大，请缩小查询范围。');
  return new Error('Git 操作未完成。请刷新状态，并检查仓库配置及 Git 钩子。');
}

async function run(cwd, args, { allowed = [], remote = false, patch = false, paths, bytes } = {}) {
  try {
    const processResult = exec('git', ['--no-pager', '--literal-pathspecs', ...args], {
      cwd, encoding: bytes ? 'buffer' : 'utf8', windowsHide: true, timeout: remote ? 120_000 : 30_000,
      maxBuffer: bytes || (patch ? 256 * 1024 : 16 * 1024 * 1024),
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no',
        ...(remote ? { GIT_ALLOW_PROTOCOL: process.env.GIT_ALLOW_PROTOCOL || 'http:https:ssh:git:file' } : {}) },
    });
    processResult.child.stdin.on('error', () => { /* Git reports command failures through its exit status. */ });
    processResult.child.stdin.end(paths ? paths.join('\0') + '\0' : undefined);
    return (await processResult).stdout;
  } catch (err) {
    if (bytes && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && Buffer.isBuffer(err.stdout) && err.stdout.length >= bytes) return err.stdout.subarray(0, bytes);
    if (allowed.includes(err.code) || (patch && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) return err.stdout || '';
    throw gitError(err, remote);
  }
}

function lines(output) { return output.split(/\r?\n/).filter(Boolean); }
function fields(output) { const values = output.split('\0'); values.pop(); return values; }
function requireOid(hash) {
  if (typeof hash !== 'string' || !oidPattern.test(hash)) throw new Error('提交标识无效。');
  return hash;
}
async function head(cwd) {
  const [ref, oid] = await Promise.all([
    run(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowed: [1] }),
    run(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowed: [1] }),
  ]);
  return { branch: ref.trimEnd(), head: oid.trimEnd() };
}

async function statusRecords(cwd, paths = [], trackedOnly = false) {
  return run(cwd, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--renames', trackedOnly ? '-uno' : '-uall', '--', ...paths]);
}
function parseChanges(output) {
  const records = fields(output);
  const files = [];
  for (let i = 0; i < records.length; i++) {
    const code = records[i].slice(0, 2);
    const file = { path: records[i].slice(3), index: code[0], worktree: code[1], conflict: conflictCodes.has(code) };
    if (/[RC]/.test(code)) file.previousPath = records[++i];
    files.push(file);
  }
  return files;
}
async function branches(cwd, currentBranch) {
  const format = '%(refname)%00%(objectname)%00%(worktreepath)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)';
  const fields = currentBranch ? format + '%00%(upstream:track,nobracket)' : format;
  const refs = currentBranch ? ['refs/heads/' + currentBranch] : ['refs/heads', 'refs/remotes'];
  const rows = lines(await run(cwd, ['for-each-ref', '--sort=refname', '--format=' + fields, ...refs]));
  return rows.flatMap(row => {
    const [ref, head, worktree, symbolic, upstreamRemote, upstreamRef, track] = row.split('\0');
    if (symbolic) return [];
    const remote = ref.startsWith('refs/remotes/');
    return [{ name: ref.slice(remote ? 13 : 11), head, remote, worktree, upstreamRemote, upstreamBranch: upstreamRef.replace(/^refs\/heads\//, ''),
      ahead: Number(/ahead (\d+)/.exec(track)?.[1] || 0), behind: Number(/behind (\d+)/.exec(track)?.[1] || 0), gone: track === 'gone' }];
  });
}
async function stagedVersion(cwd) {
  const entries = await run(cwd, ['diff', '--cached', '--raw', '-z', '--no-abbrev', '--no-renames', '--']);
  return createHash('sha256').update(entries).digest('hex');
}
async function state(cwd, input) {
  const summary = input.summaryOnly === true;
  const [position, raw, remotes, merge, rebaseMerge, rebaseApply, indexVersion, stashRaw, lastMsg] = await Promise.all([
    head(cwd), summary ? '' : statusRecords(cwd), run(cwd, ['remote']),
    run(cwd, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { allowed: [1] }),
    run(cwd, ['rev-parse', '--verify', '--quiet', 'REBASE_HEAD'], { allowed: [1] }),
    run(cwd, ['rev-parse', '--git-path', 'rebase-apply'], { allowed: [1] }),
    summary ? '' : stagedVersion(cwd),
    run(cwd, ['stash', 'list', '--format=%gd'], { allowed: [1] }),
    run(cwd, ['log', '-1', '--format=%B'], { allowed: [1, 128] }),
  ]);
  let rebasing = Boolean(rebaseMerge.trim());
  if (!rebasing && rebaseApply.trim()) {
    const applyPath = path.resolve(cwd, rebaseApply.trim());
    rebasing = await fs.stat(applyPath).then(() => true, () => false);
  }
  const filesVersion = summary ? '' : createHash('sha256').update(raw).digest('hex');
  const filesUnchanged = !summary && filesVersion === input.knownFilesVersion;
  const files = summary && merge ? parseChanges(await statusRecords(cwd, [], true)).filter(f => f.conflict)
    : filesUnchanged ? [] : parseChanges(raw);
  const current = position.branch && (await branches(cwd, position.branch)).find(ref => ref.name === position.branch);
  return {
    ...position, root: cwd, files, filesVersion, filesUnchanged, indexVersion, remotes: lines(remotes),
    merging: Boolean(merge.trim()), mergeHead: merge.trim(),
    rebasing,
    stashCount: lines(stashRaw).length,
    lastCommitMessage: lastMsg.trimEnd(),
    upstreamRemote: current?.upstreamRemote || '', upstreamBranch: current?.upstreamBranch || '',
    ahead: current?.ahead || 0, behind: current?.behind || 0, gone: current?.gone || false,
  };
}

async function listStashes(cwd) {
  const raw = await run(cwd, ['stash', 'list', '--format=%gd%x00%H%x00%aI%x00%gs'], { allowed: [1] });
  const entries = lines(raw).map((line) => {
    const [ref, hash, date, ...msg] = line.split('\0');
    return { ref, hash, date, message: msg.join(' ') };
  });
  return { entries };
}

async function history(cwd, input) {
  let offset = input.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('历史分页无效。');
  const query = String(input.query || '').trim().slice(0, 300);
  const branchFilter = typeof input.branch === 'string' ? input.branch.trim() : '';
  const refs = [];
  const match = /^[a-f0-9]{4,64}$/i.test(query) && (await run(cwd, ['rev-parse', '--verify', '--quiet', query + '^{commit}'], { allowed: [1] })).trim();
  let total = 1;
  if (match && oidPattern.test(match)) refs.push(match);
  else {
    if (query) refs.push('--fixed-strings', '--regexp-ignore-case', '--grep=' + query);
    if (branchFilter === '__current__') {
      const current = (await run(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowed: [1] })).trim();
      if (current) refs.push('HEAD');
      else return { rows: [], total: 0, pageSize, offset: 0, more: false };
    } else if (branchFilter && branchFilter !== '__all__') {
      const verified = (await run(cwd, ['rev-parse', '--verify', '--quiet', branchFilter + '^{commit}'], { allowed: [1] })).trim();
      if (!verified) throw new Error('所选分支不存在，请刷新。');
      refs.push(branchFilter);
    } else {
      refs.push('--branches', '--remotes', '--tags');
      const current = (await run(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowed: [1] })).trim();
      if (current) refs.push(current);
    }
    total = Number((await run(cwd, ['rev-list', '--count', ...refs, '--'])).trim());
  }
  offset = Math.min(offset, Math.max(0, Math.ceil(total / pageSize) - 1) * pageSize);
  const args = ['log', '--graph', '--no-color', '--no-show-signature', '--no-notes', '--decorate=short', '--format=%x00%H%x00%an%x00%aI%x00%D%x00%s', '--max-count=' + (match ? 1 : pageSize), '--skip=' + offset, ...refs];
  const rows = [];
  for (const line of lines(await run(cwd, [...args, '--']))) {
    const [graph, hash, author, date, refStr, ...subject] = line.split('\0');
    if (hash) rows.push({ graph, hash, author, date, refs: refStr, subject: subject.join(' '), connectors: [] });
    else if (rows.length) rows.at(-1).connectors.push(graph);
  }
  return { rows, total, pageSize, offset, more: offset + pageSize < total };
}

async function commitInfo(cwd, hash, paths = []) {
  requireOid(hash);
  const [oid, parents, author, email, date, message] = (await run(cwd, ['show', '--no-patch', '--no-notes', '--no-show-signature', '--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%B', hash, '--'])).split('\0');
  const parent = parents.split(' ')[0];
  const entries = fields(await run(cwd, ['diff-tree', '--no-commit-id', '--name-status', '-z', '-r', '-M', '--root', ...(parent ? [parent] : []), hash, '--', ...paths]));
  const files = [];
  for (let i = 0; i < entries.length;) {
    const code = entries[i++], first = entries[i++];
    files.push(/^[RC]/.test(code) ? { code, previousPath: first, path: entries[i++] } : { code, path: first });
  }
  return { hash: oid, parents: parents.split(' ').filter(Boolean), author, email, date, message: message.trimEnd(), files };
}

function forLayer(file, layer) {
  return layer === 'index' ? !file.conflict && ![' ', '?'].includes(file.index) : file.conflict || file.worktree !== ' ';
}
function filePaths(file, code) { return file.previousPath && /[RC]/.test(code) ? [file.previousPath, file.path] : [file.path]; }
async function resolveChange(cwd, input) {
  let args, code, before, after;
  const paths = [input.path, ...(input.previousPath ? [input.previousPath] : [])];
  if (paths.some(p => typeof p !== 'string' || !p || p.includes('\0') || path.isAbsolute(p) || p.split('/').includes('..'))) throw new Error('文件路径无效。');
  if (input.layer === 'commit') {
    const commit = await commitInfo(cwd, input.hash, 'previousPath' in input ? paths : []);
    const file = commit.files.find(f => f.path === input.path);
    if (!file) throw new Error('该提交没有此文件。');
    code = file.code;
    before = { path: file.previousPath || file.path, tree: commit.parents[0] };
    after = { path: file.path, tree: commit.hash };
    args = commit.parents.length ? ['diff', ...diffFlags, '-M', commit.parents[0], commit.hash] : ['show', '--format=', '--root', ...diffFlags, commit.hash];
    args.push('--', ...filePaths(file, code));
  } else {
    if (!['index', 'worktree'].includes(input.layer)) throw new Error('差异来源无效。');
    let file = parseChanges(await statusRecords(cwd, paths)).find(f => f.path === input.path && forLayer(f, input.layer));
    // Git classifies an index rename as an addition when only its destination is in the pathspec.
    if (input.layer === 'index' && file?.index === 'A' && !('previousPath' in input)) {
      file = parseChanges(await statusRecords(cwd, [], true)).find(f => f.path === input.path);
    }
    if (!file) throw new Error('文件状态已变化，请刷新。');
    code = input.layer === 'index' ? file.index : file.worktree;
    const previousPath = /[RC]/.test(code) && file.previousPath || file.path;
    if (input.layer === 'index') {
      before = { path: previousPath, tree: 'HEAD' };
      after = { path: file.path, stage: 0 };
    } else {
      const conflict = file.index + file.worktree;
      const stage = !file.conflict ? 0 : conflict === 'DD' ? 1 : ['UA', 'DU'].includes(conflict) ? 3 : 2;
      before = { path: previousPath, stage };
      after = { path: file.path, working: true };
    }
    if (code === '?') {
      const stat = await fs.lstat(path.join(cwd, file.path));
      if (stat.isDirectory()) return { code, after };
      if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error('此项没有可展示的文本差异。');
    }
    let comparison = [];
    if (input.layer === 'index') comparison = ['--cached'];
    else if (file.conflict) {
      comparison = [before.stage === 1 ? '--base' : before.stage === 3 ? '--theirs' : '--ours'];
      const exists = await fs.lstat(path.join(cwd, file.path)).then(() => true, err => {
        if (err.code === 'ENOENT') return false;
        throw err;
      });
      return { args: ['diff', ...diffFlags, ...comparison, '--', file.path], code: 'U', before, after: exists ? after : undefined };
    }
    args = code === '?' ? ['diff', '--no-index', ...diffFlags, '--', '/dev/null', file.path]
      : ['diff', ...diffFlags, ...comparison, '--', ...filePaths(file, code)];
  }
  return { args, code, before: ['A', '?'].includes(code[0]) ? undefined : before, after: code === 'D' ? undefined : after };
}

async function diff(cwd, input) {
  const { args, code, before, after } = await resolveChange(cwd, input);
  const raw = args ? await run(cwd, args, { allowed: code === '?' ? [1] : [], patch: true }) : '嵌套 Git 仓库';
  const limit = 80_000;
  const patch = raw.slice(0, limit);
  const binary = /^Binary files .* differ$/m.test(patch);
  const changedLines = patch.split('\n');
  const hunk = changedLines.findIndex(line => line.startsWith('@@ '));
  const content = hunk < 0 ? [] : changedLines.slice(hunk);
  return { path: input.path, label: input.path, status: ['A','?'].includes(code) ? 'added' : code === 'D' ? 'deleted' : 'modified',
    sides: [before && 'before', after && 'after'].filter(Boolean),
    ...(before?.stage ? { beforeStage: before.stage } : {}),
    previewVersion: createHash('sha256').update(raw).digest('hex'),
    binary, patch, truncated: raw.length > limit, completeCounts: !binary && raw.length <= limit,
    added: content.filter(l => l.startsWith('+')).length, removed: content.filter(l => l.startsWith('-')).length };
}

async function gitRead(cwd, input) {
  const root = await resolveGitRepository(cwd, input?.repository);
  switch (input?.kind) {
    case 'state': return state(root, input);
    case 'branches': return { ...await head(root), branches: await branches(root), root };
    case 'stashList': return listStashes(root);
    case 'history': return history(root, input);
    case 'detail': return commitInfo(root, input.hash);
    case 'diff': return diff(root, input);
    case 'preview': {
      const change = await resolveChange(root, input);
      const version = input.side === 'before' ? change.before : input.side === 'after' ? change.after : undefined;
      if (!version) throw new Error('该文件在所选版本中不存在。');
      return previewGitVersion(run, root, version);
    }
    case 'remoteInfo': return (await remoteTools.remoteConfig(run, root, input.remote)).info;
    case 'syncCommits': return remoteTools.commitPage(run, root, input);
    case 'syncPreview': {
      const position = await head(root);
      const current = position.branch && (await branches(root, position.branch)).find(b => b.name === position.branch);
      return remoteTools.preview(run, root, position, current, input);
    }
    default: throw new Error('未知的 Git 查询。');
  }
}

async function validateBranch(root, name) {
  if (typeof name !== 'string' || !name || name.length > 1024 || name.startsWith('-') || /[\x00-\x1f]/.test(name)) throw new Error('分支名称无效。');
  const checked = await run(root, ['check-ref-format', '--branch', name], { allowed: [128, 1] });
  if (checked.trimEnd() !== name) throw new Error('分支名称无效。');
}

function assertSafeRelativePaths(paths) {
  if (!Array.isArray(paths) || !paths.length) throw new Error('请选择文件。');
  for (const p of paths) {
    if (typeof p !== 'string' || !p || p.includes('\0') || path.isAbsolute(p) || p.split(/[\\/]/).includes('..')) {
      throw new Error('文件路径无效。');
    }
  }
}

function assertStashRef(ref) {
  if (typeof ref !== 'string' || !/^stash@\{\d+\}$/.test(ref)) throw new Error('Stash 标识无效。');
  return ref;
}

async function resolveTargetRef(root, name, remoteBranch) {
  const refs = await branches(root);
  const found = refs.find((b) => b.name === name && b.remote === (remoteBranch === true));
  if (!found) throw new Error('目标分支不存在，请刷新。');
  return { ref: found, allRefs: refs };
}

async function changeBranch(root, input) {
  const name = input.name;
  await validateBranch(root, name);
  if (input.kind === 'create') {
    const startPoint = typeof input.startPoint === 'string' ? input.startPoint.trim() : '';
    if (startPoint) {
      const resolved = (await run(root, ['rev-parse', '--verify', '--quiet', startPoint + '^{commit}'], { allowed: [1] })).trim();
      if (!resolved) throw new Error('基准分支或提交不存在，请刷新。');
      await run(root, ['switch', '-c', name, startPoint]);
    } else {
      await run(root, ['switch', '-c', name]);
    }
  } else {
    const { ref: initialRef, allRefs: refs } = await resolveTargetRef(root, name, input.remoteBranch);
    let ref = initialRef;
    if (ref.remote) {
      const tracking = refs.filter(b => !b.remote && b.upstreamRemote + '/' + b.upstreamBranch === name);
      if (tracking.length > 1) throw new Error('多个本地分支跟踪此远程分支，请从本地分支列表中选择。');
      if (tracking.length) ref = tracking[0];
    }
    if (ref.worktree && path.resolve(ref.worktree) !== root) throw new Error('分支已由另一工作树使用：' + ref.worktree);
    await run(root, ref.remote ? ['switch', '--track', 'refs/remotes/' + ref.name] : ['switch', '--no-guess', '--', ref.name]);
  }
}

async function smartSwitchBranch(root, input) {
  const dirty = parseChanges(await statusRecords(root)).length > 0;
  if (!dirty) return changeBranch(root, { ...input, kind: 'switch' });
  const beforeCount = (await listStashes(root)).entries.length;
  await run(root, ['stash', 'push', '-u', '-m', `Pi Studio Smart Checkout → ${input.name}`]);
  const stashed = (await listStashes(root)).entries.length > beforeCount;
  try {
    await changeBranch(root, { ...input, kind: 'switch' });
  } catch (err) {
    if (stashed) {
      try { await run(root, ['stash', 'pop', 'stash@{0}']); } catch { /* leave stash intact for manual recovery */ }
    }
    throw err;
  }
  if (stashed) {
    try {
      await run(root, ['stash', 'pop', 'stash@{0}']);
    } catch {
      throw new Error('已切换到目标分支，但恢复暂存修改时发生冲突，请在「变更」面板中处理。');
    }
  }
}

async function rollbackPaths(root, input, options = {}) {
  assertSafeRelativePaths(input.paths);
  const current = parseChanges(await statusRecords(root));
  const wanted = new Set(input.paths);
  const matched = current.filter((file) => wanted.has(file.path));
  if (!matched.length) throw new Error('所选文件没有可回滚的修改。');
  const untracked = matched.filter((f) => f.index === '?' && f.worktree === '?');
  const tracked = matched.filter((f) => !(f.index === '?' && f.worktree === '?'));
  const trash = options.trashItem;
  for (const file of untracked) {
    const abs = path.resolve(root, file.path);
    if (!abs.startsWith(root + path.sep)) throw new Error('文件路径越界。');
    if (typeof trash === 'function') await trash(abs);
    else await fs.rm(abs, { recursive: true, force: true });
  }
  if (tracked.length) {
    const pos = await head(root);
    const addedOnly = tracked.filter((f) => f.index === 'A');
    const existingInHead = tracked.filter((f) => f.index !== 'A');
    if (addedOnly.length) {
      const paths = addedOnly.map((f) => f.path);
      await run(root, ['rm', '-f', '--cached', '--pathspec-from-file=-', '--pathspec-file-nul'], { paths });
      for (const file of addedOnly) {
        const abs = path.resolve(root, file.path);
        if (!abs.startsWith(root + path.sep)) continue;
        if (typeof trash === 'function') await trash(abs).catch(() => {});
        else await fs.rm(abs, { recursive: true, force: true }).catch(() => {});
      }
    }
    if (existingInHead.length) {
      const paths = existingInHead.flatMap((f) => filePaths(f, f.index !== ' ' ? f.index : f.worktree));
      if (pos.head) {
        await run(root, ['checkout', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'], { paths });
      } else {
        await run(root, ['checkout', '--pathspec-from-file=-', '--pathspec-file-nul'], { paths });
      }
    }
  }
}

async function addToGitignore(root, input) {
  assertSafeRelativePaths(input.paths);
  const gitignorePath = path.join(root, '.gitignore');
  const existing = await fs.readFile(gitignorePath, 'utf8').catch((err) => {
    if (err.code === 'ENOENT') return '';
    throw err;
  });
  const currentLines = new Set(existing.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  const toAdd = [];
  for (const p of input.paths) {
    const normalized = p.replaceAll('\\', '/');
    if (!currentLines.has(normalized)) {
      currentLines.add(normalized);
      toAdd.push(normalized);
    }
  }
  if (!toAdd.length) return;
  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  await fs.writeFile(gitignorePath, `${existing}${prefix}${toAdd.join('\n')}\n`, 'utf8');
}

async function write(root, input, options = {}) {
  const position = await head(root);
  if (input.head !== undefined || input.branch !== undefined) {
    if (position.head !== input.head || position.branch !== input.branch) {
      throw new Error('当前分支或提交已变化，请刷新后重试。');
    }
  }
  switch (input.kind) {
    case 'create': case 'switch': return changeBranch(root, input);
    case 'smartSwitch': return smartSwitchBranch(root, input);
    case 'branchRename': {
      await validateBranch(root, input.oldName);
      await validateBranch(root, input.newName);
      if (input.oldName === input.newName) return;
      return run(root, ['branch', '-m', '--', input.oldName, input.newName]);
    }
    case 'branchDelete': {
      await validateBranch(root, input.name);
      if (input.name === position.branch) throw new Error('不能删除当前所在分支，请先切换到其他分支。');
      const { ref } = await resolveTargetRef(root, input.name, false);
      if (ref.worktree) throw new Error('分支已由工作树使用，无法删除：' + ref.worktree);
      return run(root, ['branch', input.force ? '-D' : '-d', '--', input.name]);
    }
    case 'merge': {
      const { ref } = await resolveTargetRef(root, input.name, input.remoteBranch);
      const target = ref.remote ? 'refs/remotes/' + ref.name : ref.name;
      if (!ref.remote && ref.name === position.branch) throw new Error('不能将当前分支合并到自身。');
      return run(root, ['merge', '--', target]);
    }
    case 'rebase': {
      const { ref } = await resolveTargetRef(root, input.name, input.remoteBranch);
      const target = ref.remote ? 'refs/remotes/' + ref.name : ref.name;
      if (!ref.remote && ref.name === position.branch) throw new Error('不能将当前分支变基到自身。');
      return run(root, ['rebase', '--', target]);
    }
    case 'abortRebase':
      return run(root, ['rebase', '--abort']);
    case 'stage': case 'unstage': {
      const stage = input.kind === 'stage';
      const available = parseChanges(await statusRecords(root, [], !stage)).filter(file => forLayer(file, stage ? 'worktree' : 'index'));
      if (!Array.isArray(input.paths) || !input.paths.length) throw new Error('请选择文件。');
      const wanted = new Set(input.paths);
      const selected = available.filter(file => wanted.has(file.path));
      if (selected.length !== wanted.size) throw new Error('文件状态已变化，请刷新。');
      const paths = selected.flatMap(file => filePaths(file, stage ? file.worktree : file.index));
      const args = stage ? ['add', '-A'] : position.head ? ['reset', '-q', 'HEAD'] : ['rm', '--cached', '-q', '-f'];
      return run(root, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { paths });
    }
    case 'rollback':
      return rollbackPaths(root, input, options);
    case 'addToGitignore':
      return addToGitignore(root, input);
    case 'stashPush': {
      const message = typeof input.message === 'string' ? input.message.trim().slice(0, 200) : '';
      const args = ['stash', 'push', '-u'];
      if (message) args.push('-m', message);
      if (Array.isArray(input.paths) && input.paths.length) {
        assertSafeRelativePaths(input.paths);
        args.push('--', ...input.paths);
      }
      return run(root, args);
    }
    case 'stashPop':
      return run(root, ['stash', 'pop', assertStashRef(input.ref || 'stash@{0}')]);
    case 'stashApply':
      return run(root, ['stash', 'apply', assertStashRef(input.ref || 'stash@{0}')]);
    case 'stashDrop':
      return run(root, ['stash', 'drop', assertStashRef(input.ref)]);
    case 'commit': {
      if (typeof input.message !== 'string' || !input.message.trim() || input.message.length > 32_000) throw new Error('请输入有效的提交说明。');
      if (input.indexVersion !== undefined && input.indexVersion !== await stagedVersion(root)) throw new Error('暂存内容已变化，请重新审阅后提交。');
      const commitArgs = ['commit'];
      if (input.amend) commitArgs.push('--amend');
      commitArgs.push('-m', input.message);
      await run(root, commitArgs);
      if (input.push) {
        const latest = await head(root);
        const current = latest.branch && (await branches(root, latest.branch)).find((b) => b.name === latest.branch);
        if (current?.upstreamRemote) {
          await run(root, ['push', '--', current.upstreamRemote, latest.branch], { remote: true });
        } else {
          const allRemotes = lines(await run(root, ['remote']));
          if (allRemotes.length === 1 && latest.branch) {
            await run(root, ['push', '-u', '--', allRemotes[0], latest.branch], { remote: true });
          } else {
            throw new Error('提交成功，但当前分支尚未绑定远程上游，请前往「远程同步」推送。');
          }
        }
      }
      return;
    }
    case 'cherryPick': {
      requireOid(input.hash);
      return run(root, ['cherry-pick', input.hash]);
    }
    case 'revertCommit': {
      requireOid(input.hash);
      return run(root, ['revert', '--no-edit', input.hash]);
    }
    case 'resetBranch': {
      requireOid(input.hash);
      const mode = input.mode;
      if (!['soft', 'mixed', 'hard'].includes(mode)) throw new Error('重置模式无效。');
      return run(root, ['reset', `--${mode}`, input.hash]);
    }
    case 'checkoutCommit': {
      requireOid(input.hash);
      return run(root, ['switch', '--detach', input.hash]);
    }
    case 'createBranchAt': {
      requireOid(input.hash);
      return changeBranch(root, { kind: 'create', name: input.name, startPoint: input.hash });
    }
    case 'abortMerge': {
      const merging = (await run(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { allowed: [1] })).trim();
      if (!merging || merging !== input.mergeHead) throw new Error('当前合并已变化，请刷新后重试。');
      return run(root, ['merge', '--abort']);
    }
    case 'remoteAdd': case 'remoteEdit': case 'remoteRename': case 'remoteRemove':
      return remoteTools.manageRemote(run, root, input);
    case 'fetch': {
      if (input.remote) {
        await remoteTools.requireRemote(run, root, input.remote);
        return run(root, ['fetch', '--', input.remote], { remote: true });
      }
      return run(root, ['fetch', '--all', '--prune'], { remote: true });
    }
    case 'quickPull': {
      if (!position.branch) throw new Error('游离 HEAD 状态无法直接拉取，请先切换到分支。');
      return run(root, ['pull', '--ff-only'], { remote: true });
    }
    case 'quickPush': {
      if (!position.branch) throw new Error('游离 HEAD 状态无法直接推送，请先切换到分支。');
      const current = (await branches(root, position.branch)).find((b) => b.name === position.branch);
      if (current?.upstreamRemote) {
        return run(root, ['push', '--', current.upstreamRemote, position.branch], { remote: true });
      }
      const allRemotes = lines(await run(root, ['remote']));
      if (allRemotes.length === 1) {
        return run(root, ['push', '-u', '--', allRemotes[0], position.branch], { remote: true });
      }
      throw new Error('当前分支尚未设置上游远程，请前往「远程同步」选择远程后推送。');
    }
    case 'pull': case 'push': {
      const current = position.branch && (await branches(root, position.branch)).find(b => b.name === position.branch);
      return remoteTools.applySync(run, root, position, current, input, head);
    }
    default: throw new Error('未知的 Git 操作。');
  }
}

async function withGitLock(key, operation) {
  if (locks.has(key)) throw new Error('已有 Git 操作正在进行，请稍后重试。');
  locks.add(key);
  try { return await operation(); }
  finally { locks.delete(key); }
}
async function withRepositoryWrite(cwd, operation, repositoryId) {
  const root = await resolveGitRepository(cwd, repositoryId);
  const common = await fs.realpath(path.resolve(root, (await run(root, ['rev-parse', '--git-common-dir'])).trimEnd()));
  return withGitLock(common, () => operation(root));
}
async function gitWrite(cwd, input, options) {
  await withRepositoryWrite(cwd, root => write(root, input, options), input?.repository);
}
async function listGitChanges(root) {
  return parseChanges(await statusRecords(root));
}

module.exports = { gitRead, gitWrite, listGitChanges, withRepositoryWrite, withGitLock, runGitCommand: run, validateBranch };
