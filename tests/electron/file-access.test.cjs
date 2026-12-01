const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function loadResolver() {
  const calls = [];
  const filename = path.join(__dirname, '../../electron/main/domains/workspace/ipc.cjs');
  const loadDependency = createRequire(filename);
  const source = fs.readFileSync(filename, 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    exports: module.exports,
    process,
    Buffer,
    require: (name) => {
      if (name === 'electron') {
        return {
          app: { getFileIcon: async () => ({ toDataURL: () => '' }) },
          BrowserWindow: class {},
          dialog: {},
          ipcMain: { handle: () => {} },
          shell: {},
        };
      }
      if (name === '../../core/studio-db.cjs') {
        return {
          getStudioDatabase: () => ({
            upsertWorkspace: () => {},
            // Only this workspace is open; anything else must be refused as a root.
            getWorkspace: (cwd) => (cwd === '/workspace' ? { cwd } : undefined),
          }),
        };
      }
      if (name === '../../core/state.cjs') return { getWindow: () => undefined, DEFAULT_CWD: '/default-cwd' };
      if (name === './workspace.cjs') {
        return {
          workspaceFile: (cwd, requested) => {
            calls.push({ source: 'workspace', cwd, requested });
            return '/resolved/workspace';
          },
          searchWorkspaceFiles: async () => ({ files: [] }),
          listDirectory: () => ({ entries: [] }),
          readFileText: () => ({ text: '' }),
          readFilePreview: () => ({ kind: 'text', text: '' }),
        };
      }
      if (name === './file-preview.cjs') {
        return { readFilePreview: () => ({ kind: 'text', text: '' }), readFilePreviewAt: () => ({ kind: 'text', text: '' }) };
      }
      if (name === './file-target.cjs') {
        return {
          resolveUserTarget: (requested, { cwd } = {}) => {
            calls.push({ source: 'external', cwd, requested });
            return '/resolved/external';
          },
        };
      }
      if (name === '../conversation/attachments.cjs') {
        return {
          resolveAttachmentFile: (requested) => {
            calls.push({ source: 'attachment', requested });
            return '/resolved/attachment';
          },
        };
      }
      if (name === '../conversation/turn-diff.cjs') {
        return {
          resolveTurnDiffAbsoluteFile: ({ sessionId, path: requested }) => {
            calls.push({ source: 'diff', sessionId, requested });
            return '/resolved/diff';
          },
        };
      }
      if (name === '../../core/external-url.cjs') return { normalizeExternalHttpUrl: (url) => url };
      if (name === './mac-apps.cjs') return {};
      return loadDependency(name);
    },
  }, { filename });
  return { resolveFileRequest: module.exports.resolveFileRequest, calls };
}

test('file operations route workspace, attachment, turn-diff, and external paths through their own guards', () => {
  const { resolveFileRequest, calls } = loadResolver();

  assert.equal(
    resolveFileRequest({ cwd: '/workspace', path: 'src/app.ts' }),
    '/resolved/workspace',
  );
  assert.equal(
    resolveFileRequest({ path: '/app/attachments/a.txt', source: 'attachment' }),
    '/resolved/attachment',
  );
  assert.equal(
    resolveFileRequest({
      path: '/workspace/changed.ts',
      source: 'diff',
      sessionId: 'session-a',
    }),
    '/resolved/diff',
  );
  assert.equal(
    resolveFileRequest({ path: '~/Downloads/report.xlsx', source: 'external', cwd: '/workspace' }),
    '/resolved/external',
  );
  assert.throws(
    () => resolveFileRequest({ path: '/tmp/file', source: 'guess' }),
    /文件来源无效/,
  );
  // An unopened root would turn the same channel into a general file reader.
  for (const cwd of ['/', '/tmp', '', undefined, 'relative/path']) {
    assert.throws(
      () => resolveFileRequest({ cwd, path: 'etc/hosts' }),
      /请选择已打开的工作区/,
      `expected workspace source to reject cwd ${String(cwd)}`,
    );
  }
  assert.deepEqual(calls, [
    { source: 'workspace', cwd: '/workspace', requested: 'src/app.ts' },
    { source: 'attachment', requested: '/app/attachments/a.txt' },
    {
      source: 'diff',
      sessionId: 'session-a',
      requested: '/workspace/changed.ts',
    },
    {
      source: 'external',
      cwd: '/workspace',
      requested: '~/Downloads/report.xlsx',
    },
  ]);
});

test('installed skill directories inside Studio skill roots are allowed for read-only inspection', () => {
  const os = require('node:os');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-skill-access-'));
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_USER_DATA = tmpRoot;
  try {
    const validSkillDir = path.join(tmpRoot, 'skills', 'arch-backend-craft');
    const nonSkillDir = path.join(tmpRoot, 'skills', 'empty-folder');
    const dataDir = path.join(tmpRoot, 'data', 'secrets');
    fs.mkdirSync(validSkillDir, { recursive: true });
    fs.mkdirSync(nonSkillDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(validSkillDir, 'SKILL.md'), '---\nname: arch-backend-craft\n---\n');

    const { resolveFileRequest } = loadResolver();
    assert.equal(resolveFileRequest({ cwd: validSkillDir, path: 'SKILL.md' }), '/resolved/workspace');
    assert.throws(() => resolveFileRequest({ cwd: nonSkillDir, path: 'README.md' }), /请选择已打开的工作区/);
    assert.throws(() => resolveFileRequest({ cwd: dataDir, path: 'db.sqlite' }), /请选择已打开的工作区/);
  } finally {
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
