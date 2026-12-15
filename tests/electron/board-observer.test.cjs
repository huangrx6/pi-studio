const test = require('node:test');
const assert = require('node:assert/strict');
const {
  trackMilestones, compose, sourcesFor, budgetAllows, projectReading,
  extractAnswerText, diagramInputFor,
} = require('../../electron/main/domains/team/board-observer.cjs');
const { compileBoardHtmlDiagram } = require('../../electron/main/domains/team/board-html-card.cjs');

test('editor cannot rewrite, reorder or omit source material, inject markup or mix branches', () => {
  const event = { id: 'a', content: '只有用例全部通过时，才合入 <main>。\n\n未审查，不可发布。', resolved: true,
    payload: { thinking: 'private', toolCalls: [{ summary: 'hidden' }] } };
  const input = sourcesFor(event, [
    { id: 'r', kind: 'child_receipt', payload: { answerEventId: 'b' }, content: '另一条分支的报告，仅适用于那个分支。' },
  ]);
  assert.deepEqual(input.map(s => s.text), event.content.split('\n\n'));
  const ids = input.map(s => s.id);
  assert.equal(compose({ layout:'focus', ids:ids.slice(0,1) }, input), null);
  assert.equal(compose({ layout:'comparison', ids:[...ids].reverse() }, input), null);
  assert.equal(compose({ layout:'<script>', ids }, input), null);
  const recipe = { layout:'comparison', ids, html:'<script>', text:'已审查通过' };
  const card = compose(recipe, input);
  assert.match(card.html, /只有用例全部通过时，才合入 &lt;main&gt;。/);
  assert.match(card.html, /未审查，不可发布/);
  assert.doesNotMatch(card.html,/script|已审查通过|private|hidden/);
  event.payload.readingLog = [{ ...recipe, outcome:'applied', texts: input.map(s=>s.text) }];
  assert.match(projectReading(event).payload.readingLog[0].scene.shellHtml, /<!doctype html>/i);
  assert(!JSON.stringify(event).includes('shellHtml'));
});

test('do not transmit incomplete paragraphs, hidden code or credentials', () => {
  const content = '已审核，但未执行写入。\n\n```js\n\nconst secret = "do not forward";\n\n```\n\n{{secret:token}} 是凭据\n\n还没有写完的文本';
  const result = sourcesFor({ id: 'x', content, resolved: false }, []);
  assert.deepEqual(result.map(s => s.text), ['已审核，但未执行写入。']);
});

test('process snapshots stay local (0 paid calls) and at most one automatic final edit is allowed', () => {
  const log = [{ phase: 'progress', at: 1200 }];
  assert.equal(budgetAllows(log, 'progress', 5000), false);
  assert.equal(budgetAllows(log, 'progress', 100_000), false);
  assert.equal(budgetAllows(log, 'milestone', 999_999), false);
  assert.equal(budgetAllows(log, 'final', 20_000), true);
  const settled = [...log, { phase: 'final', at: 20_000 }];
  assert.equal(budgetAllows(settled, 'final', 222_222), false);
  assert.equal(budgetAllows(settled, 'progress', 222_222), false);
});

test('P0 streaming replay exposes blocks 0 -> 1 -> 2 -> 3 immediately without waiting for trailing newline', () => {
  const { parseOpenUI } = require('../../electron/main/domains/team/board-openui.cjs');
  const lines = [
    'root = Board("KV Cache","复用历史 K/V",[a,b,c])',
    'a = Flow("解码流程",[["当前 token","计算","新增 K/V"],["历史 K/V","读取","注意力"]])',
    'b = Note("核心限制","缓存占用显存","warning")',
    'c = Note("适用范围","仅解码阶段收益最大","info")',
  ];
  const countItems = scene => (scene?.response?.match(/^(?:[a-zA-Z]\w*)\s*=\s*(?:Flow|Note)\(/gm) || []).length;
  const s0 = parseOpenUI(lines[0], { final: false });
  assert.equal(countItems(s0), 0);
  // First block complete WITHOUT trailing newline (A01)
  const s1 = parseOpenUI(lines.slice(0, 2).join('\n'), { final: false });
  assert.equal(countItems(s1), 1);
  // Pending projection of serialized snapshot keeps exact same 1 block (no off-by-one lag)
  const p1 = projectReading({ payload: { readingLog: [{ kind: 'diagram', outcome: 'pending', openui: s1.response }] } });
  assert.equal(countItems(p1.payload.readingLog[0].scene), 1);

  const s2 = parseOpenUI(lines.slice(0, 3).join('\n'), { final: false });
  assert.equal(countItems(s2), 2);
  const p2 = projectReading({ payload: { readingLog: [{ kind: 'diagram', outcome: 'pending', openui: s2.response }] } });
  assert.equal(countItems(p2.payload.readingLog[0].scene), 2);

  const s3 = parseOpenUI(lines.join('\n'), { final: true });
  assert.equal(countItems(s3), 3);
});


test('compact snapshots retain counts and only allow playback of unchanged prefixes', () => {
  const track = trackMilestones();
  const live = { steps: [{kind:'tool'}], text: '通过 3 项' };
  assert.equal(track(live, 0).length, 1);
  assert.equal(track(live, 1), undefined);
  const records = track({ ...live, steps:Array(6).fill({kind:'tool'}), text:'通过 3 项，待检查' }, 300);
  const project = content => projectReading({ content, payload:{ readingSnapshots: records } }).payload.readingSnapshots;
  assert.deepEqual(project('通过 3 项，已结束').map(s=>s.available), [true,false]);
  assert.deepEqual(project('通过 2 项').map(s=>s.available), [false,false]);
  assert.equal(records.at(-1).tools,6);
  assert.equal(JSON.stringify(records).includes('通过 3 项'),false);
});

test('extractAnswerText and diagramInputFor drop mid-run chatter, preserve markdown, neutralize schemes, and isolate branches', () => {
  const event = {
    id: 'ans-1',
    resolved: true,
    content: '我会先检查目录。\n\n接下来统计依赖。\n\n## 审查结论\n\n- 模块：`domains/`（31 个）\n- 协议：`pi-ext://` 与 `https://example.com/registry.json`\n- 凭据占位：{{secret:API_KEY}}',
    payload: {
      thinking: '私有思考内容',
      toolCalls: [{ summary: '秘密命令行' }],
      steps: [
        { kind: 'text', text: '我会先检查目录。' },
        { kind: 'tool', name: 'bash', summary: 'ls' },
        { kind: 'text', text: '接下来统计依赖。' },
        { kind: 'tool', name: 'grep', summary: 'require' },
        { kind: 'text', text: '## 审查结论\n\n- 模块：`domains/`（31 个）\n- 协议：`pi-ext://` 与 `https://example.com/registry.json`\n- 凭据占位：{{secret:API_KEY}}' },
      ],
    },
  };
  const extracted = extractAnswerText(event);
  assert.doesNotMatch(extracted, /我会先检查目录|接下来统计依赖/);
  assert.match(extracted, /^## 审查结论/);

  const input = diagramInputFor(event, [
    { id: 'r-own', kind: 'child_receipt', payload: { answerEventId: 'ans-1' }, content: '子任务完成 3 项检查' },
    { id: 'r-other', kind: 'child_receipt', payload: { answerEventId: 'ans-2' }, content: '另一分支回执' },
  ]);
  assert.ok(input);
  assert.match(input.answer, /审查结论/);
  assert.match(input.answer, /`domains\/`/);
  assert.doesNotMatch(input.answer, /我会先检查目录|私有思考内容|秘密命令行|另一分支回执/);
  assert.doesNotMatch(input.answer, /https?:\/\/|pi-ext:\/\/|\{\{secret:/i);
  assert.deepEqual(input.related.map(r => r.id), ['r-own']);
});

test('compileBoardHtmlDiagram allows free HTML+SVG, normalizes stray colors, rejects scripts/URLs, and projects shell on read', () => {
  assert.equal(compileBoardHtmlDiagram('<div class="w-diagram"><script>alert(1)</script></div>', 'bad'), null);
  assert.equal(compileBoardHtmlDiagram('<div class="w-diagram"><a href="https://evil.test">x</a></div>', 'bad'), null);
  assert.equal(compileBoardHtmlDiagram('<div class="w-diagram">{{secret:TOKEN}}</div>', 'bad'), null);

  const svgWithRawColor = '<div class="w-diagram"><style>.box{background:#ffffff;border:1px solid #ccc;color:#222}</style><svg viewBox="0 0 240 80"><rect width="220" height="60" fill="#3b82f6" stroke="#1d4ed8"/><text x="16" y="36">架构图</text></svg></div>';
  const compiled = compileBoardHtmlDiagram(svgWithRawColor, '项目架构图解');
  assert.ok(compiled);
  assert.equal(compiled.kind, 'html');
  assert.match(compiled.html, /<svg viewBox="0 0 240 80">/);
  assert.doesNotMatch(compiled.html, /#[0-9a-f]{3,6}/i);

  const event = {
    id: 'e1',
    content: '架构审查报告',
    payload: {
      readingLog: [{ at: 1, phase: 'final', kind: 'diagram', model: 'm', ids: ['e1'], outcome: 'applied', alt: compiled.alt, html: compiled.html }],
    },
  };
  const projected = projectReading(event);
  assert.match(projected.payload.readingLog[0].scene.shellHtml, /<!doctype html>/i);
  assert.equal(JSON.stringify(event).includes('shellHtml'), false);
});

test('manual phase bypasses automatic stage/final budget without consuming it', () => {
  const log = [{ phase: 'manual', at: 1000 }, { phase: 'final', at: 2000 }];
  assert.equal(budgetAllows(log, 'manual', 2001), true);
  assert.equal(budgetAllows(log, 'final', 999999), false);
  assert.equal(budgetAllows(log, 'progress', 999999), false);
  assert.equal(budgetAllows([{ phase: 'manual', at: 1000 }], 'progress', 1005), false);
});

test('P0 secret redaction covers plain, JSON, escaped JSON, and OpenUI Code blocks', () => {
  const { redactDrawingText } = require('../../electron/main/domains/team/board-records.cjs');
  const samples = [
    'password=QA_DEMO_VALUE_ONLY',
    '{"password":"QA_DEMO_VALUE_ONLY"}',
    '"{\\"password\\":\\"QA_DEMO_VALUE_ONLY\\"}"',
    'Code("json", "{\\"password\\":\\"QA_DEMO_VALUE_ONLY\\"}")',
  ];
  for (const s of samples) {
    const clean = redactDrawingText(s);
    assert.ok(clean, s);
    assert.equal(clean.includes('QA_DEMO_VALUE_ONLY'), false, `leaked in redactDrawingText: ${s}`);
  }

  const input = diagramInputFor({
    id: 'ans-sec',
    resolved: true,
    content: '配置示例：\n```json\n{"password":"QA_DEMO_VALUE_ONLY","api_key":"QA_DEMO_VALUE_ONLY"}\n```\n字符串 `"{\\"password\\":\\"QA_DEMO_VALUE_ONLY\\"}"`',
    payload: {},
  }, []);
  assert.ok(input);
  assert.equal(input.answer.includes('QA_DEMO_VALUE_ONLY'), false, 'diagramInputFor must redact JSON and escaped JSON secrets');
});

test('P1 full-lifecycle timeout during slow redaction, sync cancel during pending notify, and structured-only failure logs', async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-observer-lifecycle-'));
  const prevDb = process.env.PI_STUDIO_DB;
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_DB = path.join(tempDir, 'studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = tempDir;

  const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { saveTeamSettings } = require('../../electron/main/domains/team/team-store.cjs');
  const { createThread, appendThreadEvent, getThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');

  // Install isolated module mocks for secrets, models, and logger before requiring a fresh board-observer instance.
  const observerPath = require.resolve('../../electron/main/domains/team/board-observer.cjs');
  const secretsPath = require.resolve('../../electron/main/domains/secrets/index.cjs');
  const modelsPath = require.resolve('../../electron/main/domains/models/index.cjs');
  const logsPath = require.resolve('../../electron/main/domains/logs/index.cjs');

  const origObserver = require.cache[observerPath];
  const origSecrets = require.cache[secretsPath];
  const origModels = require.cache[modelsPath];
  const origLogs = require.cache[logsPath];

  let pendingRedaction;
  let adapterCalls = 0;
  let streamSimple;
  let mockResponseText = '';
  let providerFailure = '';
  const preview = process.env.PI_STUDIO_BOARD_LOG_PREVIEW;
  delete process.env.PI_STUDIO_BOARD_LOG_PREVIEW;
  t.after(() => {
    if (preview === undefined) delete process.env.PI_STUDIO_BOARD_LOG_PREVIEW;
    else process.env.PI_STUDIO_BOARD_LOG_PREVIEW = preview;
  });
  const warnLogs = [];

  const mockSecretsExports = {
    ...(origSecrets?.exports || require(secretsPath)),
    redactToolSecrets: async (value) => {
      if (pendingRedaction) await pendingRedaction;
      return value;
    },
  };
  const mockModelObj = { provider: 'mock', id: 'fast', maxTokens: 4096 };
  const mockModelsExports = {
    ...(origModels?.exports || require(modelsPath)),
    enabledRuntimeModel: () => mockModelObj,
    getStudioModelsRuntime: async () => ({
      models: {
        streamSimple,
        completeSimple: async () => {
          adapterCalls += 1;
          if (providerFailure) throw new Error(providerFailure);
          return { content: [{ type: 'text', text: mockResponseText }], stopReason: 'stop' };
        },
        getAll: () => [mockModelObj],
        find: () => mockModelObj,
      },
    }),
  };
  const mockLogsExports = {
    ...(origLogs?.exports || require(logsPath)),
    getAppLogger: () => ({
      info: () => {},
      warn: (scope, eventName, msg, payload) => {
        warnLogs.push({ scope, eventName, msg, payload });
      },
    }),
  };

  require.cache[secretsPath] = { id: secretsPath, filename: secretsPath, loaded: true, exports: mockSecretsExports };
  require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: mockModelsExports };
  require.cache[logsPath] = { id: logsPath, filename: logsPath, loaded: true, exports: mockLogsExports };
  delete require.cache[observerPath];

  t.after(() => {
    if (origObserver) require.cache[observerPath] = origObserver;
    else delete require.cache[observerPath];
    if (origSecrets) require.cache[secretsPath] = origSecrets;
    if (origModels) require.cache[modelsPath] = origModels;
    if (origLogs) require.cache[logsPath] = origLogs;
    closeStudioDatabase();
    if (prevDb !== undefined) process.env.PI_STUDIO_DB = prevDb;
    else delete process.env.PI_STUDIO_DB;
    if (prevUserData !== undefined) process.env.PI_STUDIO_USER_DATA = prevUserData;
    else delete process.env.PI_STUDIO_USER_DATA;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const db = getStudioDatabase();
  db.upsertProvider({ id: 'mock', name: 'mock', baseUrl: 'https://mock.invalid/v1', enabled: true });
  db.upsertModel({ providerId: 'mock', modelId: 'fast', api: 'openai-completions', name: 'fast', enabled: true, source: 'custom' });
  saveTeamSettings({ boardAutoDraw: true, boardModelRef: 'mock/fast' });

  const thread = createThread(tempDir, { title: '生命周期测试', isolation: 'workspace' });
  const userEv = appendThreadEvent(thread.id, { kind: 'user_message', content: '测试问题', resolved: true });
  const ansEv = appendThreadEvent(thread.id, {
    kind: 'agent_turn',
    content: '这是一段足够长的详细回答，用于验证超时、同步取消与结构化错误日志的完整生命周期。'.repeat(3),
    resolved: true,
    payload: { userEventId: userEv.id, streaming: false, readingVersion: 1 },
  });

  const freshObserver = require('../../electron/main/domains/team/board-observer.cjs');

  // Verify cancellation without depending on a wall-clock threshold on busy CI.
  let release;
  pendingRedaction = new Promise(resolve => { release = resolve; });
  const fallback = setTimeout(release, 3000);
  const timeoutRes = await freshObserver.generateReadingDiagramNow(thread.id, ansEv.id, () => {}, { timeoutMs: 15 });
  clearTimeout(fallback);
  release();
  pendingRedaction = undefined;
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.reason, 'timeout');
  assert.equal(adapterCalls, 0);
  const logAfterTimeout = getThreadEvent(ansEv.id).payload.readingLog;
  assert.equal(logAfterTimeout.at(-1).outcome, 'timeout');
  assert.ok(warnLogs.some(l => l.eventName === 'team.board_openui_failed' && l.payload?.meta?.outcome === 'timeout'));

  // 2. Synchronous cancel during first pending notify must never call adapter and must match DB outcome
  adapterCalls = 0;
  let cancelledOnce = false;
  const cancelRes = await freshObserver.generateReadingDiagramNow(thread.id, ansEv.id, () => {
    if (!cancelledOnce) {
      cancelledOnce = true;
      freshObserver.cancelReading(thread.id, ansEv.id);
    }
  });
  assert.equal(adapterCalls, 0, 'adapter must not be called after synchronous cancel in pending notify');
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.reason, 'cancelled');
  assert.equal(getThreadEvent(ansEv.id).payload.readingLog.at(-1).outcome, 'cancelled');

  // 3. Invalid mid-file Table failure logs structured location/columns WITHOUT raw outputHead/outputTail or leaked JSON secrets
  warnLogs.length = 0;
  mockResponseText = [
    'root = Board("结果", "摘要", [c1, results])',
    'c1 = Code("json", "{\\"password\\":\\"QA_DEMO_VALUE_ONLY\\"}")',
    'results = Table("核查", ["A","B","C"], [["ok",1,2],["bad",3]])',
  ].join('\n');
  const invalidRes = await freshObserver.generateReadingDiagramNow(thread.id, ansEv.id, () => {});
  assert.equal(invalidRes.ok, false);
  assert.equal(invalidRes.reason, 'invalid_openui');
  assert.equal(invalidRes.detail, 'data:Table');
  const failLog = warnLogs.find(l => l.eventName === 'team.board_openui_failed' && l.payload?.meta?.reason === 'data:Table');
  assert.ok(failLog);
  assert.equal(failLog.payload.meta.componentId, 'results');
  assert.equal(failLog.payload.meta.lineNumber, 3);
  assert.equal(failLog.payload.meta.field, 'rows[1]');
  assert.equal(failLog.payload.meta.expectedColumns, 3);
  assert.equal(failLog.payload.meta.actualColumns, 2);
  assert.equal(failLog.payload.meta.outputHead, undefined, 'default logs must not dump raw outputHead');
  assert.equal(failLog.payload.meta.outputTail, undefined, 'default logs must not dump raw outputTail');
  assert.equal(JSON.stringify(failLog).includes('QA_DEMO_VALUE_ONLY'), false);

  const run = options => freshObserver.generateReadingDiagramNow(thread.id, ansEv.id, () => {}, options);
  process.env.PI_STUDIO_BOARD_LOG_PREVIEW = '1';
  await run();
  delete process.env.PI_STUDIO_BOARD_LOG_PREVIEW;
  assert.match(warnLogs.at(-1).payload.meta.outputHead, /REDACTED/);
  assert.doesNotMatch(JSON.stringify(warnLogs.at(-1)), /QA_DEMO_VALUE_ONLY/);

  mockResponseText = 'root=Board("原始","摘要",[intro])\nintro=Note("T","保留正文")';
  assert.equal((await run()).outcome, 'applied');
  mockResponseText = 'root=Board("空","摘要",[])';
  assert.equal((await run()).detail, 'empty_board');
  const projected = freshObserver.projectReading(getThreadEvent(ansEv.id));
  assert.match(projected.payload.boardPresentation.scene.response, /保留正文/);

  // The SDK owns the model window. Never promote an incomplete replacement.
  mockModelObj.maxTokens = 393216;
  let result = 'length';
  let options;
  streamSimple = (_model, _context, opts) => {
    options = opts;
    adapterCalls++;
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'thinking_delta', delta: 'PRIVATE_REASONING'.repeat(10000) };
        yield { type: 'text_delta', delta: mockResponseText };
      },
      result: async () => ({ stopReason: result, usage: { output: 12345 }, content: [] }),
    };
  };
  mockResponseText = 'root=Board("增量","",[a,b])\na=Flow("已完成",[["甲","调用","乙"]])\nb=Note("未完成';
  const before = adapterCalls;
  const stopped = await run();
  assert.equal(adapterCalls, before + 1);
  assert.equal(Object.hasOwn(options, 'maxTokens'), false);
  assert.equal(stopped.reason, 'incomplete');
  assert.equal(stopped.completedBlocks, 1);
  const partial = freshObserver.projectReading(getThreadEvent(ansEv.id));
  assert.match(partial.payload.boardPresentation.scene.response, /保留正文/);
  const saved = partial.payload.readingLog.at(-1);
  assert.equal(saved.outcome, 'incomplete');
  assert.match(saved.scene.response, /已完成/);
  assert.doesNotMatch(saved.scene.response, /未完成/);
  assert.equal(saved.metrics.maxTokens, 393216);
  assert.equal(warnLogs.at(-1).payload.meta.outputTokens, 12345);
  assert.doesNotMatch(JSON.stringify([warnLogs, partial]), /PRIVATE_REASONING/);

  mockResponseText = '{"version":1,"operations":[{"op":"add","sources":["s1"],"block":{"kind":"Note","props":{"title":"建议","body":"已完成"}}},{"op":"archive"';
  assert.equal((await run()).completedBlocks, 1);
  const savedPlan = freshObserver.projectReading(getThreadEvent(ansEv.id)).payload.readingLog.at(-1);
  assert.match(savedPlan.scene.response, /已完成/);
  assert.doesNotMatch(savedPlan.scene.response, /保留正文/);

  result = 'stop';
  const big = '长'.repeat(46000);
  mockResponseText = 'root=Board("长图解","",[a])\na=Code("text","' + big + '")';
  assert.equal((await run()).outcome, 'applied');
  assert.ok(freshObserver.projectReading(getThreadEvent(ansEv.id)).payload.boardPresentation.scene.response.includes(big));
  streamSimple = undefined;

  providerFailure = 'PRIVATE_PROVIDER_CONTENT';
  assert.equal((await run()).reason, 'provider_error');
  assert.doesNotMatch(JSON.stringify(warnLogs), /PRIVATE_PROVIDER_CONTENT/);
  const calls = adapterCalls;
  assert.equal((await run({ timeoutMs: 0 })).reason, 'timeout');
  assert.equal(adapterCalls, calls);
  assert.equal(getThreadEvent(ansEv.id).payload.readingLog.at(-1).outcome, 'timeout');
});

test('observer preserves facts after short secrets and masks escaped values before clipping', () => {
  const { redactDrawingText } = require('../../electron/main/domains/team/board-records.cjs');
  let input = JSON.stringify({ password: 'before"QA_TAIL\\', credentials: [{ value: 'QA_NESTED' }], ok: 'KEEP' });
  for (let i = 0; i < 4; i++) {
    const result = redactDrawingText(input);
    assert.doesNotMatch(result, /QA_TAIL|QA_NESTED|before/);
    assert.match(result, /KEEP/);
    input = JSON.stringify(input);
  }
  assert.doesNotMatch(redactDrawingText('{"password":"QA_INCOMPLETE', 20), /QA_/);
  const encoded = String.raw`{"pass\u0077ord":"QA_HIDDEN","token":"https://x?key=B","ok":"KEEP"}`;
  for (const json of [encoded, JSON.stringify(encoded)]) {
    assert.doesNotMatch(redactDrawingText(json), /QA_HIDDEN/);
    assert.match(redactDrawingText(json), /KEEP/);
  }
  assert.doesNotMatch(redactDrawingText('--token="QA_A QA_B" --password "QA_C QA_D"'), /QA_/);
  assert.doesNotMatch(redactDrawingText('password=A&QA_TAIL --token=A,QA_MORE'), /QA_/);
  assert.doesNotMatch(redactDrawingText('Authorization: Bearer QA_X\nAuthorization: Basic QA_Y'), /QA_/);
  const pack = diagramInputFor({ id: 'a', content: '{"password":"x"}末尾事实', resolved: true, payload: {} },
    [{ id: 'b', kind: 'child_receipt', payload: { answerEventId: 'a' }, content: 'token=x 最后回执' }]);
  assert.match(pack.answer, /末尾事实$/);
  assert.match(JSON.stringify(pack), /最后回执/);
});

test('diagram input preserves public conclusions beyond the old character cutoff', () => {
  const answer = '公开内容'.repeat(8000) + '最终依据';
  const pack = diagramInputFor({ id: 'long', resolved: true, content: answer, payload: { thinking: 'PRIVATE' } });
  assert.equal(pack.answer, answer);
});
