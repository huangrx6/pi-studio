'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { saveConversationTitleSettings } = require('../../electron/main/core/app-settings.cjs');
const { saveTeamSettings, getTeamSettings } = require('../../electron/main/domains/team/team-store.cjs');
const { appendThreadEvent, createThread, getThreadEvent, updateThreadEvent } =
  require('../../electron/main/domains/team/team-thread-store.cjs');
const { createBoardDrawer } = require('./helpers/board-legacy/board-drawing.cjs');
const { readBoardDrawing, readBoardDrawings, resolveBoardModel } =
  require('../../electron/main/domains/team/board-drawing.cjs');
const { teamBoardGenerateImage } = require('../../electron/main/domains/team/board-image-generation.cjs');

const sketch = {
  version: 2, kind: 'canvas', alt: '人物图谱',
  elements: [{ kind: 'ellipse', id: 'center', cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.2, label: '孙悟空' }],
};
const withSlot = {
  ...sketch,
  imageSlot: {
    prompt: '16:9 构图，水墨风格，人物居中，两侧留白', caption: '齐天大圣', aspectRatio: '16:9',
    annotations: ['眼睛', '金箍', '服饰'].map((label, i) => ({
      kind: 'arrow', id: 'a' + i, label, from: [0.05, 0.2 + i * 0.2], to: [0.5, 0.4 + i * 0.2],
    })),
  },
};
const widget = {
  kind: 'widget', version: 1, alt: '计数器',
  html: '<button id="add">增加</button><output id="count">0</output>' +
    '<script>let n=0;document.getElementById("add").addEventListener("click",()=>document.getElementById("count").textContent=++n)</script>',
};
const sample = () => Response.json({ data: [{
  b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
}] });
const response = scene => ({ content: [{ type: 'text', text: JSON.stringify(scene) }] });
const nextTick = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'board-routing-'));
  process.env.PI_STUDIO_USER_DATA = dir;
  process.env.PI_STUDIO_DB = path.join(dir, 'db.sqlite');
  const db = getStudioDatabase();
  t.after(() => { closeStudioDatabase(); rmSync(dir, { recursive: true, force: true }); });
  const { id } = createThread(dir, { title: '人物', isolation: 'workspace' });
  const user = appendThreadEvent(id, { kind: 'user_message', content: '描绘一下孙悟空', resolved: true });
  const answer = appendThreadEvent(id, {
    kind: 'agent_turn', content: '孙悟空是齐天大圣。', resolved: true,
    payload: { userEventId: user.id, engineId: 'pi-studio', model: 'test/current' },
  });
  const event = () => getThreadEvent(answer.id);
  const drawing = () => readBoardDrawing(event());
  db.upsertProvider({ id: 'test', name: 'test', baseUrl: 'https://text.invalid/v1', enabled: true });
  const model = (modelId, enabled = true) => db.upsertModel({
    modelId, name: modelId, api: 'openai-completions', providerId: 'test', enabled, source: 'custom',
  });
  const media = (id = 'media') => db.upsertProvider({
    id, name: id, baseUrl: 'https://' + id + '.invalid/v1', enabled: true,
    mediaModels: { image: ['artist'], speech: [] },
  });
  return { id, event, input: { answerEventId: answer.id }, db, model, media, drawing };
}

test('long model IDs remain selected and malformed preferences cannot silently switch image providers', t => {
  fixture(t);
  const ref = 'custom/vendor/' + 'long'.repeat(60);
  saveTeamSettings({ boardModelRef: ref, boardImageModelRef: ref, boardAutoImage: true });
  assert.equal(getTeamSettings().boardModelRef, ref);
  assert.equal(getTeamSettings().boardImageModelRef, ref);
  assert.throws(() => saveTeamSettings({ boardImageModelRef: 'invalid model' }), /无效/);
  assert.equal(getTeamSettings().boardImageModelRef, ref);
});

test('automatic board model selection prefers the native turn, isolates external engines and skips disabled choices', async t => {
  const { id, event, input, db, model, drawing } = fixture(t);
  assert.equal(getTeamSettings().boardModelRef, '');
  assert.equal(getTeamSettings().boardAutoImage, false);
  assert.equal(getTeamSettings().boardImageModelRef, '');
  let calls = 0;
  const draw = createBoardDrawer({ complete: async () => { calls++; return response(sketch); } });
  assert.equal((await draw(id, input)).reason, 'local');
  assert.equal(drawing().reason, 'local');
  assert.equal(calls, 0);
  for (const name of ['current', 'title', 'default', 'explicit', 'flash']) model(name);
  saveConversationTitleSettings({ modelRef: 'test/title' });
  db.setSetting('studio.models.defaultModelRef', 'test/default');
  assert.equal(resolveBoardModel(event()), 'test/current');
  saveTeamSettings({ boardModelRef: 'test/explicit' });
  assert.equal(resolveBoardModel(event()), 'test/explicit');
  model('explicit', false);
  assert.equal(resolveBoardModel(event()), 'test/current');
  saveTeamSettings({ boardModelRef: 'title' });
  assert.equal(resolveBoardModel(event()), 'test/title');
  saveTeamSettings({ boardModelRef: '' });
  assert.equal(resolveBoardModel(event(), { getModel: (_, name) => name === 'title' ? {} : null }), 'test/title');
  updateThreadEvent(input.answerEventId, { payload: { engineId: 'codex' } });
  assert.equal(resolveBoardModel(event()), 'test/title');
  model('title', false);
  assert.equal(resolveBoardModel(event()), 'test/default');
  model('default', false);
  assert.equal(resolveBoardModel(event()), 'test/' + db.listEnabledModels()[0].modelId);
  assert.equal(resolveBoardModel(event()), 'test/current');
  assert.equal(db.getSetting('studio.models.defaultModelRef'), 'test/default');
  model('flash', false);
  assert.equal(resolveBoardModel(event()), 'test/current');
  db.setProviderEnabled('test', false);
  assert.equal(resolveBoardModel(event()), '');
  assert.equal((await draw(id, input)).reason, 'local');
  assert.equal(calls, 0);
  db.setProviderEnabled('test', true);
  saveTeamSettings({ boardModelRef: 'local' });
  assert.equal((await draw(id, input)).reason, 'local');
  assert.equal(calls, 0);
});

test('mode-specific renders cache only raw widget content and retain the previous sketch across rejected redraws', async t => {
  const { id, input, model, event, drawing } = fixture(t);
  model('current');
  const calls = [];
  const draw = createBoardDrawer({ complete: async (ref, context, options) => {
    const payload = JSON.parse(context.messages[0].content);
    calls.push({ ref, payload, options });
    if (payload.mode === 'interactive') return response(widget);
    return { content: [{ type: 'text', text: '\x60\x60\x60json\n' + JSON.stringify(sketch) + '\n\x60\x60\x60' }] };
  } });
  const first = await draw(id, input);
  assert.deepEqual(first.scene, sketch);
  const interactive = await draw(id, { ...input, mode: 'interactive' });
  assert.deepEqual(interactive.fallbackScene, sketch);
  assert.match(interactive.scene.html, /Content-Security-Policy/);
  assert.equal(event().payload.boardDrawing.scene.html, widget.html);
  assert.deepEqual(readBoardDrawings([event()])[0].payload.boardDrawing, drawing());
  assert.deepEqual(drawing(), interactive);
  assert.equal(calls[1].options.maxTokens, 16384);
  assert.equal(calls[1].payload.previous.kind, 'canvas');
  const wrong = await draw(id, { ...input, mode: 'image' });
  assert.equal(wrong.reason, 'invalid_scene');
  assert.equal(wrong.revisionId, interactive.revisionId);
  assert.deepEqual(wrong.scene, interactive.scene);
  assert.deepEqual(wrong.fallbackScene, sketch);
  await assert.rejects(draw(id, { ...input, mode: 'execution' }), /未知/);
  assert.equal(calls.length, 3);
});

test('a complete object at the token limit is usable, but a truncated widget keeps the old sketch and guides only the next retry', async t => {
  const { id, input, model, drawing, event } = fixture(t);
  model('current');
  const requests = [];
  const draw = createBoardDrawer({ complete: async (_, context) => {
    requests.push(context.systemPrompt);
    if (requests.length === 1) return { ...response(sketch), stopReason: 'length' };
    if (requests.length === 2) return { stopReason: 'length', content: [{ type: 'text', text: '{"kind":"widget","html":"private fragment' }] };
    return response(widget);
  } });
  const first = await draw(id, input);
  assert.deepEqual(first.scene, sketch);
  const request = { ...input, mode: 'interactive' };
  const failed = await draw(id, request);
  assert.equal(requests.length, 2);
  assert.equal(failed.issue, 'incomplete');
  assert.equal(failed.retryMode, 'interactive');
  assert.equal(failed.revisionId, first.revisionId);
  assert.deepEqual(failed.scene, first.scene);
  assert.deepEqual(drawing(), failed);
  assert.doesNotMatch(JSON.stringify(event().payload.boardDrawing), /private fragment/);
  const retry = await draw(id, request);
  assert.equal(requests.length, 3);
  assert.match(requests[2], /上次输出不完整/);
  assert.doesNotMatch(requests[2], /private fragment/);
  assert.equal(retry.scene.kind, 'widget');
  assert.equal(retry.retryMode, undefined);
  assert.equal(retry.issue, undefined);
  assert.equal(event().payload.boardDrawing.retry, undefined);
});

test('automatic rejection never silently re-requests a model or replays model text as instructions', async t => {
  const { id, input, model, event } = fixture(t);
  model('current');
  const requests = [];
  const draw = createBoardDrawer({ complete: async (_, context) => {
    requests.push(context);
    return response(requests.length === 1 ? {
      kind: 'diagram', nodes: [{ id: 0, label: '起点' }], links: [{ from: 0, to: 'private missing node' }],
    } : sketch);
  } });
  const failed = await draw(id, input, { automatic: true });
  assert.equal(failed.issue, 'references');
  assert.equal(failed.retryMode, 'auto');
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(event().payload.boardDrawing), /private missing node/);
  const retry = await draw(id, { ...input, mode: 'auto' });
  assert.deepEqual(retry.scene, sketch);
  assert.match(requests[1].systemPrompt, /上次连线缺少对应节点/);
  assert.doesNotMatch(requests[1].systemPrompt, /<script>/);
  assert.doesNotMatch(JSON.stringify(requests[1]), /private missing node/);
  assert.equal(JSON.parse(requests[1].messages[0].content).allowSkip, false);
});

test('a new mode or a changed answer never inherits stale repair guidance', async t => {
  const { id, input, model, event } = fixture(t);
  model('current');
  const prompts = [];
  const draw = createBoardDrawer({ complete: async (_, context) => {
    prompts.push(context.systemPrompt);
    return { content: [{ type: 'text', text: 'incomplete' }] };
  } });
  await draw(id, input);
  await draw(id, { ...input, mode: 'sketch' });
  updateThreadEvent(event().id, { content: '不同的回答' });
  await draw(id, { ...input, mode: 'sketch' });
  for (const prompt of prompts) assert.doesNotMatch(prompt, /本次重试/);
});

test('image annotations share canvas normalization while only host-generated assets can bind the slot', async t => {
  const { id, input, model } = fixture(t);
  model('current');
  const diagram = {
    kind: 'diagram', title: '齐天大圣', nodes: [{ id: 0, label: '人物' }],
    imageSlot: { ...withSlot.imageSlot, extra: true, annotations: withSlot.imageSlot.annotations.map(a => ({
      ...a, tone: 'green', id: 'node_0', fontSize: 16,
    })) },
  };
  const draw = createBoardDrawer({ complete: async () => response(diagram) });
  const request = { ...input, mode: 'image' };
  const first = await draw(id, request);
  const items = first.scene.imageSlot.annotations;
  assert.equal(items.length, 3);
  assert.equal(new Set(items.map(item => item.id)).size, 3);
  assert.ok(items.every(item => item.tone === 'positive' && item.id !== 'node_0'));
  diagram.imageSlot.assetId = 'asset_12345678-1234-4321-bcde-123456789012';
  const rejected = await draw(id, request);
  assert.equal(rejected.issue, 'policy');
  assert.equal(rejected.revisionId, first.revisionId);
  assert.deepEqual(rejected.scene, first.scene);
});

test('sketch mode keeps a validated canvas without accepting an unsolicited illustration or calling the image service', async t => {
  const { id, input, model, media, drawing } = fixture(t);
  model('current');
  media();
  saveTeamSettings({ boardAutoImage: true, boardImageModelRef: 'media/artist' });
  let calls = 0;
  const draw = createBoardDrawer({ complete: async () => response(withSlot), generateImage: async () => { calls++; } });
  const result = await draw(id, { ...input, mode: 'sketch' });
  await nextTick();
  assert.deepEqual(result.scene, sketch);
  assert.deepEqual(drawing().scene, sketch);
  assert.equal(calls, 0);
});

test('a slot requires a bound revision and consent, supports prompt edits, failure retry and idempotent completion', async t => {
  const { id, input, model, media, drawing, db } = fixture(t);
  model('current');
  media();
  let autoCalls = 0;
  const draw = createBoardDrawer({
    complete: async () => response(withSlot),
    generateImage: async () => { autoCalls++; },
  });
  const ready = await draw(id, input, { automatic: true });
  await nextTick();
  assert.equal(autoCalls, 0);
  assert.deepEqual(ready.scene, withSlot);
  const params = { ...input, revisionId: ready.revisionId };
  const requests = [];
  const transport = {
    resolveKey: async () => '', notify() {},
    fetcher: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return requests.length === 1 ? new Response(null, { status: 503 }) : sample();
    },
  };
  await assert.rejects(teamBoardGenerateImage(id, { ...params, revisionId: 'old' }, transport), /位置已更新/);
  await assert.rejects(teamBoardGenerateImage(id, params, transport), /生成配图失败/);
  assert.equal(requests[0].prompt, withSlot.imageSlot.prompt);
  assert.equal(drawing().imageStatus, 'failed');
  assert.deepEqual(drawing().scene, withSlot);
  const asset = await teamBoardGenerateImage(id, { ...params, prompt: '修改后的构图' }, transport);
  assert.equal(requests[1].prompt, '修改后的构图');
  assert.equal(drawing().scene.imageSlot.assetId, asset.assetId);
  assert.equal(drawing().imageStatus, undefined);
  assert.deepEqual(await teamBoardGenerateImage(id, params, transport), asset);
  assert.equal(requests.length, 2);
  db.setProviderEnabled('media', false);
  assert.equal((await draw(id, input)).revisionId, ready.revisionId);
});

test('opt-in generation first publishes a sketch and never attaches an obsolete paid result to a replacement revision', async t => {
  const { id, input, model, media, drawing } = fixture(t);
  model('current');
  media();
  media('preferred');
  saveTeamSettings({ boardAutoImage: true, boardImageModelRef: 'preferred/artist' });
  const requests = [];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const statuses = [];
  let generation;
  const draw = createBoardDrawer({
    complete: async (_, context) => response(JSON.parse(context.messages[0].content).mode === 'sketch' ? sketch : withSlot),
    generateImage: (thread, params, opts) => {
      generation = teamBoardGenerateImage(thread, params, {
        ...opts, resolveKey: async () => '', notify: () => statuses.push(drawing().imageStatus),
        fetcher: async url => {
          requests.push(url);
          started.resolve();
          await release.promise;
          return sample();
        },
      });
      return generation;
    },
  });
  const first = await draw(id, input, { automatic: true });
  assert.equal(requests.length, 0);
  assert.equal(first.scene.imageSlot.assetId, undefined);
  await started.promise;
  assert.deepEqual(statuses, ['generating']);
  assert.deepEqual(requests, ['https://preferred.invalid/v1/images/generations']);
  const replace = await draw(id, { ...input, mode: 'sketch' });
  assert.deepEqual(replace.scene, sketch);
  release.resolve();
  await assert.rejects(generation, /生成配图失败/);
  assert.deepEqual(drawing(), replace);
  assert.equal(drawing().assets.length, 0);
  await draw(id, { ...input, redraw: true, mode: 'auto', automatic: true });
  await nextTick();
  assert.equal(requests.length, 1);
  const explicit = await draw(id, { ...input, redraw: true, mode: 'image' });
  await nextTick();
  const asset = await generation;
  assert.equal(drawing().revisionId, explicit.revisionId);
  assert.equal(drawing().scene.imageSlot.assetId, asset.assetId);
  assert.equal(requests.length, 2);
});

test('successful code changes can be drawn from the visible reply; open approvals and diff contents stay with the host', async t => {
  const { id, input, model } = fixture(t);
  model('current');
  updateThreadEvent(input.answerEventId, {
    content: '先更新配置，再刷新视图。',
    payload: { diffStats: { changedFiles: 2, totalAdded: 20, paths: ['privileged.diff'] }, diff: 'secret_diff_body' },
  });
  const requests = [];
  const draw = createBoardDrawer({ complete: async (_, context) => {
    requests.push(context.messages[0].content);
    return response(sketch);
  } });
  assert.deepEqual((await draw(id, input, { automatic: true })).scene, sketch);
  assert.deepEqual((await draw(id, { ...input, mode: 'sketch', redraw: true })).scene, sketch);
  for (const text of requests) {
    assert.match(text, /先更新配置/);
    assert.doesNotMatch(text, /changedFiles|totalAdded|privileged|secret_diff_body|diffStats/);
  }
  appendThreadEvent(id, { kind: 'plan_proposal', content: '待审批', resolved: false });
  assert.equal((await draw(id, { ...input, redraw: true })).reason, 'skipped');
  assert.equal(requests.length, 2);
});

test('use the entire exchange for automatic choice, cache a declined scene and honor explicit redraw', async t => {
  const { id, input, model, event, drawing } = fixture(t);
  model('current');
  updateThreadEvent(event().payload.userEventId, { content: '你好！' });
  updateThreadEvent(event().id, { content: '已完成本轮执行', payload: { hasAnswer: true } });
  const calls = [];
  const draw = createBoardDrawer({ complete: async (_, context) => {
    const data = JSON.parse(context.messages[0].content);
    calls.push(data);
    return response(data.allowSkip ? { kind: 'skip' } : sketch);
  } });
  for (let i = 0; i < 2; i++) assert.equal((await draw(id, input, {automatic:true})).reason, 'skipped');
  assert.equal(drawing().scene, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].question, '你好！');
  assert.equal(calls[0].answer, '已完成本轮执行');
  assert.deepEqual((await draw(id, {...input, redraw:true})).scene, sketch);
  assert.equal(calls.at(-1).allowSkip, false);
  updateThreadEvent(event().id, { payload: { respondsToUser: false } });
  assert.equal((await draw(id, {...input, redraw:true})).reason, 'skipped');
  assert.equal(calls.length, 2);
});

test('a single compact response is laid out locally and only its validated canvas is stored', async t => {
  const { id, input, model, drawing, event } = fixture(t);
  model('current');
  const requests = [];
  const diagram = {
    kind:'diagram', title:'传递', nodes:[{label:'起点',icon:'flag'},{label:'终点',icon:'target'}],
    links:[{from:'起点',to:'终点',label:'到达'}],
  };
  const draw = createBoardDrawer({complete: async (_,context) => {
    requests.push(context.systemPrompt);
    return response(diagram);
  }});
  const first = await draw(id,input,{automatic:true});
  assert.equal(first.scene.kind,'canvas');
  assert.equal(first.scene.elements.filter(el => el.kind === 'box').length,2);
  assert.deepEqual(event().payload.boardDrawing.scene,first.scene);
  assert.equal(drawing().scene.nodes, undefined);
  assert.deepEqual(await draw(id,input,{automatic:true}), first);
  assert.equal(requests.length,1);
  diagram.links[0].to='未知';
  const retry = await draw(id,{...input,redraw:true,mode:'sketch'});
  assert.equal(retry.reason,'invalid_scene');
  assert.equal(retry.revisionId,first.revisionId);
  assert.deepEqual(retry.scene,first.scene);
  assert.equal(requests.length,2);
  assert.doesNotMatch(requests[1], /<script>/);
});

test('drawing history is per answer, bounded, lazy and packages each interactive version', async t => {
  const { teamBoardHistory } = require('../../electron/main/domains/team/board-drawing.cjs');
  const { id, input, model, event, drawing } = fixture(t);
  model('current');
  let sample = widget;
  const draw = createBoardDrawer({complete: async () => response(sample)});
  await draw(id, {...input,mode:'interactive'});
  for (let i=0; i<8; i++) {
    sample = {...sketch,alt:'第'+i+'版'};
    await draw(id, {...input,mode:'sketch',redraw:true});
  }
  const current = drawing();
  assert.equal(current.scene.alt, '第7版');
  assert.equal(current.previousRenders,undefined);
  assert.equal(current.scenesByMode,undefined);
  const records = teamBoardHistory(id,input.answerEventId);
  assert.equal(records.length,7);
  assert.equal(new Set(records.map(r=>r.revisionId)).size,7);
  assert.ok(records.some(r=>r.scene.alt==='第6版' && r.output.includes('第6版')));
  const interactive = records.find(r=>r.scene.kind==='widget');
  assert.match(interactive.scene.html,/Content-Security-Policy/);
  assert.equal(interactive.output,undefined);
  assert.match(interactive.widgetText,/增加/);
  assert.doesNotMatch(interactive.widgetText,/script|document|<button/);
  assert.deepEqual(drawing(),current);
  assert.deepEqual(teamBoardHistory('other',input.answerEventId),[]);
  updateThreadEvent(event().id,{content:'a new reply'});
  assert.deepEqual(teamBoardHistory(id,input.answerEventId),[]);
});
