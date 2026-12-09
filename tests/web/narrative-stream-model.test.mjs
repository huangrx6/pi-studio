import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNarrativeBlocks,
  buildNarrativePhases,
  collectTurnFilePaths,
  computeTurnTiming,
  extractLiveThoughtExcerpt,
  extractThoughtHeadline,
  formatTurnDuration,
  partitionTurnNarrativeBlocks,
  resolveTurnFilePath,
  summarizeNarrativeJournal,
  summarizeNarrativeWorkstream,
} from '../../web/src/features/conversation/transcript/narrative-stream-model.ts';
import { buildTurnContent } from '../../web/src/features/conversation/transcript/turn-content.ts';

const text = (value) => ({ type: 'text', text: value });
const thinking = (value, redacted = false) => ({ type: 'thinking', thinking: value, redacted });
const call = (id, name, args = {}) => ({ type: 'toolCall', id, name, arguments: args });
const result = (id, content, isError = false) => [id, { role: 'toolResult', toolCallId: id, content, isError }];
const tinyPng = { type: 'image', mimeType: 'image/png', data: 'AQID' };

test('extractThoughtHeadline filters tiny fragments and extracts a clean clause', () => {
  assert.equal(
    extractThoughtHeadline('## 先核对 `nginx.conf` 的同源反代约束。然后再改前端样式。'),
    '先核对 nginx.conf 的同源反代约束',
  );
  assert.equal(extractThoughtHeadline('没有 CSP'), '');
  const longText = '第一句思考说明非常长，用来验证流式焦点窗在长推理时只保留最后一段核心内容，不会把整个聊天窗口撑爆。'.repeat(4);
  const excerpt = extractLiveThoughtExcerpt(longText, 80);
  assert.ok(excerpt.startsWith('…'));
  assert.ok(excerpt.length <= 84);
});

test('buildNarrativeBlocks preserves strict chronology and binds verification screenshots to work blocks', () => {
  const results = new Map([
    result('read-1', [text('ok')]),
    result('shot-1', [text('captured'), tinyPng]),
    result('gen-1', [tinyPng]),
  ]);
  const built = buildTurnContent([
    {
      role: 'assistant',
      content: [
        call('read-1', 'read', { path: 'nginx.conf' }),
        text('我已核对完反代配置，下面开始截图验收。'),
        call('shot-1', 'browser_screenshot', {}),
        call('gen-1', 'generate_image', { prompt: 'banner' }),
        text('全部完成。'),
      ],
    },
  ], results, false);

  const blocks = buildNarrativeBlocks(built.segments);
  assert.deepEqual(blocks.map((block) => block.kind), ['work', 'text', 'work', 'images', 'text']);
  assert.equal(blocks[2].kind, 'work');
  assert.equal(blocks[2].toolImages.get('shot-1')?.length, 1);
  assert.equal(blocks[3].kind, 'images');
});

test('buildNarrativePhases formats structured file/search/edit/command steps and merges verify loops', () => {
  const results = new Map([
    result('g1', [text('match')]),
    result('r1', [text('content')]),
    result('w1', [text('written')]),
    result('s1', [tinyPng]),
    result('c1', [text('ok')]),
    result('s2', [tinyPng]),
  ]);
  const built = buildTurnContent([
    {
      role: 'assistant',
      content: [
        call('g1', 'grep', { path: 'src/render.py', pattern: 'preview|sandbox' }),
        call('r1', 'read', { path: 'docs/mockups.md' }),
        call('w1', 'write', { path: 'chat-progress-preview.html', content: 'a\nb\nc' }),
        call('s1', 'browser_screenshot', {}),
        call('c1', 'bash', { command: 'curl -s localhost:8080' }),
        call('s2', 'browser_screenshot', {}),
      ],
    },
  ], results, false);

  const blocks = buildNarrativeBlocks(built.segments);
  const phases = buildNarrativePhases(blocks[0].entries, results, blocks[0].toolImages);

  assert.equal(phases.length, 3);
  assert.equal(phases[0].steps[0].prefix, '已在');
  assert.equal(phases[0].steps[0].fileLabel, 'src/render.py');
  assert.equal(phases[0].steps[0].detail, '中搜索“preview|sandbox”');
  assert.equal(phases[0].steps[1].prefix, '已读取');
  assert.equal(phases[0].steps[1].fileLabel, 'docs/mockups.md');

  assert.equal(phases[1].steps[0].prefix, '已创建');
  assert.equal(phases[1].steps[0].fileLabel, 'chat-progress-preview.html');
  assert.deepEqual(phases[1].steps[0].diff, { added: 3, removed: 0 });

  assert.equal(phases[2].category, 'verify');
  assert.equal(phases[2].imageCount, 2);
});

test('resolveTurnFilePath resolves nested relative paths from prose to the exact file touched in the turn', () => {
  const cwd = '/Users/demo/workspace/misc';
  const messages = [{
    role: 'assistant',
    content: [
      call('w1', 'write', { path: `${cwd}/dsh-workbench/docs/PLAN.md` }),
      call('w2', 'write', { path: `${cwd}/dsh-workbench/package.json` }),
      call('w3', 'write', { path: `${cwd}/dsh-workbench/apps/server/package.json` }),
    ],
  }];
  const paths = collectTurnFilePaths(messages);
  assert.equal(resolveTurnFilePath('docs/PLAN.md', paths, cwd), `${cwd}/dsh-workbench/docs/PLAN.md`);
  assert.equal(resolveTurnFilePath('./docs/PLAN.md', paths, cwd), `${cwd}/dsh-workbench/docs/PLAN.md`);
  assert.equal(resolveTurnFilePath('PLAN.md', paths, cwd), `${cwd}/dsh-workbench/docs/PLAN.md`);
  // Ambiguous bare filename does not guess blindly, while qualified subpath resolves cleanly.
  assert.equal(resolveTurnFilePath('package.json', paths, cwd), undefined);
  assert.equal(resolveTurnFilePath('apps/server/package.json', paths, cwd), `${cwd}/dsh-workbench/apps/server/package.json`);
});

test('computeTurnTiming and formatTurnDuration calculate elapsed duration for the turn accurately', () => {
  const start = 1_700_000_000_000;
  const end = start + 137_000; // 2m 17s
  const messages = [
    { role: 'assistant', timestamp: start + 12_000, content: [call('c1', 'bash', { command: 'ls' })] },
    { role: 'assistant', timestamp: end, content: [text('done')] },
  ];
  const results = new Map([['c1', { role: 'toolResult', toolCallId: 'c1', timestamp: start + 25_000, content: [text('ok')] }]]);

  const timing = computeTurnTiming(messages, results, [{ createdAt: start + 1_000 }], start);
  assert.equal(timing.startMs, start);
  assert.equal(timing.endMs, end);
  assert.equal(formatTurnDuration(timing.endMs - timing.startMs), '用时 2分 17秒');

  // Queued message waiting >60s before execution measures from first provider request.
  const queuedTiming = computeTurnTiming(messages, results, [{ createdAt: start + 1_000 }], start - 180_000);
  assert.equal(queuedTiming.startMs, start + 1_000);
  assert.equal(formatTurnDuration(18_400), '用时 18秒');
  assert.equal(formatTurnDuration(3_900_000), '用时 1小时 5分');
  assert.equal(formatTurnDuration(200), '');
});

test('computeTurnTiming accounts for assistant durationMs on single-step and final-step turns', () => {
  const start = 1_796_441_000_000;
  // Single-step reply: assistant.timestamp is generation start (+200ms), durationMs is 45s.
  const singleStep = computeTurnTiming(
    [{ role: 'assistant', timestamp: start + 200, durationMs: 45_000, content: [text('done')] }],
    new Map(),
    [{ createdAt: start + 150 }],
    start,
  );
  assert.equal(singleStep.startMs, start);
  assert.equal(singleStep.endMs, start + 45_200);
  assert.equal(singleStep.durationMs, 45_200);
  assert.equal(formatTurnDuration(singleStep.durationMs), '用时 45秒');

  // Multi-step reply: tool took 60s, final assistant generation took 30s.
  const multiStep = computeTurnTiming(
    [
      { role: 'assistant', timestamp: start + 200, durationMs: 9_800, content: [call('c1', 'bash', { command: 'npm test' })] },
      { role: 'assistant', timestamp: start + 70_100, durationMs: 30_000, content: [text('all green')] },
    ],
    new Map([
      ['c1', { role: 'toolResult', toolCallId: 'c1', timestamp: start + 70_000, durationMs: 59_900, content: [text('ok')] }],
    ]),
    [{ createdAt: start + 150 }],
    start,
  );
  assert.equal(multiStep.durationMs, 100_100);
  assert.equal(formatTurnDuration(multiStep.durationMs), '用时 1分 40秒');
});

test('computeTurnTiming ignores stale traces and excludes multi-hour idle gaps across resumed runs', () => {
  const t0 = 1_796_367_267_000;
  const resumedAt = t0 + 20 * 3_600_000; // 20 hours later

  // Stale trace from hours before user message cannot pull startMs backwards.
  const withStaleTrace = computeTurnTiming(
    [{ role: 'assistant', timestamp: resumedAt + 500, durationMs: 12_000, taskId: '29994', content: [text('ok')] }],
    new Map(),
    [
      { createdAt: t0, taskId: '29392' },
      { createdAt: resumedAt + 450, taskId: '29994' },
    ],
    resumedAt,
  );
  assert.equal(withStaleTrace.startMs, resumedAt);
  assert.equal(withStaleTrace.durationMs, 12_500);
  assert.equal(formatTurnDuration(withStaleTrace.durationMs), '用时 13秒');

  // Turn ran 45s, was aborted, then resumed 20h later and ran live for 10s before finishing at 30s.
  const seg1Messages = [
    { role: 'assistant', timestamp: t0 + 200, durationMs: 14_800, taskId: 't1', content: [call('c1', 'bash', { command: 'ls' })] },
  ];
  const seg1Results = new Map([
    ['c1', { role: 'toolResult', toolCallId: 'c1', timestamp: t0 + 45_000, durationMs: 29_900, content: [text('ok')] }],
  ]);

  // Right after clicking "从断点继续" (live, before new assistant message arrives):
  const liveResumed = computeTurnTiming(
    seg1Messages,
    seg1Results,
    [{ createdAt: t0 + 150, taskId: 't1' }],
    t0,
    { live: true, runStartedAt: resumedAt },
  );
  assert.equal(liveResumed.priorActiveMs, 45_000);
  assert.equal(liveResumed.liveStartMs, resumedAt);

  // After resumed segment completes in 30s:
  const completedResumed = computeTurnTiming(
    [
      ...seg1Messages,
      { role: 'assistant', timestamp: resumedAt + 200, durationMs: 29_800, taskId: 't2', content: [text('finished')] },
    ],
    seg1Results,
    [{ createdAt: t0 + 150, taskId: 't1' }, { createdAt: resumedAt + 150, taskId: 't2' }],
    t0,
  );
  assert.equal(completedResumed.durationMs, 74_850);
  assert.equal(formatTurnDuration(completedResumed.durationMs), '用时 1分 15秒');
});

test('computeTurnTiming keeps live timer continuous while a long tool is executing', () => {
  const start = 1_796_441_000_000;
  const liveLongTool = computeTurnTiming(
    [{ role: 'assistant', timestamp: start + 200, durationMs: 5_000, content: [call('c1', 'bash', { command: 'sleep 300' })] }],
    new Map(),
    [{ createdAt: start + 150 }],
    start,
    { live: true, runStartedAt: start + 100 },
  );
  assert.equal(liveLongTool.priorActiveMs, 0);
  assert.equal(liveLongTool.liveStartMs, start);
});

test('live streaming respects browser_type privacy and redacted thinking', () => {
  const built = buildTurnContent([
    {
      role: 'assistant',
      content: [
        thinking('敏感内部推理', true),
        call('t1', 'browser_type', { text: 'secret-token' }),
      ],
    },
  ], new Map(), true);

  const blocks = buildNarrativeBlocks(built.segments);
  const phases = buildNarrativePhases(blocks[0].entries, new Map(), blocks[0].toolImages);
  assert.equal(phases.length, 1);
  assert.equal(phases[0].steps[1].prefix, '正在填写网页表单');
  const renderedText = [
    phases[0].headline,
    ...phases[0].steps.flatMap((step) => [step.prefix, step.fileLabel, step.detail, step.liveThoughtExcerpt]),
  ].filter(Boolean).join(' ');
  assert.doesNotMatch(renderedText, /secret-token|敏感内部推理/);
});

test('summarizeNarrativeWorkstream and summarizeNarrativeJournal honestly reflect mixed actions with neutral summary icon', () => {
  const results = new Map([
    result('e1', [{ type: 'text', text: 'edited' }]),
    result('c1', [{ type: 'text', text: 'ok' }]),
    result('c2', [{ type: 'text', text: 'ok' }]),
    result('m1', [{ type: 'text', text: 'mcp ok' }]),
  ]);
  const built = buildTurnContent([
    {
      role: 'assistant',
      content: [
        thinking('先修改测试脚本，再重新运行校验。'),
        call('e1', 'edit', { path: 'scripts/qa/qa-browser.mjs' }),
        call('c1', 'bash', { command: 'node scripts/qa/qa-browser.mjs' }),
        call('c2', 'bash', { command: 'git diff --stat' }),
        call('m1', 'mcp__github__list_issues', {}),
      ],
    },
  ], results, false);

  const blocks = buildNarrativeBlocks(built.segments);
  const phases = buildNarrativePhases(blocks[0].entries, results, blocks[0].toolImages);
  const allSteps = phases.flatMap((phase) => phase.steps);
  const summary = summarizeNarrativeWorkstream(phases, allSteps);
  assert.equal(summary.icon, 'summary');
  assert.equal(summary.title, '执行过程');
  assert.equal(summary.meta, '修改 qa-browser.mjs · 运行 2 条命令 · 调用工具 1 次');

  const journalSummary = summarizeNarrativeJournal(allSteps, 1);
  assert.equal(journalSummary.icon, 'summary');
  assert.equal(journalSummary.title, '执行过程');
  assert.equal(journalSummary.meta, '修改 qa-browser.mjs · 运行 2 条命令 · 调用工具 1 次');

  // Mixed bash + thinking never pretends to be bash-only.
  const bashAndThinkResults = new Map([
    result('b1', [{ type: 'text', text: 'ok' }]),
    result('b2', [{ type: 'text', text: 'ok' }]),
  ]);
  const bashAndThink = buildTurnContent([
    {
      role: 'assistant',
      content: [
        thinking('分析命令输出'),
        call('b1', 'bash', { command: 'ls' }),
        thinking('继续检查'),
        call('b2', 'bash', { command: 'pwd' }),
      ],
    },
  ], bashAndThinkResults, false);
  const btPhases = buildNarrativePhases(buildNarrativeBlocks(bashAndThink.segments)[0].entries, bashAndThinkResults);
  const btSteps = btPhases.flatMap((phase) => phase.steps);
  const btJournal = summarizeNarrativeJournal(btSteps, 1);
  assert.equal(btJournal.icon, 'summary');
  assert.equal(btJournal.title, '执行过程');
  assert.equal(btJournal.meta, '运行 2 条命令 · 思考 2 次');
});

test('partitionTurnNarrativeBlocks folds multi-cycle work + narration ahead of final answer while preserving generated images', () => {
  const built = buildTurnContent([
    { role: 'assistant', content: [text('先检查测试日志。'), call('c1', 'bash', { command: 'npm test' })] },
    { role: 'assistant', content: [text('发现失败点，继续修复。'), call('e1', 'edit', { path: 'src/app.ts' })] },
    { role: 'assistant', content: [call('g1', 'generate_image', { prompt: 'diagram' })] },
    { role: 'assistant', content: [text('已定位根因并修复完成。')] },
  ], new Map([
    result('c1', [{ type: 'text', text: 'failed' }]),
    result('e1', [{ type: 'text', text: 'edited' }]),
    result('g1', [{ type: 'text', text: 'ok' }, tinyPng]),
  ]), false);

  const blocks = buildNarrativeBlocks(built.segments);
  const partitioned = partitionTurnNarrativeBlocks(blocks);
  assert.equal(partitioned.useProcessJournal, true);
  assert.equal(partitioned.hasFinalAnswer, true);
  assert.equal(partitioned.processImages.length, 0);
  assert.equal(partitioned.trailingBlocks.some((block) => block.kind === 'images'), true);
  assert.equal(partitioned.trailingBlocks.some((block) => block.kind === 'text' && block.text.includes('已定位根因')), true);
  assert.deepEqual(
    partitioned.processBlocks.map((block) => block.kind),
    ['text', 'work', 'text', 'work'],
  );

  // Single work block + final answer stays a simple NarrativeWorkstream without extra journal wrapping.
  const simple = partitionTurnNarrativeBlocks(buildNarrativeBlocks(buildTurnContent([
    { role: 'assistant', content: [call('r1', 'read', { path: 'README.md' })] },
    { role: 'assistant', content: [text('读取完成。')] },
  ], new Map([result('r1', [{ type: 'text', text: 'hi' }])]), false).segments));
  assert.equal(simple.useProcessJournal, false);
  assert.equal(simple.hasFinalAnswer, true);
});
