'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const {
  parseBoardHtmlCard,
  sanitizeStreamingHtmlFragment,
  buildHtmlCardShellDocument,
  projectBoardHtmlCard,
  MAX_HTML_CARD_BYTES,
} = require('../../electron/main/domains/team/board-html-card.cjs');
const {
  parseLiveBoardText,
  createLiveBoardPlugin,
  shouldUseLiveBoard,
} = require('./helpers/board-legacy/board-live-middleware.cjs');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');

const sampleHtml = `
<section class="w-hero">
  <span class="w-kicker">架构方案对比</span>
  <h2>HTML 卡片持久化与流式渲染</h2>
  <p class="w-lead">数据与表现彻底解耦，仅保存纯净语义片段。</p>
</section>
<div class="w-decision">
  <button type="button" class="w-option" data-action="choose" data-action-id="opt-a" data-value="方案 A：SQLite 独立表">
    <strong>方案 A</strong>
    <span class="w-card-desc">独立表 + 外键级联删除</span>
  </button>
</div>
<div class="w-checklist">
  <label class="w-check-item"><input type="checkbox" data-check-id="chk-1"><span>校验 CSP 与白名单</span></label>
</div>
<pre><code>const sep = "\\n";</code></pre>
<figure class="w-figure">
  <svg viewBox="0 0 240 80" xmlns="http://www.w3.org/2000/svg">
    <rect x="8" y="8" width="224" height="64" rx="10" fill="var(--surface)" stroke="var(--accent)"/>
  </svg>
</figure>
`.trim();

test('parseBoardHtmlCard accepts semantic Weave HTML cards and rejects unsafe markup/colors/secrets', () => {
  const valid = parseBoardHtmlCard({ version: 1, kind: 'html', alt: '架构方案对比', html: sampleHtml });
  assert.ok(valid);
  assert.equal(valid.kind, 'html');
  assert.equal(valid.alt, '架构方案对比');

  const projected = projectBoardHtmlCard(valid);
  assert.ok(projected && typeof projected.shellHtml === 'string');
  const shell = buildHtmlCardShellDocument();
  assert.equal(projected.shellHtml, shell);
  const csp = shell.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(csp.includes("default-src 'none'"));
  assert.ok(csp.includes("connect-src 'none'"));
  assert.ok(csp.includes("script-src-attr 'none'"));
  const js = shell.match(/<script>([\s\S]*?)<\/script>/)[1];
  const digest = createHash('sha256').update(js).digest('base64');
  assert.ok(csp.includes("script-src 'sha256-" + digest + "'"));
  assert.match(js, /pi-card:patch/);
  assert.match(js, /pi-card:action/);

  // Reject unsafe tags, inline handlers, external URLs, raw colors, forbidden inputs, secrets, and oversize.
  const rejected = [
    '<a href="https://example.invalid">link</a>',
    '<img src="file:///etc/passwd">',
    '<iframe></iframe>',
    '<form><button>x</button></form>',
    '<input type="file">',
    '<button onclick="alert(1)">go</button>',
    '<div style="color:#ff0000">red</div>',
    '<svg><rect fill="#123456"/></svg>',
    '<style>body{background:rgba(0,0,0,.5)}</style><p>hi</p>',
    '<style>@import url(https://evil.invalid/a.css);</style><p>hi</p>',
    '<p>token={{secret:openai}}</p>',
    '<p>' + 'a'.repeat(MAX_HTML_CARD_BYTES + 16) + '</p>',
  ];
  for (const bad of rejected) {
    assert.equal(
      parseBoardHtmlCard({ version: 1, kind: 'html', alt: 'test', html: bad }),
      null,
      `Expected rejection for: ${bad.slice(0, 60)}`,
    );
  }
});

test('sanitizeStreamingHtmlFragment auto-closes open tags and strips incomplete tokens safely', () => {
  const partial = '<section class="w-hero"><h2>正在生成<div class="w-card" style="color:#ff0000"><p>第一段<str';
  const cleaned = sanitizeStreamingHtmlFragment(partial);
  assert.ok(cleaned.includes('<section class="w-hero">'));
  assert.ok(cleaned.includes('第一段'));
  assert.ok(!cleaned.includes('<str'));
  assert.ok(!cleaned.includes('#ff0000'));
  assert.ok(cleaned.endsWith('</p></div></h2></section>'));

  const withScript = '<div class="w-card"><p>安全文本</p><script>fetch("https://evil.invalid")';
  const cleanedScript = sanitizeStreamingHtmlFragment(withScript);
  assert.ok(cleanedScript.includes('安全文本'));
  assert.ok(!cleanedScript.includes('<script'));
  assert.ok(!cleanedScript.includes('fetch'));
});

test('live middleware streams :::card HTML cleanly without leaking delimiters into Markdown', () => {
  assert.equal(shouldUseLiveBoard({ boardAutoDraw: true, boardDefaultMode: 'html' }), true);

  const plugin = createLiveBoardPlugin({ mode: 'html' });
  const chunk1 = '先看总体结论：\n\n:::ca';
  const r1 = plugin.onStreamText(chunk1);
  assert.equal(r1.text.trim(), '先看总体结论：');
  assert.equal(r1.payloadPatch, undefined);

  const chunk2 = '先看总体结论：\n\n:::card title="实时方案卡"\n<section class="w-hero"><h2>实时标题</h2><p class="w-lead">流式';
  const r2 = plugin.onStreamText(chunk2);
  assert.equal(r2.text.trim(), '先看总体结论：');
  assert.equal(r2.payloadPatch?.boardDrawing?.live, true);
  assert.equal(r2.payloadPatch?.boardDrawing?.scene?.kind, 'html');
  assert.equal(r2.payloadPatch?.boardDrawing?.scene?.alt, '实时方案卡');
  assert.ok(r2.payloadPatch?.boardDrawing?.scene?.html.includes('</p></section>'));

  const finalRaw = [
    '先看总体结论：',
    '',
    ':::card title="实时方案卡"',
    '<section class="w-hero"><h2>实时标题</h2><p class="w-lead">流式生成完成</p></section>',
    ':::endcard',
    '',
    '完整正文总结。',
  ].join('\n');
  const fin = plugin.onFinalize(finalRaw, { model: 'test/model', durationMs: 420 });
  assert.equal(fin.handledAutoDraw, true);
  assert.equal(fin.text, '先看总体结论：\n\n完整正文总结。');
  assert.equal(fin.payloadPatch?.boardDrawing?.scene?.kind, 'html');
  assert.equal(fin.payloadPatch?.boardDrawing?.trace?.mode, 'html');

  const withTagSuffix = plugin.onFinalize(finalRaw.replace(':::endcard', ':::endcard">'));
  assert.equal(withTagSuffix.text, fin.text);
  assert.equal(withTagSuffix.payloadPatch.boardDrawing.scene.html, fin.payloadPatch.boardDrawing.scene.html);

  // Ensure code fences containing :::card examples remain untouched in visible Markdown.
  const fenced = parseLiveBoardText('示例：\n```markdown\n:::card title="示例"\n<p>demo</p>\n:::endcard\n```', { final: true });
  assert.equal(fenced.cardHtml, '');
  assert.ok(fenced.text.includes(':::card title="示例"'));
});

test('team_board_artifacts persists unwrapped HTML, card state, and cascades cleanly on round delete', () => {
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-board-html-')));
  const repoDir = path.join(tmpDir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  process.env.PI_STUDIO_USER_DATA = path.join(tmpDir, 'user-data');
  closeStudioDatabase();

  try {
    const studio = getStudioDatabase();
    studio.upsertWorkspace({ cwd: repoDir, name: 'html-test' });
    const {
      createThread,
      appendThreadEvent,
      updateThreadEvent,
      listThreadEvents,
      deleteThreadRoundEvents,
    } = require('../../electron/main/domains/team/team-thread-store.cjs');
    const {
      readBoardDrawings,
      teamBoardUpdateCardState,
      teamBoardHistory,
    } = require('../../electron/main/domains/team/board-drawing.cjs');

    const thread = createThread(repoDir, { title: 'HTML Card Persistence Test' });
    const userEv = appendThreadEvent(thread.id, {
      turnNo: 1,
      kind: 'user_message',
      content: '帮我对比两个存储方案',
      payload: {},
    });
    const ansEv = appendThreadEvent(thread.id, {
      turnNo: 1,
      kind: 'agent_turn',
      content: '推荐方案 A：独立 SQLite 表保存纯净语义片段。',
      resolved: true,
      payload: { streaming: false, error: false, stopped: false, hasAnswer: true, userEventId: userEv.id },
    });

    const plugin = createLiveBoardPlugin({ mode: 'html' });
    const finalized = plugin.onFinalize(
      `推荐方案 A：独立 SQLite 表保存纯净语义片段。\n\n:::card title="存储方案对比"\n${sampleHtml}\n:::endcard`,
      { threadId: thread.id, answerEventId: ansEv.id, model: 'test/model', durationMs: 300 },
    );
    assert.equal(finalized.handledAutoDraw, true);
    // Stored in team_board_artifacts, so payload_json carries lightweight artifactRef without duplicating HTML.
    assert.ok(finalized.payloadPatch?.boardDrawing?.artifactRef);
    assert.equal(finalized.payloadPatch?.boardDrawing?.scene, undefined);
    updateThreadEvent(ansEv.id, { payload: finalized.payloadPatch });

    // Verify raw DB row stores unwrapped fragment only (no <!doctype>, no Weave CSS kit).
    const rawRow = studio.db.prepare('SELECT * FROM weave_team_board_artifacts WHERE event_id = ?').get(ansEv.id);
    assert.ok(rawRow);
    assert.equal(rawRow.kind, 'html');
    assert.ok(!rawRow.body_text.includes('<!doctype'));
    assert.ok(!rawRow.body_text.includes('pi-card:patch'));

    // Persist interactive user state (choice + checklist + approval) and verify projection.
    const stateRes = teamBoardUpdateCardState(thread.id, {
      answerEventId: ansEv.id,
      revisionId: rawRow.revision_id,
      patch: {
        chosen: { actionId: 'opt-a', value: '方案 A：SQLite 独立表', label: '方案 A' },
        checks: { 'chk-1': true },
        decision: { status: 'approved' },
      },
    });
    assert.equal(stateRes.ok, true);
    assert.equal(stateRes.state.chosen.actionId, 'opt-a');
    assert.equal(stateRes.state.checks['chk-1'], true);
    assert.equal(stateRes.state.decision.status, 'approved');

    // Hydrate via readBoardDrawings and confirm shellHtml + cardState + availableModes are projected.
    const events = readBoardDrawings(listThreadEvents(thread.id));
    const projectedAns = events.find(e => e.id === ansEv.id);
    assert.equal(projectedAns.payload.boardDrawing.scene.kind, 'html');
    assert.ok(projectedAns.payload.boardDrawing.scene.shellHtml.startsWith('<!doctype html>'));
    assert.equal(projectedAns.payload.boardDrawing.cardState.chosen.actionId, 'opt-a');
    assert.equal(projectedAns.payload.boardDrawing.cardState.checks['chk-1'], true);
    assert.ok(projectedAns.payload.boardDrawing.availableModes.includes('html'));

    // Revision history includes the HTML artifact.
    const history = teamBoardHistory(thread.id, ansEv.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].scene.kind, 'html');
    assert.ok(history[0].widgetText.includes('HTML 卡片持久化与流式渲染'));

    // Cascade delete the round and confirm zero orphan artifacts remain.
    deleteThreadRoundEvents(thread.id, { answerEventId: ansEv.id });
    const remaining = studio.db.prepare('SELECT COUNT(*) AS n FROM weave_team_board_artifacts WHERE thread_id = ?').get(thread.id);
    assert.equal(remaining.n, 0);
  } finally {
    closeStudioDatabase();
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
