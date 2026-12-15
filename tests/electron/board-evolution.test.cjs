'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildLocalBoardSnapshot,
  needsModelEnhancement,
  validateBoardProposal,
  extractClosedProposalOperations,
  buildEditorRequestPayload,
  applyBoardProposal,
  undoBoardCommit,
  restoreArchivedBlock,
  adoptBlockCorrection,
} = require('../../electron/main/domains/team/board-evolution.cjs');

function makeFixtureSnapshot(fixture) {
  const blocks = {};
  const order = [];
  for (const [alias, meta] of Object.entries(fixture.blocks)) {
    blocks[alias] = {
      id: alias,
      revision: 1,
      kind: meta.kind,
      props: { title: meta.summary, body: meta.summary },
      role: meta.role,
      sourceRefs: [...meta.sources],
      placement: 'main',
      status: meta.role === 'superseded' ? 'corrected' : 'verified',
    };
    order.push(alias);
  }
  return {
    version: 1,
    revision: 1,
    sourceHash: 'hash-1',
    phase: 'ready',
    sources: { ...fixture.sources },
    blocks,
    order,
  };
}

const FIXTURES = {
  kv: {
    sources: {
      s1: '每个解码步为当前 token 计算新增的 K/V，供注意力计算使用。',
      s2: '历史 token 的 K/V 可直接读取并参与注意力计算。',
      s3: '复用历史 K/V 减少了重复计算，但缓存需要显存。',
      s4: '示例代码见原文，使用 cache.append((k, v)) 添加这一项。',
    },
    blocks: {
      a: { kind: 'Note', summary: '复用历史 K/V', sources: ['s2'], role: 'conclusion' },
      b: { kind: 'Flow', summary: '当前 token 生成新的 K/V 并参与注意力计算', sources: ['s1'], role: 'main' },
      c: { kind: 'Note', summary: '缓存需要显存', sources: ['s3'], role: 'constraint' },
      d: { kind: 'Code', summary: '缓存示例', sources: ['s4'], role: 'evidence' },
    },
  },
  correction: {
    sources: {
      s1: '最初发现 12 项候选。',
      s2: '排除动态引用后，确认 8 项符合条件。',
    },
    blocks: {
      a: { kind: 'Note', summary: '初始候选 12 项', sources: ['s1'], role: 'superseded' },
      b: { kind: 'Note', summary: '确认 8 项符合条件', sources: ['s2'], role: 'conclusion' },
    },
  },
  steps: {
    sources: {
      s1: '先读取配置。再校验格式。',
      s2: '配置加载时需校验格式。',
    },
    blocks: {
      a: { kind: 'Note', summary: '读取配置，校验格式', sources: ['s1'], role: 'main' },
      b: { kind: 'Note', summary: '加载时进行格式校验', sources: ['s2'], role: 'evidence' },
    },
  },
  tradeoff: {
    sources: {
      s1: '复用历史 K/V 减少了重复计算，但缓存需要显存。',
    },
    blocks: {
      a: { kind: 'Note', summary: 'KV Cache 的得失', sources: ['s1'], role: 'main' },
    },
  },
};

const KV_FLOW_PROPOSAL = {
  version: 1,
  operations: [
    { op: 'highlight', target: 'a' },
    {
      op: 'update',
      target: 'b',
      sources: ['s1', 's2'],
      block: {
        kind: 'Flow',
        props: {
          title: '解码时复用历史 K/V',
          edges: [
            ['当前 token', '计算', '新增 K/V'],
            ['历史 K/V', '读取', '注意力计算'],
            ['新增 K/V', '参与', '注意力计算'],
          ],
          variant: 'lr',
        },
      },
    },
    { op: 'archive', target: 'd', under: 'b', reason: 'supporting' },
  ],
};

test('P3 schema validator accepts valid proposals and rejects delete, unknown kind, bad shape, extra fields, bad alias, wrong version', () => {
  assert.equal(validateBoardProposal(KV_FLOW_PROPOSAL).valid, true);
  assert.equal(validateBoardProposal({ version: 1, operations: [] }).valid, true);

  // delete
  assert.equal(validateBoardProposal({ version: 1, operations: [{ op: 'delete', target: 'b' }] }).valid, false);
  // unknown-component
  assert.equal(validateBoardProposal({
    version: 1,
    operations: [{ op: 'update', target: 'b', sources: ['s1'], block: { kind: 'Script', props: {} } }],
  }).valid, false);
  // shape (Flow edge has only 2 items)
  assert.equal(validateBoardProposal({
    version: 1,
    operations: [{ op: 'update', target: 'b', sources: ['s1'], block: { kind: 'Flow', props: { title: '缺字段', edges: [['A', 'B']] } } }],
  }).valid, false);
  // write-pin (extra field force: true)
  assert.equal(validateBoardProposal({
    version: 1,
    operations: [{ op: 'archive', target: 'd', under: 'b', reason: 'supporting', force: true }],
  }).valid, false);
  // escape (../other)
  assert.equal(validateBoardProposal({
    version: 1,
    operations: [{ op: 'archive', target: '../other', under: 'b', reason: 'supporting' }],
  }).valid, false);
  // version 2
  assert.equal(validateBoardProposal({ version: 2, operations: [] }).valid, false);
});

test('P3 arbitration enforces flow, pin protection, busy deferral, empty no-op, correction guard, merge/replace, dependency atomicity, stale/foreign/role/bad-source/cyclic rejections', () => {
  // 1. flow: highlight a, update b, archive d under b, c stays
  const kv = makeFixtureSnapshot(FIXTURES.kv);
  const rFlow = applyBoardProposal({ snapshot: kv, proposal: KV_FLOW_PROPOSAL });
  assert.equal(rFlow.status, 'applied');
  assert.equal(rFlow.nextSnapshot.blocks.a.highlighted, true);
  assert.equal(rFlow.nextSnapshot.blocks.b.props.edges.length, 3);
  assert.equal(rFlow.nextSnapshot.blocks.c.placement, 'main');
  assert.equal(rFlow.nextSnapshot.blocks.d.placement, 'detail');
  assert.equal(rFlow.nextSnapshot.blocks.d.parentId, 'b');

  // Undo restores exact prior state as a NEW revision (A08)
  const undone = undoBoardCommit(rFlow.nextSnapshot, rFlow.inverse);
  assert.equal(undone.revision, rFlow.nextSnapshot.revision + 1);
  assert.equal(undone.blocks.d.placement, 'main');
  assert.equal(undone.blocks.a.highlighted, undefined);

  // Restore single archived block
  const restored = restoreArchivedBlock(rFlow.nextSnapshot, 'd');
  assert.equal(restored.blocks.d.placement, 'main');
  assert.equal(restored.blocks.d.parentId, undefined);

  // 2. pin: d is pinned & annotated -> refuse archive d, still highlight a & update b (A05)
  const rPin = applyBoardProposal({ snapshot: kv, proposal: KV_FLOW_PROPOSAL, userLayer: { pinned: ['d'], annotated: ['d'] } });
  assert.equal(rPin.status, 'applied');
  assert.equal(rPin.nextSnapshot.blocks.a.highlighted, true);
  assert.equal(rPin.nextSnapshot.blocks.b.props.edges.length, 3);
  assert.equal(rPin.nextSnapshot.blocks.d.placement, 'main');
  assert.equal(rPin.rejectedOps.some(r => r.target === 'd' && r.reason === 'protected_block'), true);

  // 3. busy: user editing -> defer without mutating snapshot (A07)
  const rBusy = applyBoardProposal({ snapshot: kv, proposal: KV_FLOW_PROPOSAL, userLayer: { editing: 'b' } });
  assert.equal(rBusy.status, 'deferred');
  assert.equal(rBusy.nextSnapshot, kv);

  // 4. empty: no-op (A17)
  const rEmpty = applyBoardProposal({ snapshot: kv, proposal: { version: 1, operations: [] } });
  assert.equal(rEmpty.status, 'noop');
  assert.equal(rEmpty.nextSnapshot, kv);

  // 5. correct: cannot highlight superseded/corrected block a (A06)
  const corr = makeFixtureSnapshot(FIXTURES.correction);
  const rCorr = applyBoardProposal({
    snapshot: corr,
    proposal: { version: 1, operations: [{ op: 'highlight', target: 'a' }, { op: 'keep', target: 'b' }] },
    userLayer: { pinned: ['a'], annotated: ['a'] },
  });
  assert.equal(rCorr.rejectedOps.some(r => r.target === 'a' && r.reason === 'cannot_highlight_superseded'), true);
  assert.equal(rCorr.nextSnapshot.blocks.a.highlighted, undefined);

  // 6. merge: a keeps id, b moves to history under a
  const stepsSnap = makeFixtureSnapshot(FIXTURES.steps);
  const mergeProp = {
    version: 1,
    operations: [{
      op: 'merge',
      target: 'a',
      from: ['b'],
      sources: ['s1', 's2'],
      block: { kind: 'Note', props: { title: '加载配置', body: '先读取配置，再校验格式。', tone: 'info' } },
    }],
  };
  const rMerge = applyBoardProposal({ snapshot: stepsSnap, proposal: mergeProp });
  assert.equal(rMerge.status, 'applied');
  assert.equal(rMerge.nextSnapshot.blocks.a.id, 'a');
  assert.equal(rMerge.nextSnapshot.blocks.b.placement, 'history');
  assert.equal(rMerge.nextSnapshot.blocks.b.parentId, 'a');

  // 7. dependency: if b in `from` is annotated, entire merge is rejected atomically
  const rDep = applyBoardProposal({ snapshot: stepsSnap, proposal: mergeProp, userLayer: { annotated: ['b'] } });
  assert.equal(rDep.status, 'rejected');
  assert.equal(rDep.nextSnapshot.blocks.a.placement, 'main');
  assert.equal(rDep.nextSnapshot.blocks.b.placement, 'main');

  // 8. replace + dependent archive
  const rReplace = applyBoardProposal({
    snapshot: stepsSnap,
    proposal: {
      version: 1,
      operations: [
        { op: 'replace', target: 'a', sources: ['s1'], block: { kind: 'Steps', props: { title: '加载流程', items: [['读取', '配置'], ['校验', '格式']] } } },
        { op: 'archive', target: 'b', under: 'a', reason: 'duplicate' },
      ],
    },
  });
  assert.equal(rReplace.status, 'applied');
  assert.equal(rReplace.nextSnapshot.blocks.a.kind, 'Steps');
  assert.equal(rReplace.nextSnapshot.blocks.b.placement, 'detail');

  // 9. add: assigns opaque local ID
  const trade = makeFixtureSnapshot(FIXTURES.tradeoff);
  const rAdd = applyBoardProposal({
    snapshot: trade,
    proposal: {
      version: 1,
      operations: [{
        op: 'add',
        sources: ['s1'],
        block: { kind: 'ProCon', props: { title: '缓存的取舍', pros: ['减少重复计算'], cons: ['需要显存'], variant: 'split' } },
      }],
    },
  });
  assert.equal(rAdd.status, 'applied');
  assert.equal(rAdd.nextSnapshot.order.length, 2);
  const newId = rAdd.nextSnapshot.order[1];
  assert.match(newId, /^blk_/);
  assert.equal(rAdd.nextSnapshot.blocks[newId].kind, 'ProCon');

  // 10. old (stale source version)
  const rOld = applyBoardProposal({ snapshot: kv, proposal: KV_FLOW_PROPOSAL, sourceVersionAtRequest: 5, sourceVersionNow: 6 });
  assert.equal(rOld.status, 'rejected');
  assert.equal(rOld.reason, 'stale_source');

  // 11. foreign target
  const rForeign = applyBoardProposal({
    snapshot: kv,
    proposal: { version: 1, operations: [{ op: 'archive', target: 'another', under: 'b', reason: 'supporting' }] },
  });
  assert.equal(rForeign.status, 'rejected');

  // 12. role (cannot archive constraint c)
  const rRole = applyBoardProposal({
    snapshot: kv,
    proposal: { version: 1, operations: [{ op: 'archive', target: 'c', under: 'b', reason: 'supporting' }] },
  });
  assert.equal(rRole.status, 'rejected');
  assert.equal(rRole.rejectedOps[0].reason, 'protected_role');

  // 13. bad-source (s99 not whitelisted)
  const rBadSrc = applyBoardProposal({
    snapshot: kv,
    proposal: {
      version: 1,
      operations: [{
        op: 'update',
        target: 'b',
        sources: ['s99'],
        block: KV_FLOW_PROPOSAL.operations[1].block,
      }],
    },
  });
  assert.equal(rBadSrc.status, 'rejected');
  assert.equal(rBadSrc.rejectedOps[0].reason, 'invalid_source');

  // 14. cyclic archive (a under b & b under a)
  const rCyclic = applyBoardProposal({
    snapshot: stepsSnap,
    proposal: {
      version: 1,
      operations: [
        { op: 'archive', target: 'a', under: 'b', reason: 'supporting' },
        { op: 'archive', target: 'b', under: 'a', reason: 'supporting' },
      ],
    },
  });
  assert.equal(rCyclic.status, 'rejected');
  assert.equal(rCyclic.nextSnapshot.blocks.a.placement, 'main');
  assert.equal(rCyclic.nextSnapshot.blocks.b.placement, 'main');
});

test('P2 local real-time extractor builds verified blocks with stable opaque IDs, marks pinned corrections without overwriting, and isolates aliases', () => {
  const md1 = [
    'KV Cache 通过复用历史 K/V 显著降低解码复杂度。',
    '',
    '当前 token → 计算新 K/V → 注意力计算\n历史 K/V → 直接读取 → 注意力计算',
    '',
    '注意：缓存随上下文长度线性增长，占用显存。',
    '',
    '```python\ncache.append((k, v))\n```',
    '',
    '$$\\text{size} = 2 \\cdot L \\cdot d$$',
  ].join('\n');

  const snap1 = buildLocalBoardSnapshot({
    threadId: 'th-1',
    userEventId: 'u-1',
    answerEventId: 'a-1',
    title: 'KV Cache 原理',
    answerText: md1,
    phase: 'ready',
  });
  const kinds = snap1.order.map(id => snap1.blocks[id].kind);
  assert.deepEqual(kinds, ['Note', 'Flow', 'Note', 'Code', 'Formula']);
  assert.ok(snap1.order.every(id => id.startsWith('blk_')));
  // Already has a rich Flow diagram + structured blocks -> 0 LLM enhancement needed!
  assert.equal(needsModelEnhancement(snap1), false);

  // Pin conclusion block and update text -> triggers 'corrected' badge without overwriting pinned text (A06)
  const conclusionId = snap1.order[0];
  const snap2 = buildLocalBoardSnapshot({
    threadId: 'th-1',
    userEventId: 'u-1',
    answerEventId: 'a-1',
    title: 'KV Cache 原理',
    answerText: md1.replace('显著降低解码复杂度', '仅在自回归解码阶段降低复杂度'),
    phase: 'ready',
    previousSnapshot: snap1,
    userLayer: { pins: { [conclusionId]: 1 } },
  });
  assert.equal(snap2.blocks[conclusionId].status, 'corrected');
  assert.match(snap2.blocks[conclusionId].props.body, /显著降低解码复杂度/);
  assert.match(snap2.blocks[conclusionId].correction.nextProps.body, /仅在自回归解码阶段/);

  // Adopting correction updates pinned block cleanly
  const adopted = adoptBlockCorrection(snap2, conclusionId);
  assert.equal(adopted.blocks[conclusionId].status, 'verified');
  assert.match(adopted.blocks[conclusionId].props.body, /仅在自回归解码阶段/);

  // Alias payload never leaks real internal IDs
  const req = buildEditorRequestPayload(snap1, new Set([conclusionId]));
  assert.equal(JSON.stringify(req.payload).includes('blk_'), false);
  assert.equal(req.payload.blocks.a.locked, true);
});

test('P3 streaming proposal extractor emits closed non-destructive ops and holds destructive ops', () => {
  const partialJson = '{"version":1,"operations":[{"op":"highlight","target":"a"},{"op":"archive","target":"d","under":"b","reason":"supporting"},{"op":"add","sources":["s1"],"block":{"kind":"Note","props":{"title":"要点","body":"内容"}}},{"op":"add","sources":["s1"],"block":{"kind":"Note","props":{"title":"未闭合';
  const ops = extractClosedProposalOperations(partialJson);
  assert.equal(ops.length, 2);
  assert.equal(ops[0].op, 'highlight');
  assert.equal(ops[1].op, 'add');
});

test('P1/P4 atomic single-budget, CAS snapshots, pin protection, and undo preserve user marks in SQLite', t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { createThread, appendThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const {
    reserveAutoBudget,
    markBudgetDispatched,
    releaseUndispatchedBudget,
    saveBoardSnapshot,
    listBoardSnapshotHistory,
  } = require('../../electron/main/domains/team/board-budget-store.cjs');
  const { toggleWhiteboardPin, readWhiteboard } = require('../../electron/main/domains/team/board-whiteboard.cjs');
  const {
    getTurnBoardState,
    stageOrApplyBoardProposal,
    applyPendingBoardProposal,
    undoTurnBoardCommit,
  } = require('../../electron/main/domains/team/board-evolution-service.cjs');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-board-evo-'));
  const prevDb = process.env.PI_STUDIO_DB;
  closeStudioDatabase();
  process.env.PI_STUDIO_DB = path.join(tmpRoot, 'test.sqlite');
  t.after(() => {
    closeStudioDatabase();
    if (prevDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = prevDb;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const ws = path.join(tmpRoot, 'repo');
  fs.mkdirSync(ws, { recursive: true });
  getStudioDatabase().upsertWorkspace({ cwd: ws });
  const thread = createThread(ws, { title: 'KV Cache 演进测试' });
  const userEv = appendThreadEvent(thread.id, { kind: 'user_message', content: '讲讲 KV Cache', resolved: true });
  const ansEv = appendThreadEvent(thread.id, {
    kind: 'agent_turn',
    content: 'KV Cache 复用历史 K/V。\n\n注意：缓存占用显存。\n\n```python\ncache.append((k, v))\n```',
    payload: { userEventId: userEv.id, readingVersion: 1 },
    resolved: true,
  });

  // 1. Atomic single-budget check (A10)
  const r1 = reserveAutoBudget({ threadId: thread.id, budgetKey: userEv.id, answerEventId: ansEv.id, modelRef: 'm1', jobId: 'j1' });
  assert.equal(r1.reserved, true);
  const r2 = reserveAutoBudget({ threadId: thread.id, budgetKey: userEv.id, answerEventId: ansEv.id, modelRef: 'm1', jobId: 'j2' });
  assert.equal(r2.reserved, false);
  assert.equal(r2.reason, 'budget_exhausted');
  assert.equal(releaseUndispatchedBudget(thread.id, userEv.id, 'j1'), true);
  const r3 = reserveAutoBudget({ threadId: thread.id, budgetKey: userEv.id, answerEventId: ansEv.id, modelRef: 'm1', jobId: 'j3' });
  assert.equal(r3.reserved, true);
  assert.equal(markBudgetDispatched(thread.id, userEv.id, 'j3'), true);
  assert.equal(releaseUndispatchedBudget(thread.id, userEv.id, 'j3'), false);

  // 2. Local snapshot + pin + deferred busy proposal + apply + undo preserving pin (A05/A07/A08)
  const initial = getTurnBoardState(thread.id, ansEv.id);
  assert.ok(initial.snapshot);
  const codeId = initial.snapshot.order.find(id => initial.snapshot.blocks[id].kind === 'Code');
  assert.ok(codeId);
  const pinRes = toggleWhiteboardPin(thread.id, ansEv.id, codeId, 1);
  assert.equal(pinRes.pinned, true);

  const addProp = {
    version: 1,
    operations: [{
      op: 'add',
      sources: ['s1'],
      block: { kind: 'ProCon', props: { title: '得失', pros: ['快'], cons: ['占显存'], variant: 'split' } },
    }],
  };
  const deferred = stageOrApplyBoardProposal(thread.id, ansEv.id, addProp, { allowedSources: ['s1', 's2', 's3'], userBusy: true });
  assert.equal(deferred.status, 'deferred');
  assert.ok(getTurnBoardState(thread.id, ansEv.id).pendingProposal);

  const applied = applyPendingBoardProposal(thread.id, ansEv.id, 'apply');
  assert.equal(applied.status, 'applied');
  assert.equal(getTurnBoardState(thread.id, ansEv.id).canUndo, true);

  const undone = undoTurnBoardCommit(thread.id, ansEv.id);
  assert.equal(undone.ok, true);
  assert.equal(readWhiteboard(thread.id, ansEv.id).doc.pins[codeId], 1);

  // 3. Protected revision retention across >14 revisions (A16)
  const protectedRow = saveBoardSnapshot({
    threadId: thread.id,
    eventId: ansEv.id,
    sourceHash: 'p',
    kind: 'commit',
    snapshot: initial.snapshot,
    protectedFlag: true,
  });
  for (let i = 0; i < 15; i++) {
    saveBoardSnapshot({ threadId: thread.id, eventId: ansEv.id, sourceHash: 's' + i, kind: 'local', snapshot: initial.snapshot });
  }
  const hist = listBoardSnapshotHistory(ansEv.id, 50);
  assert.ok(hist.some(h => h.revision === protectedRow.revision), 'protected revision must never be pruned');
});

test('local reconciliation preserves identities, completed streaming blocks and changed task facts', () => {
  const { buildLocalBoardSnapshot, buildEditorRequestPayload, validateBoardProposal } = require('../../electron/main/domains/team/board-evolution.cjs');
  const todos = Array.from({ length: 25 }, (_, i) => ({ title: '任务' + i, status: 'pending' }));
  const answerText = '原始结论\n\n| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n\n';
  const first = buildLocalBoardSnapshot({ phase: 'live', answerText, todos });
  const [note, table, list] = first.order;
  assert.equal(first.blocks[table].kind, 'Table');
  assert.equal(first.blocks[list].props.items.length, todos.length);
  todos[24].status = 'completed';
  const second = buildLocalBoardSnapshot({ answerText: '新增说明\n\n' + answerText, todos, previousSnapshot: first,
    userLayer: { marks: [{ anchor: note }] } });
  assert.notEqual(first.sourceHash, second.sourceHash);
  assert.equal(second.blocks[list].props.items.at(-1)[1], 'done');
  assert.deepEqual(second.order.slice(1), first.order);
  assert.equal(second.blocks[note].props.body, '原始结论');
  const request = buildEditorRequestPayload(second);
  assert.equal(request.baseSourceHash, second.sourceHash);
  assert.equal(validateBoardProposal({ version: 1, operations: Array.from({ length: 25 },
    () => ({ op: 'keep', target: 'a' })) }).valid, true);
  assert.equal(validateBoardProposal({ version: 1, operations: [{ op: 'add', sources: ['s1'],
    block: { kind: 'Table', props: { title: '列数', columns: ['A', 'B'], rows: [[1]] } } }] }).valid, false);
});

test('live board projects relationships and measured series without duplicating prose, code or source tables', () => {
  const { snapshotScene } = require('../../electron/main/domains/team/board-presentation.cjs');
  const project = text => snapshotScene(buildLocalBoardSnapshot({ answerText: text, phase: 'live' }));
  assert.equal(project('仅供核对的正文。\n\n' + '### 标题'), null);
  assert.equal(project('~~~ts\nconst x = 5\n~~~'), null);
  const start = '## 角色\n\n**生产者** 和 **消费者** 可以协作，原文另看。';
  const first = project(start);
  assert.match(first.response, /MindMap/);
  const table = '\n\n| 角色 | 次数 |\n| --- | --- |\n| 生产者 | 52 |\n| 消费者 | 33 |';
  for (const tail of ['', '\n| 待定 |', '\n| 待定 | 9']) {
    const next = project(start + table + tail);
    assert.match(next.response, /Chart/);
    assert.doesNotMatch(next.response, /原文另看|待定|Table\(|Note\(/);
    assert.ok(next.revisions[Object.keys(first.revisions)[0]]);
  }
  const math = project('$$ f(0)=2, f(1)=4, f(2)=8 $$');
  assert.match(math.response, /Chart/);
  assert.match(math.response, /2,\s*4,\s*8/);
  const summary = '|范围|说明|公式|\n|---|---|---|\n|甲|方案A|$a\\|b$|\n|乙|方案B|$|x|$|';
  assert.match(project(summary).response, /Flow/);
  const long = buildLocalBoardSnapshot({ answerText: start + '\n\n因此这里还需要说明原因。\n\n1. 开始\n2. 结束' });
  assert.equal(needsModelEnhancement(long), true);
});
