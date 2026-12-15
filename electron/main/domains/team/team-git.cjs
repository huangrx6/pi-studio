'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const GIT_TIMEOUT = 30_000;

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

module.exports = { git, commitWorktreeChanges, GIT_TIMEOUT };
