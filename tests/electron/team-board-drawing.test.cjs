'use strict';

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { randomUUID, createHash } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');

const profile = mkdtempSync(path.join(tmpdir(), 'pi-board-'));
process.env.PI_STUDIO_USER_DATA = profile;
process.env.PI_STUDIO_DB = path.join(profile, 'test.sqlite');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { saveConversationTitleSettings } = require('../../electron/main/core/app-settings.cjs');
const { saveTeamSettings, getTeamSettings } = require('../../electron/main/domains/team/team-store.cjs');
const {
  appendThreadEvent, createThread, deleteThreadRows, getThreadEvent, listThreadEvents, updateThreadEvent,
} = require('../../electron/main/domains/team/team-thread-store.cjs');
const {
  createBoardDrawer, drawingReasoningOption, IDLE_TIMEOUT_MS, resolveDrawingMaxTokens, progressOf,
} = require('./helpers/board-legacy/board-drawing.cjs');
const {
  readBoardDrawing, readBoardDrawings,
  teamBoardImage, teamBoardAttachImage, teamBoardRemoveImage,
  teamBoardAttachFiles, teamBoardRemoveFile,
} = require('../../electron/main/domains/team/board-drawing.cjs');
const { executionTurn, prepareThreadMessage, turnNote } = require('../../electron/main/domains/team/team-turn-context.cjs');
const { parseBoardScene } = require('../../electron/main/domains/team/board-scene.cjs');
const { teamBoardGenerateImage, teamBoardImageModels, requestBoardImage } =
  require('../../electron/main/domains/team/board-image-generation.cjs');

after(() => {
  closeStudioDatabase();
  rmSync(profile, { recursive: true, force: true });
});

const sketch = {
  version: 2, kind: 'canvas', alt: '单位圆的横坐标是余弦。',
  elements: [
    { id: 'ratio', kind: 'formula', x: .1, y: .1, w: .8, h: .25, tex: '\\cos\\theta=\\frac{\\text{邻边}}{\\text{斜边}}' },
    { id: 'values', kind: 'table', x: .1, y: .5, w: .8, h: .4, columns: ['θ', '0°', '60°'], rows: [['cos θ', '1', '1/2']] },
  ],
};
const alternate = {
  version: 2, kind: 'canvas', alt: '另一个视角',
  elements: [{ id: 'focus', kind: 'ellipse', cx: .5, cy: .5, rx: .2, ry: .35, label: '单位圆' }],
};
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const response = scene => ({ content: [{ type: 'text', text: JSON.stringify(scene) }] });

function fixture(content = '余弦是单位圆上的横坐标。', question = 'cos 是什么？') {
  const db = getStudioDatabase();
  db.upsertProvider({ id: 'test', name: 'test', baseUrl: 'https://text.invalid/v1', enabled: true });
  for (const modelId of ['mini', 'small']) {
    db.upsertModel({ providerId: 'test', modelId, api: 'openai-completions', name: modelId, enabled: true, source: 'custom' });
  }
  saveTeamSettings({ boardModelRef: 'test/mini' });
  const { id } = createThread(profile, { title: '绘图测试', isolation: 'workspace' });
  const user = appendThreadEvent(id, { kind: 'user_message', content: question, resolved: true });
  const answer = appendThreadEvent(id, {
    kind: 'agent_turn', content, resolved: true,
    payload: { userEventId: user.id, streaming: false, thinking: 'HIDDEN', toolCalls: [{ command: 'TOOL_ARGS' }] },
  });
  return { id, user, answer, input: { answerEventId: answer.id } };
}

test('retired diagrams cannot be returned by a drawing model or restored from a cached reply', async t => {
  const { boardModelRef } = getTeamSettings();
  t.after(() => saveTeamSettings({ boardModelRef }));
  for (const archetype of ['illustration', 'flow', 'architecture', 'comparison']) {
    assert.equal(parseBoardScene({ version: 1, archetype, alt: '历史图解' }), null);
  }
  const { id, answer, input } = fixture();
  const asset = teamBoardAttachImage(id, { ...input, dataUrl: pixel, alt: '原图' });
  const old = {
    version: 1, archetype: 'illustration', alt: '历史图解',
    visuals: [{ id: 'circle', kind: 'unitCircle', angleDeg: 60, projection: 'x' }],
    facts: [{ id: 'note', kind: 'insight', text: '旧图元' }],
  };
  const stored = { revisionId: randomUUID(), scene: old,
    answerHash: createHash('sha256').update(JSON.stringify([id, answer.id, answer.content])).digest('hex') };
  updateThreadEvent(answer.id, { payload: { boardDrawing: stored } });
  const projected = readBoardDrawings(listThreadEvents(id)).find(e => e.id === answer.id);
  assert.equal(projected.content, answer.content);
  assert.deepEqual(projected.payload.boardDrawing, { scene: null, revisionId: '', assets: [asset] });
  assert.deepEqual(getThreadEvent(answer.id).payload.boardDrawing, stored);
  const draw = createBoardDrawer({ complete: async (_, context) => {
    assert.equal(JSON.parse(context.messages[0].content).previous, undefined);
    return response(sketch);
  } });
  assert.deepEqual((await draw(id, { ...input, redraw: true })).scene, sketch);
  assert.deepEqual(readBoardDrawing(getThreadEvent(answer.id)).assets, [asset]);
  const obsolete = createBoardDrawer({ complete: async () => response(old) });
  const result = await obsolete(id, { ...input, mode: 'sketch' });
  assert.equal(result.reason, 'invalid_scene');
  assert.deepEqual(result.scene, sketch);
});

test('drawing JSON refuses scripts, malformed math, oversized data, duplicate IDs and invalid references', () => {
  for (const change of [
    scene => { scene.elements[0].w = Infinity; },
    scene => { scene.elements[1].kind = 'plot'; },
    scene => { scene.elements[0].tex = '\\href{javascript:run}{click}'; },
    scene => { scene.elements[0].tex = '\\def\\a{a}'; },
    scene => { scene.elements[1].rows[0].pop(); },
    scene => { scene.elements[1].id = 'ratio'; },
    scene => { scene.alt = '<svg onload="run()"></svg>'; },
    scene => { scene.alt = 'https://example.invalid/'; },
    scene => { scene.alt = '/Users/me/personal.png'; },
    scene => { scene.children = [alternate]; },
    scene => { scene.archetype = 'blueprint'; },
  ]) {
    const copy = structuredClone(sketch);
    change(copy);
    assert.equal(parseBoardScene(copy), null, String(change));
  }
  assert.equal(parseBoardScene(' '.repeat(25000) + JSON.stringify(alternate)), null);
  assert.equal(parseBoardScene('['.repeat(10000) + ']'.repeat(10000)), null);
});

test('explicit board model setting, local opt-out and eligible answers only', async () => {
  assert.equal(getTeamSettings().boardModelRef, '');
  const { id, input, answer } = fixture();
  const refs = [];
  const draw = createBoardDrawer({ complete: async ref => { refs.push(ref); return response(sketch); } });
  saveTeamSettings({ boardModelRef: 'local' });
  assert.equal((await draw(id, input)).reason, 'local');
  saveTeamSettings({ boardModelRef: 'title' });
  saveConversationTitleSettings({ modelRef: 'test/small' });
  saveTeamSettings({ maxConcurrentTasks: 2 });
  assert.equal(getTeamSettings().boardModelRef, 'title');
  assert.equal((await draw('other', input)).reason, 'skipped');
  for (const state of ['stopped', 'interrupted', 'streaming', 'error']) {
    updateThreadEvent(answer.id, { payload: { [state]: true } });
    assert.equal((await draw(id, input)).reason, 'skipped');
    updateThreadEvent(answer.id, { payload: { [state]: false } });
  }
  assert.deepEqual(refs, []);
  assert.deepEqual((await draw(id, input)).scene, sketch);
  assert.deepEqual(refs, ['test/small']);
});

test('single-flight, isolated drawing contains visible text only and persists a validated event projection', async () => {
  const { id, input, answer } = fixture(
    '横坐标。<think>INTERNAL</think> sk-hiddenCredential19812\n~~~pi-result\nBAD_CONTROL\n~~~\n' +
    'data:image/png;base64,DONT_FORWARD\n路径 /tmp/STORAGE/p.txt',
  );
  appendThreadEvent(id, { kind: 'user_message', content: 'OTHER_QUESTION' });
  let callCount = 0;
  let sent;
  const draw = createBoardDrawer({ complete: async (ref, context, options) => {
    callCount++;
    sent = { ref, context, options };
    return response(sketch);
  } });
  const [result, concurrent] = await Promise.all([draw(id, input), draw(id, input)]);
  assert.equal(callCount, 1);
  assert.deepEqual(result, concurrent);
  assert.deepEqual(result.scene, sketch);
  assert.equal(sent.ref, 'test/mini');
  assert.equal(sent.options.idleTimeoutMs, IDLE_TIMEOUT_MS);
  assert.equal(sent.options.timeoutMs, undefined);
  assert.equal(sent.options.cacheRetention, 'none');
  assert.equal(sent.options.disableContinuation, true);
  assert.equal(sent.context.tools, undefined);
  assert.match(sent.context.messages[0].content, /横坐标/);
  assert.doesNotMatch(JSON.stringify(sent.context), /INTERNAL|HIDDEN|hiddenCredential|BAD_CONTROL|TOOL_ARGS|DONT_FORWARD|STORAGE|OTHER_QUESTION/);
  assert.deepEqual(await draw(id, input), result);
  assert.equal(callCount, 1);
  const events = readBoardDrawings(listThreadEvents(id));
  assert.deepEqual(events[1].payload.boardDrawing, result);
  assert.equal(events[1].content, answer.content);
  assert.equal(events.length, 3);
  const cached = getThreadEvent(answer.id).payload.boardDrawing;
  cached.scene.elements[1].fn = 'fetch(x)';
  updateThreadEvent(answer.id, { payload: { boardDrawing: cached } });
  assert.equal(readBoardDrawing(getThreadEvent(answer.id)).scene, null);
  assert.equal(readBoardDrawings(listThreadEvents(id))[1].payload.boardDrawing.scene, null);
});

test('redraw is latest-wins, preserves the last valid scene and aborts even an unresponsive provider', async () => {
  const { id, input, answer } = fixture();
  const redraw = { ...input, redraw: true };
  let firstSignal;
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  let count = 0;
  const draw = createBoardDrawer({ complete: async (ref, context, options) => {
    if (++count === 1) {
      firstSignal = options.signal;
      started.resolve();
      return pending.promise;
    }
    return count === 2 ? response(sketch) : response({ version: 2, kind: 'unknown' });
  } });
  const first = draw(id, input);
  await started.promise;
  const latest = await draw(id, redraw);
  assert.equal((await first).reason, 'superseded');
  assert.equal(firstSignal.aborted, true);
  pending.resolve(response(alternate));
  assert.deepEqual(latest.scene, sketch);
  const failed = await draw(id, redraw);
  assert.equal(failed.reason, 'invalid_scene');
  assert.equal(failed.revisionId, latest.revisionId);
  assert.deepEqual(failed.scene, sketch);
  let signal;
  const timeout = createBoardDrawer({ timeoutMs: 20, complete: async (ref, context, options) => {
    signal = options.signal;
    return new Promise(() => {});
  } });
  assert.equal((await timeout(id, redraw)).reason, 'timeout');
  assert.equal(signal.aborted, true);
  assert.deepEqual(readBoardDrawing(getThreadEvent(answer.id)).scene, sketch);
});

test('only scoped board assets resolve, only descriptors go to the drawing model, and deletion cascades', async () => {
  const a = fixture();
  const b = fixture();
  const { assetId } = teamBoardAttachImage(a.id, { ...a.input, dataUrl: pixel, alt: '截图' });
  const input = { ...a.input, assetId };
  assert.equal(teamBoardImage(a.id, input), pixel);
  assert.equal(teamBoardImage(b.id, input), null);
  assert.equal(teamBoardImage(b.id, { ...b.input, assetId }), null);
  assert.equal(teamBoardRemoveImage(b.id, input), false);
  for (const dataUrl of ['file:///tmp/s.png', 'data:image/svg+xml;base64,ZmFrZQ==', 'data:image/png;base64,YWJj']) {
    assert.throws(() => teamBoardAttachImage(a.id, { ...a.input, dataUrl }));
  }
  const image = { ...sketch, elements: [
    { id: 'screen', kind: 'image', assetId, alt: '截图', x: 0, y: 0, w: .1, h: .1 }, ...sketch.elements,
  ] };
  assert.equal(parseBoardScene(image), null);
  let sent;
  const draw = createBoardDrawer({ complete: async (_, context) => {
    sent = context.messages[0].content;
    return response(image);
  } });
  assert.deepEqual((await draw(a.id, a.input)).scene, image);
  assert.match(sent, new RegExp(assetId));
  assert.doesNotMatch(sent, /data:image|base64|iVBORw0/);
  assert.equal((await draw(b.id, b.input)).reason, 'invalid_scene');
  assert.equal(teamBoardRemoveImage(a.id, input), true);
  assert.equal(teamBoardImage(a.id, input), null);
  const missing = readBoardDrawing(getThreadEvent(a.answer.id));
  assert.equal(missing.scene.elements[0].assetId, 'asset_missing');
  assert.deepEqual(missing.scene.elements.slice(1), sketch.elements);
  assert.deepEqual(missing.assets, []);
  teamBoardAttachImage(a.id, { ...a.input, dataUrl: pixel });
  deleteThreadRows(a.id);
  assert.equal(getStudioDatabase().db.prepare('SELECT count(*) as n FROM weave_team_board_images WHERE event_id = ?').get(a.answer.id).n, 0);
});

const pixelResponse = () => Response.json({ data: [{ b64_json: pixel.split(',')[1] }] });

test('image generation sends one bounded POST, ignores returned URLs and rejects untrusted endpoints', async () => {
  const calls = [];
  const params = {
    baseUrl: 'https://provider.invalid/api/v1///?session=discard#unused',
    apiKey: 'mock-key', prompt: '登录界面', model: 'artist',
  };
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return pixelResponse();
  };
  assert.equal(await requestBoardImage(params, fetcher), pixel);
  const { url, init } = calls[0];
  assert.equal(url, 'https://provider.invalid/api/v1/images/generations');
  assert.equal(init.headers.Authorization, 'Bearer mock-key');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.signal.aborted, false);
  assert.deepEqual(JSON.parse(init.body), { model: 'artist', prompt: '登录界面', n: 1, response_format: 'b64_json' });
  await requestBoardImage({ ...params, apiKey: '', model: 'gpt-image-test', baseUrl: url }, fetcher);
  assert.equal(calls[1].url, url);
  assert.equal(calls[1].init.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(calls[1].init.body), { model: 'gpt-image-test', prompt: '登录界面', n: 1 });
  for (const baseUrl of ['file:///images', 'https://user:pass@service.invalid/v1']) {
    await assert.rejects(requestBoardImage({ ...params, baseUrl }, fetcher), /地址无效/);
  }
  assert.equal(calls.length, 2);

  for (const item of [{ url: 'https://untrusted.invalid/a.jpg' }, { b64_json: 'https://untrusted.invalid/b.jpg' }]) {
    const fetched = [];
    await assert.rejects(requestBoardImage(params, async address => {
      fetched.push(address);
      return Response.json({ data: [item] });
    }), /未返回图片数据/);
    assert.deepEqual(fetched, [url]);
  }
  await assert.rejects(requestBoardImage(params, async () => new Response(null, { status: 401 })), /生成配图失败/);
});

test('generation is scoped to an enabled media model and reserves a slot before any paid request', async () => {
  const a = fixture();
  const b = fixture();
  const studio = getStudioDatabase();
  studio.upsertProvider({ id: 'media', name: '视觉', baseUrl: 'https://provider.invalid/v1/', enabled: true,
    mediaModels: { image: ['artist'], speech: [] } });
  assert.deepEqual(teamBoardImageModels().filter(m => m.value === 'media/artist'), [
    { value: 'media/artist', label: '视觉 · artist' },
  ]);
  const input = {
    ...a.input, modelRef: 'media/artist', prompt: '  登录界面  ',
    baseUrl: 'https://override.invalid', apiKey: 'injected', n: 20,
  };
  const calls = [];
  const keys = [];
  const pending = Promise.withResolvers();
  const transport = {
    resolveKey: async id => { keys.push(id); return 'mock-key'; },
    fetcher: async (url, init) => { calls.push({ url, init }); return pending.promise; },
  };
  await assert.rejects(teamBoardGenerateImage(b.id, input, transport), /已完成的回答/);
  await assert.rejects(teamBoardGenerateImage(a.id, { ...input, modelRef: 'media/unlisted' }, transport), /已启用/);
  await assert.rejects(teamBoardGenerateImage(a.id, { ...input, prompt: ' ' }, transport), /配图描述/);
  updateThreadEvent(a.answer.id, { payload: { interrupted: true } });
  await assert.rejects(teamBoardGenerateImage(a.id, input, transport), /已完成的回答/);
  updateThreadEvent(a.answer.id, { payload: { interrupted: false } });
  studio.upsertProvider({ id: 'media', enabled: false });
  await assert.rejects(teamBoardGenerateImage(a.id, input, transport), /已启用/);
  studio.upsertProvider({ id: 'media', enabled: true });
  for (let i = 0; i < 5; i++) teamBoardAttachImage(a.id, { ...a.input, dataUrl: pixel });
  assert.deepEqual(keys, []);
  const request = teamBoardGenerateImage(a.id, input, transport);
  await assert.rejects(teamBoardGenerateImage(a.id, input, transport), /正在生成/);
  assert.throws(() => teamBoardAttachImage(a.id, { ...a.input, dataUrl: pixel }), /最多/);
  pending.resolve(pixelResponse());
  const saved = await request;
  assert.equal(saved.alt, '登录界面');
  assert.equal(teamBoardImage(a.id, { ...a.input, assetId: saved.assetId }), pixel);
  await assert.rejects(teamBoardGenerateImage(a.id, input, transport), /最多/);
  assert.deepEqual(keys, ['media']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://provider.invalid/v1/images/generations');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer mock-key');
  assert.deepEqual(JSON.parse(calls[0].init.body), { prompt: '登录界面', model: 'artist', n: 1, response_format: 'b64_json' });
  const failed = { ...transport, fetcher: async () => { throw new Error('private provider error'); } };
  await assert.rejects(teamBoardGenerateImage(b.id, { ...input, ...b.input }, failed), error => {
    assert.doesNotMatch(error.message, /private provider error/);
    return /生成配图失败/.test(error.message);
  });
  assert.ok((await teamBoardGenerateImage(b.id, { ...input, ...b.input }, { ...transport, fetcher: pixelResponse })).assetId);
});

test('boardAutoDraw defaults to automatic, adaptive maxTokens + stream-activity keepalive work, and transient failures retry', async () => {
  const { id, input, answer } = fixture();
  assert.equal(getTeamSettings().boardAutoDraw, true);
  saveTeamSettings({ boardAutoDraw: true, boardDefaultMode: 'interactive' });
  assert.equal(getTeamSettings().boardAutoDraw, true);
  assert.equal(getTeamSettings().boardDefaultMode, 'interactive');
  saveTeamSettings({ boardAutoDraw: false, boardDefaultMode: 'auto' });
  assert.equal(getTeamSettings().boardAutoDraw, false);

  let attempts = 0;
  let sawPending = false;
  const draw = createBoardDrawer({
    complete: async () => {
      if (progressOf(answer.id)) sawPending = true;
      attempts++;
      if (attempts === 1) return { content: [{ type: 'text', text: 'not-valid-json' }] };
      return response(sketch);
    },
  });
  const first = await draw(id, input);
  assert.equal(first.reason, 'invalid_scene');
  assert.equal(sawPending, true);
  // Second non-redraw call must retry instead of freezing on transient invalid_scene.
  const second = await draw(id, input);
  assert.deepEqual(second.scene, sketch);
  assert.equal(attempts, 2);

  // Stream-activity keepalive: active chunks past the idle timeout must NOT be killed.
  const progressEvents = [];
  let sawThinkingProgress = false;
  const keepaliveDraw = createBoardDrawer({
    timeoutMs: 45,
    complete: async (_ref, _context, options) => {
      for (let step = 1; step <= 4; step++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        options.onActivity?.({
          phase: step <= 2 ? 'thinking' : 'drafting',
          thinkingChars: step <= 2 ? step * 100 : 200,
          textChars: step <= 2 ? 0 : (step - 2) * 80,
        });
        if (step === 2) {
          const live = progressOf(answer.id);
          if (live?.phase === 'thinking' && live.thinkingChars === 200) {
            sawThinkingProgress = true;
          }
        }
      }
      return response({ version: 1, kind: 'widget', alt: '光路', html: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>' });
    },
  });
  const third = await keepaliveDraw(id, { ...input, mode: 'interactive' }, {
    onProgress: ev => progressEvents.push(ev),
  });
  assert.equal(third.scene.kind, 'widget');
  assert.equal(sawThinkingProgress, true);
  assert.ok(progressEvents.length >= 1);

  // Adaptive maxTokens scales generously for large reasoning models and respects small caps.
  assert.equal(resolveDrawingMaxTokens({ reasoning: true, maxTokens: 384000 }, 'auto'), 65536);
  assert.equal(resolveDrawingMaxTokens({ reasoning: true, maxTokens: 8192 }, 'auto'), 8192);
  assert.equal(resolveDrawingMaxTokens({ reasoning: false, maxTokens: 128000 }, 'interactive'), 16384);
  assert.equal(resolveDrawingMaxTokens({ reasoning: false, maxTokens: 128000 }, 'sketch'), 12288);
  assert.equal(resolveDrawingMaxTokens({ reasoning: false, maxTokens: 4096 }, 'auto'), 4096);
  // Reasoning models are no longer artificially throttled to 'low'.
  assert.equal(drawingReasoningOption({ reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: 'low', high: 'high', max: 'max' } }), undefined);
  assert.equal(drawingReasoningOption({ reasoning: false }), undefined);
});

test('fresh provider output normalizes harmless LLM quirks while keeping strict security checks', () => {
  // 1. Quirky diagram with extra fields, tone/shape/direction aliases, empty detail, over-long takeaway, self-link.
  const quirkyDiagram = parseBoardScene({
    version: 2,
    kind: 'diagram',
    title: '我能帮你做的事',
    direction: 'TD',
    focus: 'nonexistent',
    takeaway: '这是一句故意写得非常非常长超过七十八个字符上限的总结结论用于验证自动截断而不会导致整张图解直接失败的保护逻辑测试文本内容哦',
    groups: [{ id: 'g1', label: '核心能力', tone: 'blue', extra: true }],
    nodes: [
      { id: '1', label: '写代码', detail: '', tone: 'green', shape: 'rectangle', group: 'g1', extraField: 123 },
      { id: '2', label: '查问题', detail: '读调用链与日志', tone: 'purple', shape: 'card', group: 'missing_group' },
    ],
    links: [
      { from: '1', to: '2', label: '定位后修复', tone: 'gray' },
      { from: '1', to: '1', label: '自环应被丢弃' },
    ],
  }, { tolerateMinorOvershoot: true });
  assert.equal(quirkyDiagram?.kind, 'canvas');
  assert.ok(quirkyDiagram.elements.some(e => e.kind === 'box' && e.label === '写代码'));
  assert.ok(quirkyDiagram.elements.some(e => e.kind === 'arrow' && e.label === '定位后修复'));

  // 2. Quirky freeform canvas with missing version, numeric/duplicate IDs, unknown keys, tone aliases.
  const quirkyCanvas = parseBoardScene({
    kind: 'canvas',
    elements: [
      { kind: 'box', id: '1', x: 0.1, y: 0.2, w: 0.3, h: 0.2, label: '输入', tone: 'blue', fontSize: 14 },
      { kind: 'box', id: '1', x: 0.6, y: 0.2, w: 0.3, h: 0.2, label: '输出', tone: 'green' },
      { kind: 'callout', id: 'c1', x: 0.1, y: 0.6, w: 0.8, h: 0.2, text: '关键要点' },
    ],
  }, { tolerateMinorOvershoot: true });
  assert.equal(quirkyCanvas?.kind, 'canvas');
  assert.equal(quirkyCanvas.version, 2);
  assert.equal(new Set(quirkyCanvas.elements.map(e => e.id)).size, 3);

  // 3. SVG widget using hex-looking marker/gradient IDs in url(#...) and omitted version.
  const svgWidget = parseBoardScene({
    kind: 'widget',
    alt: '带箭头的流程',
    html: '<svg viewBox="0 0 200 100"><defs><marker id="f01" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6"><path d="M0 0 L10 5 L0 10 z" fill="currentColor"/></marker></defs><line x1="10" y1="50" x2="180" y2="50" stroke="var(--accent)" marker-end="url(#f01)"/></svg>',
  }, { tolerateMinorOvershoot: true });
  assert.equal(svgWidget?.kind, 'widget');
  assert.equal(svgWidget.version, 1);

  // 4. Security boundaries remain strictly enforced even with tolerateMinorOvershoot.
  assert.equal(parseBoardScene({
    kind: 'canvas',
    alt: 'https://evil.invalid/',
    elements: [{ kind: 'box', id: 'a', x: 0.1, y: 0.1, w: 0.3, h: 0.2, shape: 'rounded', label: 'ok' }],
  }, { tolerateMinorOvershoot: true }), null);
});

test('board cards attach/remove project files safely and composer referencedFiles inject into turnNote', () => {
  const { id, answer } = fixture('架构分析完成', '分析架构');
  const attached = teamBoardAttachFiles(id, {
    answerEventId: answer.id,
    files: [
      { kind: 'workspace', path: 'web/src/App.tsx', name: 'App.tsx' },
      { kind: 'workspace', path: '../escape.txt', name: 'escape.txt' },
      { kind: 'attachment', path: '/tmp/notes.md', name: 'notes.md', marker: '[attachment path="/tmp/notes.md"]' },
    ],
  });
  assert.deepEqual(attached.map(f => f.path), ['web/src/App.tsx', '/tmp/notes.md']);
  assert.equal(teamBoardRemoveFile(id, { answerEventId: answer.id, path: 'web/src/App.tsx' }), true);
  assert.deepEqual(getThreadEvent(answer.id).payload.attachedFiles.map(f => f.path), ['/tmp/notes.md']);

  const thread = { id, engineId: 'pi-studio', kind: 'standalone', displayState: 'ready' };
  const { event: userEv } = prepareThreadMessage(thread, {
    content: '帮我看一下这两个文件',
    requestId: 'req_files_1',
    referencedFiles: [
      { kind: 'workspace', path: 'electron/main/index.cjs', name: 'index.cjs' },
      { kind: 'workspace', path: '../../etc/passwd', name: 'passwd' },
    ],
  });
  assert.deepEqual(userEv.payload.referencedFiles, [
    { kind: 'workspace', path: 'electron/main/index.cjs', name: 'index.cjs' },
  ]);
  const turn = executionTurn(thread, { userEventId: userEv.id });
  const note = turnNote(thread, turn, userEv.content);
  assert.match(note, /\[用户引用的文件/);
  assert.match(note, /electron\/main\/index\.cjs/);
  assert.doesNotMatch(note, /passwd/);
});

test('switching back to an already-generated board mode restores from scenesByMode with zero LLM calls', async () => {
  const { id, input } = fixture('tan 是正切，AI 中更常用 tanh。', 'tan 是什么');
  const widget = { version: 1, kind: 'widget', alt: '互动演示', html: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>' };
  let calls = 0;
  const draw = createBoardDrawer({
    complete: async (_ref, _ctx, options) => {
      calls++;
      return response(options.mode === 'interactive' ? widget : sketch);
    },
  });
  const first = await draw(id, { ...input, mode: 'sketch', redraw: false });
  assert.equal(first.scene.kind, 'canvas');
  assert.deepEqual(first.availableModes, ['sketch']);
  assert.equal(calls, 1);

  const second = await draw(id, { ...input, mode: 'interactive', redraw: false });
  assert.equal(second.scene.kind, 'widget');
  assert.deepEqual(second.availableModes, ['sketch', 'interactive']);
  assert.equal(calls, 2);

  // Switching back to sketch MUST hit cache with ZERO extra model calls!
  const backToSketch = await draw(id, { ...input, mode: 'sketch', redraw: false });
  assert.equal(backToSketch.scene.kind, 'canvas');
  assert.equal(backToSketch.revisionId, first.revisionId);
  assert.deepEqual(backToSketch.availableModes, ['sketch', 'interactive']);
  assert.equal(calls, 2);

  // Switching back to interactive also hits cache with ZERO extra calls!
  const backToWidget = await draw(id, { ...input, mode: 'interactive', redraw: false });
  assert.equal(backToWidget.scene.kind, 'widget');
  assert.equal(backToWidget.revisionId, second.revisionId);
  assert.equal(calls, 2);

  // Explicit redraw: true regenerates the current mode while keeping the other mode cached!
  const redrawn = await draw(id, { ...input, mode: 'interactive', redraw: true });
  assert.equal(redrawn.scene.kind, 'widget');
  assert.notEqual(redrawn.revisionId, second.revisionId);
  assert.deepEqual(redrawn.availableModes, ['sketch', 'interactive']);
  assert.equal(calls, 3);
});

test('extractWorkspaceMentions parses @file references safely and attachEventImages stores user-turn images', () => {
  const { extractWorkspaceMentions } = require('../../electron/main/domains/team/team-turn-context.cjs');
  const { attachEventImages, readEventImages, teamBoardImage } = require('../../electron/main/domains/team/board-images.cjs');

  const mentions = extractWorkspaceMentions(
    '请看 @web/src/App.tsx、@docs/ 和 @"src/my file.ts"，忽略 @../secret 和 email@test.com',
    [{ kind: 'workspace', path: 'package.json', name: 'package.json' }],
  );
  assert.deepEqual(mentions, ['package.json', 'web/src/App.tsx', 'docs', 'src/my file.ts']);

  const { id } = fixture('回答正文', '带图提问');
  const userEv = appendThreadEvent(id, { kind: 'user_message', content: '看这张图', payload: {}, resolved: true });
  const saved = attachEventImages(userEv.id, [{ dataUrl: pixel, alt: '架构草图' }]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].alt, '架构草图');
  assert.equal(saved[0].ownerEventId, userEv.id);
  const loaded = readEventImages(userEv.id);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].type, 'image');
  assert.equal(loaded[0].mimeType, 'image/png');
  assert.equal(teamBoardImage(id, { answerEventId: userEv.id, assetId: saved[0].assetId }), pixel);
});

test('board drawing supports live cancellation and persists sanitized drawing trace', async () => {
  const { id, input } = fixture('tan 是正切，AI 中更常用 tanh。', 'tan 是什么');
  let aborted = false;
  const pendingDraw = createBoardDrawer({
    complete: async (_ref, _ctx, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted'));
      }, { once: true });
    }),
  });
  const inflight = pendingDraw(id, { ...input, mode: 'sketch', redraw: true });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(pendingDraw.cancel(input.answerEventId), true);
  const cancelledRes = await inflight;
  assert.equal(aborted, true);
  assert.equal(cancelledRes.reason, 'superseded');

  // Completing with thinking blocks persists a readable trace on the projected drawing.
  const withTrace = createBoardDrawer({
    complete: async () => ({
      content: [
        { type: 'thinking', thinking: '先拆解 tan 的三个核心语义，再布置三栏结构。' },
        { type: 'text', text: JSON.stringify(sketch) },
      ],
    }),
  });
  const drawn = await withTrace(id, { ...input, mode: 'sketch', redraw: true });
  assert.equal(drawn.scene.kind, 'canvas');
  assert.equal(drawn.trace?.mode, 'sketch');
  assert.equal(drawn.trace?.status, 'done');
  assert.match(drawn.trace?.thinking || '', /拆解 tan/);
});
