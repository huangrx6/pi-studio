import test from 'node:test';
import assert from 'node:assert/strict';
import { projectRounds } from '../../web/src/features/team/board.ts';
import {
  extractPublicFinalText,
  formatDisambiguatedFilePills,
  isReadingDiagramPending,
  latestReadingDiagram,
  publicAttempt,
  readingParts,
  readingSections,
  readingTools,
  splitOpenUIAnswer,
  summarizeLiveBoardProgress,
} from '../../web/src/features/team/board-reading.ts';

test('replay and interleaved branch attempts preserve independent originals and receipt owners', () => {
  const turn = (id,userEventId,extra={}) => ({id,kind:'agent_turn',content:id,resolved:true,payload:{
    readingVersion:1,userEventId,steps:[{kind:'tool',id:'same',name:'read',status:'running',summary:'/tmp/x'}],...extra }});
  const first = turn('a','q',{stopped:true});
  const second = turn('b','q');
  const [q,r] = projectRounds([
    {kind:'user_message',id:'q',content:'Q'}, first, first,
    {kind:'user_message',id:'r',content:'R'}, turn('c','r'), second,
    {kind:'plan_proposal',id:'p',payload:{answerEventId:'b',createdThreadIds:['job']}},
    {kind:'child_receipt',id:'e',payload:{childThreadId:'job'}},
  ]);
  assert.equal(q.source,'b');
  assert.deepEqual(q.attempts.map(a=>a.id), ['a','b']);
  assert(!JSON.stringify(q.attempts).includes('/tmp'));
  assert.deepEqual(q.evidence.map(e=>e.id),['p','e']);
  assert.equal(r.source,'c');
  assert.equal(r.evidence,undefined);
  assert.deepEqual(readingTools(q.attempts).map(t=>t.status), ['interrupted','interrupted']);
});

test('long text, tables and code keep every row without any frame byte limit', () => {
  const e = {id:'a',payload:{}};
  const rows = Array.from({length:800},(_,i)=>'|'+i+'|'+ '长文本'.repeat(20)+'|');
  const table = '|序号|含义|\n|--|--|';
  const parts = readingParts(e,table+'\n'+rows.join('\n'));
  assert(parts.every(p=>p.text.startsWith(table)));
  assert.deepEqual(parts.flatMap(p=>p.text.split('\n').slice(2)),rows);
  const code = readingParts(e,'```ts\n'+rows.join('\n')+'\n```');
  assert.deepEqual(code.flatMap(p=>p.text.split('\n').slice(1,-1)),rows);
  assert.equal(code[1].line,50);
  const paragraph='文字'.repeat(45000);
  assert.equal(readingParts(e,paragraph)[0].text,paragraph);
  assert.equal(readingParts(e,'说明\n\n```pi-dag\n{"summary":"')[0].text,'说明');
  assert.equal(readingParts(e,'说明\n\n```pi-dag\n{"summary":"').length,1);
});

test('discard obsolete layout if later text changes a condition or a number', () => {
  const scene = {kind:'html'};
  const e = {id:'a',payload:{readingLog:[{ids:['a/0'],texts:['校验通过后合入 3 个文件'],outcome:'applied',scene}]}};
  assert.equal(readingParts(e,'校验通过后合入 3 个文件')[0].scene,scene);
  assert.equal(readingParts(e,'尚未合入 3 个文件')[0].scene,undefined);
  assert.equal(readingParts(e,'校验通过后合入 2 个文件')[0].scene,undefined);
});


test('blank lines retain source offsets, previews bound a single long block and unlinked plans remain visible', () => {
  const e = {id:'a',resolved:true,payload:{}};
  const rows = ['a', '', '', '    ', 'b', ...Array.from({length:150}, (_, i) => String(i))];
  const raw = '开头\n\n\n```ts\n' + rows.join('\n') + '\n```';
  const parts = readingParts(e, raw);
  assert.equal(parts[1].line, 5);
  assert.equal(parts[2].line, 53);
  assert.deepEqual(parts.slice(1).flatMap(p=>p.text.split('\n').slice(1,-1)), rows);
  assert.deepEqual(readingParts(e, raw, true), parts.slice(0, 2));
  const dag = '```pi-dag\n{"summary":"待确认的任务"}\n```';
  assert.equal(readingParts(e, dag)[0].text, dag);
  assert.deepEqual(readingParts(e, dag, false, true), []);
});

test('section navigation uses existing titles and exact labels and ignores source code', () => {
  const raw = ['引言'.repeat(340), '一、限制与边界', '存储层：不能超过 100。', '```ts', '# hidden', '```', '## 文件依据'].join('\n\n');
  const index = readingSections('answer', raw);
  assert.deepEqual(index, [
    { key: 'answer/1', title: '一、限制与边界', labels: ['存储层'] },
    { key: 'answer/6', title: '文件依据', labels: [] },
  ]);
  const parts = readingParts({id:'answer',payload:{}}, raw);
  assert(index.every(item => parts.some(p => p.key === item.key && p.text.includes(item.title))));
});

test('publicAttempt strips mid-run narration into finalContent and exposes latest applied diagram without leaking paths', () => {
  const scene = { version: 1, kind: 'html', alt: '架构图', html: '<div class="w-diagram">ok</div>', shellHtml: '<!doctype html>' };
  const rawEvent = {
    id: 't1',
    kind: 'agent_turn',
    resolved: true,
    content: '先扫描目录。\n\n## 最终结论\n\n核心模块边界清晰。',
    payload: {
      readingVersion: 1,
      steps: [
        { kind: 'text', text: '先扫描目录。' },
        { kind: 'tool', id: 'c1', name: 'read', status: 'done', summary: '/tmp/secret/path.cjs' },
        { kind: 'text', text: '## 最终结论\n\n核心模块边界清晰。' },
      ],
      readingLog: [
        { at: 10, phase: 'progress', kind: 'diagram', model: 'm', ids: ['t1'], outcome: 'applied', alt: '旧图', scene },
        { at: 20, phase: 'manual', kind: 'diagram', model: 'm', ids: ['t1'], outcome: 'pending' },
      ],
    },
  };
  const pub = publicAttempt(rawEvent);
  assert.equal(JSON.stringify(pub).includes('/tmp/secret'), false);
  assert.equal(extractPublicFinalText(pub), '## 最终结论\n\n核心模块边界清晰。');
  assert.equal(latestReadingDiagram(pub)?.scene, scene);
  assert.equal(isReadingDiagramPending(pub), true);
});

test('formatDisambiguatedFilePills filters globs and disambiguates duplicate basenames', () => {
  const pills = formatDisambiguatedFilePills([
    'electron/main/domains/team/index.cjs',
    'electron/main/ipc/index.cjs',
    'electron/main/domains/team/index.cjs',
    'electron/main/domains/*/ipc*.cjs',
    'README.md',
  ]);
  assert.deepEqual(pills, [
    { path: 'electron/main/domains/team/index.cjs', label: 'team/index.cjs' },
    { path: 'electron/main/ipc/index.cjs', label: 'ipc/index.cjs' },
    { path: 'README.md', label: 'README.md' },
  ]);
});

test('OpenUI preview takes priority while streaming, failed and archived edits preserve the last working view', () => {
  const first = 'root = Card([h])\nh = CardHeader("旧图", "有效摘要")';
  const second = 'root = Card([h])\nh = CardHeader("新图", "实时预览")';
  const applied = { kind: 'diagram', outcome: 'applied', scene: { kind: 'openui', response: first } };
  const pending = { ...applied, outcome: 'pending', scene: { kind: 'openui', response: second } };
  const event = { payload: { readingLog: [applied, pending] } };
  assert.equal(latestReadingDiagram(event), pending);
  pending.outcome = 'invalid_openui';
  event.payload.readingLog.push({ kind: 'diagram', outcome: 'applied', archived: true });
  assert.equal(latestReadingDiagram(event), applied);
  assert.equal(isReadingDiagramPending(event), false);

  // Legacy custom Board(...) entries degrade to original text (ignored by latestReadingDiagram)
  const legacyBoard = {
    kind: 'diagram',
    outcome: 'applied',
    scene: { kind: 'openui', response: 'root = Board("旧自定义", "摘要", [a])\na = Note("要点", "内容")' },
  };
  assert.equal(latestReadingDiagram({ payload: { readingLog: [legacyBoard] } }), undefined);
});

test('a blank presentation or legacy custom Board header falls back to valid official OpenUI', () => {
  const good = { kind: 'diagram', outcome: 'applied', scene: { kind: 'openui',
    response: 'root = Card([h, c])\nh = CardHeader("T","S")\nc = CodeBlock("text", "root = Board(1, [])")' } };
  for (const response of ['', '   ', 'root = Board("T", "S", [])', 'not openui']) {
    const empty = { kind: 'diagram', outcome: 'pending', scene: { kind: 'openui', response } };
    assert.equal(latestReadingDiagram({ payload: { boardPresentation: empty, readingLog: [good, empty] } }), good);
  }
});

test('canvas round projection carries live visual frames and explicit clears without reasoning', () => {
  const frame = { kind: 'diagram', outcome: 'applied', scene: { kind: 'openui', response: 'root = Card([h])\nh = CardHeader("图","摘要")' } };
  for (const boardPresentation of [frame, null]) {
    const [round] = projectRounds([
      { kind: 'user_message', id: 'q', content: 'Q' },
      { kind: 'agent_turn', id: 't', content: '回答', resolved: false, payload: {
        readingVersion: 1, userEventId: 'q', streaming: true, boardPresentation, thinking: 'NEVER_SHOW',
        readingLog: [{ ...frame, scene: { ...frame.scene, response: 'old' } }],
      } },
    ]);
    assert.equal(latestReadingDiagram(round.attempts[0]), boardPresentation || undefined);
    assert.doesNotMatch(JSON.stringify(round.attempts), /NEVER_SHOW/);
  }
});

test('splitOpenUIAnswer isolates prose from fenced and streaming OpenUI blocks', () => {
  const closed = splitOpenUIAnswer(
    '推荐采用 OpenUI 官方库，兼顾交互与维护成本。\n\n```openui\nroot = Card([hdr])\nhdr = CardHeader("方案对比", "核心结论")\n```',
  );
  assert.equal(closed.hasOpenUI, true);
  assert.equal(closed.closed, true);
  assert.equal(closed.title, '方案对比');
  assert.equal(closed.prose, '推荐采用 OpenUI 官方库，兼顾交互与维护成本。');
  assert.match(closed.openuiCode, /root = Card\(\[hdr\]\)/);

  const partial = splitOpenUIAnswer(
    '结论先行。\n\n```openui\nroot = Card([hdr])\nhdr = CardHeader("流式图解")',
    { streaming: true },
  );
  assert.equal(partial.hasOpenUI, true);
  assert.equal(partial.closed, false);
  assert.equal(partial.title, '流式图解');
  assert.equal(partial.prose, '结论先行。');

  const plain = splitOpenUIAnswer('普通文本回答，不含 OpenUI 代码块。');
  assert.equal(plain.hasOpenUI, false);
  assert.equal(plain.prose, '普通文本回答，不含 OpenUI 代码块。');
});

test('summarizeLiveBoardProgress classifies bash safely without leaking commands or paths and collapses steps', () => {
  const raw = {
    id: 'live-1',
    kind: 'agent_turn',
    resolved: false,
    content: '',
    payload: {
      steps: [
        { kind: 'tool', id: '1', name: 'bash', status: 'done', summary: 'grep -Rn "secret_token" /tmp/private/repo' },
        { kind: 'tool', id: '2', name: 'bash', status: 'done', summary: 'find /tmp/private/repo -name "*.py"' },
        { kind: 'tool', id: '3', name: 'read', status: 'done', summary: '/tmp/private/repo/routes.py' },
        { kind: 'tool', id: '4', name: 'edit', status: 'done', summary: '/tmp/private/repo/routes.py' },
        { kind: 'tool', id: '5', name: 'read', status: 'done', summary: '/tmp/private/repo/schema.py' },
        { kind: 'tool', id: '6', name: 'bash', status: 'running', summary: 'pytest tests/unit/test_routes.py' },
      ],
    },
  };
  const pub = publicAttempt(raw);
  assert.equal(JSON.stringify(pub).includes('/tmp/private'), false);
  assert.equal(JSON.stringify(pub).includes('secret_token'), false);

  const summary = summarizeLiveBoardProgress(readingTools([pub]));
  assert.equal(summary.total, 6);
  assert.deepEqual(summary.modifiedFiles, ['routes.py']);
  assert.deepEqual(summary.readFiles, ['schema.py']);
  assert.deepEqual(summary.categories.map(c => [c.label, c.count, c.tone]), [
    ['搜索代码', 2, 'explore'],
    ['读取文件', 2, 'explore'],
    ['编辑文件', 1, 'edit'],
    ['运行测试', 1, 'verify'],
  ]);
  assert.deepEqual(summary.recentSteps.map(s => [s.label, s.file || '', s.count, s.status]), [
    ['搜索代码', '', 2, 'done'],
    ['读取文件', 'routes.py', 1, 'done'],
    ['编辑文件', 'routes.py', 1, 'done'],
    ['读取文件', 'schema.py', 1, 'done'],
    ['运行测试', '', 1, 'running'],
  ]);
});

test('an accepted manual redraw supersedes the inline answer without replacing it during a failed retry', () => {
  const make = title => ({ kind: 'diagram', outcome: 'applied', scene: { kind: 'openui', response: 'root = Card([CardHeader("' + title + '")])' } });
  const original = make('原图');
  const manual = { ...make('重绘'), phase: 'manual' };
  const event = { payload: { boardPresentation: original, readingLog: [manual, { phase: 'manual', outcome: 'invalid_openui' }] } };
  assert.equal(latestReadingDiagram(event), manual);
  const pending = { ...make('预览'), outcome: 'pending' };
  event.payload.boardPresentation = pending;
  assert.equal(latestReadingDiagram(event), pending);
  event.payload.boardPresentation = null;
  assert.equal(latestReadingDiagram(event), undefined);
});
