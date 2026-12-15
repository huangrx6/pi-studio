const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { StudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { PlanStore } = require('../../electron/main/domains/plans/plan-store.cjs');
const {
  ensurePlanRunDirectories,
  ensurePlanWorkdir,
} = require('../../electron/main/domains/plans/plan-storage.cjs');

test('managed plan workspaces are hidden from listWorkspaces and single runs can be deleted safely', (t) => {
  const prevDataDir = process.env.PI_STUDIO_USER_DATA;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-plan-isolation-'));
  process.env.PI_STUDIO_USER_DATA = root;
  const studio = new StudioDatabase(path.join(root, 'studio.sqlite'));
  t.after(() => {
    studio.close();
    if (prevDataDir === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevDataDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const realProject = path.join(root, 'real-project');
  fs.mkdirSync(realProject, { recursive: true });
  studio.upsertWorkspace({ cwd: realProject, name: 'real-project' });

  const store = new PlanStore(studio, { storageRoot: root });
  const planId = store.save({
    name: '独立日报计划',
    prompt: '总结进展',
    schedule: { kind: 'daily', time: '09:00', zone: 'Asia/Shanghai' },
  }, 1_000);

  const managedWorkdir = ensurePlanWorkdir(planId, { root });
  // Simulate both legacy polluted workspace rows and new registerWorkspace: false inserts.
  studio.upsertWorkspace({ cwd: managedWorkdir, name: 'workspace' });
  studio.insertConversation({
    id: 'durable-1',
    publicId: 'run-finished-1',
    workspace: managedWorkdir,
    kind: 'conversation',
    title: '独立日报计划',
    archived: true,
    registerWorkspace: false,
  });

  const visibleWorkspaces = studio.listWorkspaces();
  assert.deepEqual(visibleWorkspaces.map((w) => w.cwd), [realProject]);

  const runDirs = ensurePlanRunDirectories(planId, 'run-finished-1', { root });
  fs.writeFileSync(runDirs.reportPath, '# Report\nDone.', 'utf8');

  studio.db.prepare(`
    INSERT INTO weave_plan_runs(
      id, plan_id, project_cwd, workspace, workdir, output_dir, name, prompt, trigger,
      due_at, queued_at, started_at, finished_at, status, detail, run_dir, session_id
    ) VALUES (?, ?, NULL, ?, ?, '', '独立日报计划', '总结进展', 'manual', 1000, 1000, 1000, 2000, 'succeeded', 'Done.', ?, ?)
  `).run('run-finished-1', planId, managedWorkdir, managedWorkdir, runDirs.runDir, 'run-finished-1');

  studio.db.prepare(`
    INSERT INTO weave_plan_runs(
      id, plan_id, project_cwd, workspace, workdir, output_dir, name, prompt, trigger,
      due_at, queued_at, started_at, status, detail, run_dir
    ) VALUES (?, ?, NULL, ?, ?, '', '独立日报计划', '总结进展', 'manual', 3000, 3000, 3000, 'running', '', '')
  `).run('run-active-1', planId, managedWorkdir, managedWorkdir);

  const runSessionIds = studio.listPlanRunSessionIds();
  assert.equal(runSessionIds.has('run-finished-1'), true);
  assert.equal(runSessionIds.has('run-active-1'), true);

  assert.throws(
    () => store.removeRun('run-active-1'),
    /请先停止运行/,
  );

  const res = store.removeRun('run-finished-1');
  assert.deepEqual(res, { deleted: true, id: 'run-finished-1' });
  assert.equal(studio.db.prepare('SELECT 1 FROM weave_plan_runs WHERE id = ?').get('run-finished-1'), undefined);
  assert.equal(studio.getConversation('run-finished-1'), undefined);
  assert.equal(fs.existsSync(runDirs.runDir), false);
  // Real user project directory must never be touched.
  assert.equal(fs.existsSync(realProject), true);
});
