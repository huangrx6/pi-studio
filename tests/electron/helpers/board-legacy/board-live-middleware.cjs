'use strict';

// Pluggable turn-stream middleware for live side-by-side board drawing.
// Exposes a generic TurnPlugin lifecycle (`transformPrompt`, `onStreamText`,
// `onFinalize`) so team-thread-orchestrator.cjs stays completely decoupled
// from diagram protocols, layout engines, or scene storage.

const { createHash, randomUUID } = require('node:crypto');
const { parseJsonTolerant } = require('../../../../electron/main/domains/team/board-input.cjs');
const { parseBoardScene } = require('../../../../electron/main/domains/team/board-scene.cjs');
const { parseBoardHtmlCard, sanitizeStreamingHtmlFragment } = require('../../../../electron/main/domains/team/board-html-card.cjs');
const { saveBoardArtifact } = require('../../../../electron/main/domains/team/board-artifacts-store.cjs');
const {
  createLiveBoardState,
  applyLiveBoardOp,
  buildStreamingScene,
  buildSettledScene,
} = require('./board-live-layout.cjs');

const DIRECTIVE_PREFIX = ':::board';
const CARD_OPEN_PREFIX = ':::card';
const CARD_CLOSE_PREFIX = ':::endcard';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const LIVE_HTML_CARD_PROMPT_APPENDIX = [
  '【实时 HTML 画板卡片协同协议（自动配图已开启）】',
  '正常使用清晰的 Markdown 回答用户问题。只要内容适合视觉化呈现（知识拆解、架构图示、多方案对比、清单、审批决策、数据摘要等），请在边回答边推进时穿插一个或多个 `:::card title="简明标题"` ... `:::endcard` 语义化 HTML 块，画板会**实时增量渲染**且协议块自动从正文中隐藏，绝不影响阅读：',
  '```',
  ':::card title="简明主题"',
  '<section class="w-hero"><span class="w-kicker">核心结论</span><h2>标题</h2><p class="w-lead">一句精炼导语</p></section>',
  '<div class="w-grid-2"><article class="w-card is-accent"><h3>要点一</h3><p class="w-card-desc">说明</p></article><article class="w-card"><h3>要点二</h3><p class="w-card-desc">说明</p></article></div>',
  ':::endcard',
  '```',
  '可用内置 Weave Canvas UI Kit 样式类（零 CSS 样板，自动适配亮暗主题）：',
  '- 排版：`.w-hero`（`.w-kicker` + `<h2>` + `.w-lead`）、`.w-prose`、`.w-callout`（`.is-success/.is-warning/.is-error`）、`.w-quote`、`.w-badge`',
  '- 布局与数据：`.w-grid-2` / `.w-grid-3` / `.w-split`、`.w-card`（`.is-accent/.is-subtle/.is-success/.is-warning/.is-error`）、`.w-kpi-grid` + `.w-kpi`、`.w-steps` + `.w-step`、`.w-table-wrap` + `<table class="w-table">`、`<details class="w-details"><summary>展开细节</summary>...</details>`',
  '- 矢量图示：在 `.w-figure` 中直接嵌自包含 `<svg viewBox="...">`，颜色只用 `var(--accent)`、`var(--text)`、`var(--muted)`、`var(--border)`、`var(--surface)`、`var(--success)`、`var(--warning)`、`var(--error)`、`currentColor`、`color-mix(...)`。',
  '- 人机交互与审批（零脚本声明式）：多方案抉择用 `<div class="w-decision"><button type="button" class="w-option" data-action="choose" data-action-id="a" data-value="方案 A"><strong>方案 A</strong><span class="w-card-desc">理由</span></button></div>`；审批确认用 `<div class="w-approve-bar"><div class="w-approve-meta"><strong>确认执行</strong><span>说明</span></div><div class="w-approve-actions"><button type="button" class="w-btn is-primary" data-action="approve">批准</button><button type="button" class="w-btn is-danger" data-action="reject">驳回</button></div></div>`；待办核对用 `<div class="w-checklist"><label class="w-check-item"><input type="checkbox" data-check-id="item-1"><span>检查项</span></label></div>`；任意可追问模块可加 `data-action="branch" data-prompt="深入讲讲..."` 或 `data-scene-label="模块名"`。',
  '严格约束：禁止 `<script>`、外链 URL、硬编码色值（`#hex`/`rgb`/`hsl`）、`on*` 内联事件；`:::card` 与 `:::endcard` 必须独占一行且不放在代码块中；如只需轻量手绘节点关系图也可改用 `:::board {JSON}` 行协议；纯寒暄无需卡片时可省略。',
].join('\n');

const LIVE_BOARD_PROMPT_APPENDIX = [
  '【实时画板协同协议（自动配图已开启）】',
  '正常使用清晰的 Markdown 回答用户问题。只要内容适合结构化呈现（架构、流程、对比、概念拆解、原理、排期等），请在**边回答边推进每个小节时**，穿插独立成行的 `:::board {JSON}` 增量指令，前端画板会实时同步绘制，且指令行会自动从正文中隐藏，不影响阅读：',
  '- 开篇首句后立刻发骨架：`:::board {"op":"init","title":"简明标题","layout":"columns","groups":[{"id":"g1","label":"分区一","tone":"accent"},{"id":"g2","label":"分区二","tone":"teal"}]}`（`layout` 可选 `columns` 并列分栏 / `rows` 横向分层 / `flow` 无分区流程；`tone` 可选 `accent|teal|violet|positive|warning|negative`）',
  '- 每讲完一个要点立刻追加节点：`:::board {"op":"node","id":"n1","group":"g1","label":"核心短标题","detail":"一句精炼补充","icon":"layers","emphasis":true}`（常用 `icon`: `layers|network|server|database|code|terminal|browser|cloud|lock|package|brain|chart|lightbulb|git-branch|check|alert|clock|target|rocket|book|users|scale`）',
  '- 出现依赖/流向时追加连线：`:::board {"op":"link","from":"n1","to":"n2","label":"短关系词"}`',
  '- 总结时落底结论条：`:::board {"op":"takeaway","text":"一句核心判断或建议"}`',
  '规则：每条 `:::board` 必须独占一行、单行合法 JSON、绝不放进代码块中；画布可以无限向下延伸，无需凑满一屏。每组只放同一主题，依阅读顺序边讲边画，跨组只连接关键路径，不要画空分组、重复标题或装饰性连线；简单寒暄或一两句话无需画图时可不输出指令或输出 `:::board {"op":"skip"}`。',
].join('\n');

function isPartialDirectivePrefix(trimmedLine) {
  if (!trimmedLine) return false;
  for (const prefix of [DIRECTIVE_PREFIX, CARD_OPEN_PREFIX, CARD_CLOSE_PREFIX]) {
    if (trimmedLine.startsWith(prefix) || prefix.startsWith(trimmedLine)) return true;
  }
  return false;
}

function parseCardOpenTitle(trimmedLine) {
  const rest = trimmedLine.slice(CARD_OPEN_PREFIX.length).trim();
  if (!rest) return '';
  const attr = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(rest);
  if (attr) return (attr[1] || attr[2] || '').trim().slice(0, 120);
  return rest.replace(/^["']|["']$/g, '').trim().slice(0, 120);
}

// Pure, flicker-free stream parser.
// Separates clean Markdown visible text from :::board NDJSON directives AND
// :::card ... :::endcard live HTML blocks, holding back any incomplete
// trailing delimiter line so protocol syntax never flashes in Markdown.
function parseLiveBoardText(rawText, { final = false } = {}) {
  const input = typeof rawText === 'string' ? rawText : '';
  if (!input) {
    return { text: '', ops: [], cardHtml: '', cardTitle: '', heldBack: false };
  }

  const normalized = input.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const hasTrailingNewline = normalized.endsWith('\n');
  const completeCount = final ? lines.length : lines.length - 1;

  const visibleLines = [];
  const ops = [];
  const cardLines = [];
  let cardTitle = '';
  let inCard = false;
  let fenceMarker = '';
  let lastWasDirective = false;

  for (let i = 0; i < completeCount; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (inCard) {
      // Structured orchestration fences (pi-dag / pi-result) must never be
      // swallowed if the model opened a :::card without closing it first.
      if (/^(`{3,}|~{3,})\s*(pi-dag|pi-result)\b/i.test(trimmed)) {
        inCard = false;
        const marker = /^(`{3,}|~{3,})/.exec(trimmed)[1];
        fenceMarker = marker[0].repeat(marker.length);
        visibleLines.push(line);
        lastWasDirective = false;
        continue;
      }
      // Some HTML responses finish the directive like an opening tag.
      if (trimmed === CARD_CLOSE_PREFIX || /^:::endcard["']?\s*\/?>$/.test(trimmed) || trimmed === ':::') {
        inCard = false;
        lastWasDirective = true;
      } else {
        cardLines.push(line);
      }
      continue;
    }

    // Track normal Markdown code fences (``` or ~~~) so code examples stay untouched.
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceMarker) {
        fenceMarker = marker[0].repeat(marker.length);
      } else if (trimmed.startsWith(fenceMarker) && trimmed.slice(fenceMarker.length).trim() === '') {
        fenceMarker = '';
      }
      visibleLines.push(line);
      lastWasDirective = false;
      continue;
    }

    if (!fenceMarker && (trimmed === CARD_OPEN_PREFIX || trimmed.startsWith(CARD_OPEN_PREFIX + ' '))) {
      inCard = true;
      const parsedTitle = parseCardOpenTitle(trimmed);
      if (parsedTitle && !cardTitle) cardTitle = parsedTitle;
      lastWasDirective = true;
      continue;
    }

    if (!fenceMarker && trimmed.startsWith(DIRECTIVE_PREFIX)) {
      const rest = trimmed.slice(DIRECTIVE_PREFIX.length).trim();
      if (rest) {
        const parsed = parseJsonTolerant(rest);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          ops.push(parsed);
        }
      }
      lastWasDirective = true;
      continue;
    }

    // Collapse extra blank lines immediately following a stripped directive line.
    if (lastWasDirective && trimmed === '' && (visibleLines.length === 0 || visibleLines[visibleLines.length - 1].trim() === '')) {
      lastWasDirective = false;
      continue;
    }

    visibleLines.push(line);
    lastWasDirective = false;
  }

  let heldBack = false;
  if (!final && !hasTrailingNewline) {
    const tail = lines[lines.length - 1];
    const trimmedTail = tail.trimStart();
    if (inCard) {
      if (trimmedTail && (CARD_CLOSE_PREFIX.startsWith(trimmedTail) || trimmedTail.startsWith(CARD_CLOSE_PREFIX))) {
        heldBack = true;
      } else {
        cardLines.push(tail);
      }
    } else if (!fenceMarker && isPartialDirectivePrefix(trimmedTail)) {
      // Transcript snapshots may trim the final newline. Only take a
      // strictly complete object here, never repair a partial instruction.
      heldBack = true;
      if (trimmedTail.startsWith(DIRECTIVE_PREFIX)) {
        const rest = trimmedTail.slice(DIRECTIVE_PREFIX.length).trim();
        if (rest.startsWith('{') && rest.endsWith('}')) {
          try {
            ops.push(JSON.parse(rest));
            heldBack = false;
          } catch { /* still streaming */ }
        }
      }
    } else if (!(lastWasDirective && trimmedTail === '')) {
      visibleLines.push(tail);
    }
  } else if (!final && hasTrailingNewline) {
    // Preserve trailing newline when normal prose ended on a line break.
    if (!inCard && !lastWasDirective && visibleLines.length > 0) {
      visibleLines.push('');
    }
  }

  const text = visibleLines.join('\n').replace(/\n{3,}/g, '\n\n');
  const cardHtml = cardLines.join('\n').trim();
  return { text: final ? text.trim() : text, ops, cardHtml, cardTitle, heldBack };
}

function shouldUseLiveBoard(boardPrefs, { turn } = {}) {
  if (!boardPrefs || boardPrefs.boardAutoDraw !== true) return false;
  if (turn && turn.includeInput === false) return false;
  if (boardPrefs.boardModelRef === 'local') return false;
  const mode = boardPrefs.boardDefaultMode || 'auto';
  return mode === 'auto' || mode === 'html' || mode === 'sketch';
}

function createLiveBoardPlugin({ mode = 'auto' } = {}) {
  const revisionId = randomUUID();
  const state = createLiveBoardState();
  let lastScene = null;
  let lastCardHtml = '';
  let lastCardTitle = '';
  let snapshot = [];
  const directives = [];

  // The runtime can compact the transcript, or return just its last message.
  // Apply new instructions once, even when the new snapshot is only a suffix.
  function advance(ops) {
    if (!ops.length) return;
    const keys = ops.map(op => JSON.stringify(op));
    let overlap = 0;
    while (overlap < keys.length && snapshot[overlap] === keys[overlap]) overlap++;
    if (!overlap) {
      // A later tool step may only contain the tail of the preceding snapshot.
      overlap = Math.min(snapshot.length, keys.length);
      while (overlap && !keys.slice(0, overlap).every((key, i) => snapshot[snapshot.length - overlap + i] === key)) overlap--;
    }
    snapshot = keys;
    let changed = false;
    for (let i = overlap; i < ops.length; i++) {
      if (!applyLiveBoardOp(state, ops[i])) continue;
      changed = true;
      if (directives.length < 128) directives.push(DIRECTIVE_PREFIX + ' ' + keys[i].slice(0, 2048));
    }
    if (state.skipped) {
      lastScene = null;
    } else if (changed) {
      const built = buildStreamingScene(state);
      const validated = built && parseBoardScene(built, { fresh: true });
      if (validated) lastScene = validated;
    }
  }

  function advanceCard(cardHtml, cardTitle) {
    if (cardTitle && !lastCardTitle) lastCardTitle = cardTitle;
    if (cardHtml && cardHtml.length >= lastCardHtml.length) {
      lastCardHtml = cardHtml;
    }
  }

  return {
    name: 'live-board-stream',

    transformPrompt(prompt) {
      const base = typeof prompt === 'string' ? prompt : '';
      const appendix = mode === 'sketch' ? LIVE_BOARD_PROMPT_APPENDIX : LIVE_HTML_CARD_PROMPT_APPENDIX;
      return base ? `${base}\n\n${appendix}` : appendix;
    },

    onStreamText(rawText) {
      const { text, ops, cardHtml, cardTitle } = parseLiveBoardText(rawText, { final: false });
      advance(ops);
      advanceCard(cardHtml, cardTitle);

      if (lastCardHtml) {
        const safeLiveHtml = sanitizeStreamingHtmlFragment(lastCardHtml);
        if (safeLiveHtml) {
          return {
            text,
            payloadPatch: {
              boardDrawing: {
                scene: {
                  version: 1,
                  kind: 'html',
                  alt: lastCardTitle || '实时画板卡片',
                  html: safeLiveHtml,
                },
                revisionId,
                assets: [],
                live: true,
              },
            },
          };
        }
      }

      if (!lastScene) {
        return { text };
      }

      return {
        text,
        payloadPatch: {
          boardDrawing: {
            scene: lastScene,
            revisionId,
            assets: [],
            live: true,
          },
        },
      };
    },

    onFinalize(rawText, ctx = {}) {
      const { text, ops, cardHtml, cardTitle } = parseLiveBoardText(rawText, { final: true });
      advance(ops);
      advanceCard(cardHtml, cardTitle);

      if (lastCardHtml) {
        const alt = (lastCardTitle || '画板卡片').replace(/[<>\x00-\x1f]/g, '').trim().slice(0, 240) || '画板卡片';
        const validated = parseBoardHtmlCard({ version: 1, kind: 'html', alt, html: lastCardHtml })
          || parseBoardHtmlCard({ version: 1, kind: 'html', alt, html: sanitizeStreamingHtmlFragment(lastCardHtml) });
        if (validated) {
          const persistedText = text || validated.alt || '画板卡片';
          const answerHash = hash([ctx.threadId || '', ctx.answerEventId || '', persistedText]);
          const cacheKey = `live:html:${answerHash.slice(0, 24)}`;
          const durationMs = Math.max(0, Number(ctx.durationMs || 0));
          const trace = {
            model: typeof ctx.model === 'string' ? ctx.model : '',
            mode: 'html',
            durationMs,
            thinkingChars: 0,
            textChars: validated.html.length,
            status: 'done',
            completedAt: Date.now(),
          };
          let savedArtifact = null;
          if (ctx.threadId && ctx.answerEventId) {
            try {
              savedArtifact = saveBoardArtifact({
                revisionId,
                threadId: ctx.threadId,
                eventId: ctx.answerEventId,
                mode: 'html',
                kind: 'html',
                alt: validated.alt,
                bodyText: validated.html,
                meta: { answerHash, key: cacheKey, inputKey: answerHash, trace, source: 'live' },
                activate: true,
              });
            } catch { /* fallback to payload scene in non-DB unit tests */ }
          }
          return {
            text: persistedText,
            handledAutoDraw: true,
            payloadPatch: {
              boardDrawing: {
                key: cacheKey,
                inputKey: answerHash,
                answerHash,
                ...(savedArtifact ? { artifactRef: savedArtifact.revisionId } : { scene: validated }),
                revisionId,
                durationMs,
                trace,
              },
            },
          };
        }
      }

      if (state.skipped) {
        return {
          text,
          handledAutoDraw: true,
        };
      }

      if (state.nodes.length === 0) {
        return {
          text,
          handledAutoDraw: false,
        };
      }

      // Preserve geometry, identities and the last good frame at the handoff.
      const settled = lastScene?.elements.filter(el => el.kind === 'box').length === state.nodes.length
        ? lastScene : buildSettledScene(state) || (lastScene?.elements.some(el => el.kind === 'box') ? lastScene : null);
      if (!settled) {
        return { text, handledAutoDraw: false };
      }

      const persistedText = text || settled.alt || '画板图解';
      const answerHash = hash([ctx.threadId || '', ctx.answerEventId || '', persistedText]);
      const cacheKey = `live:${mode}:${answerHash.slice(0, 24)}`;
      const durationMs = Math.max(0, Number(ctx.durationMs || 0));
      const trace = {
        model: typeof ctx.model === 'string' ? ctx.model : '',
        mode: 'sketch',
        durationMs,
        thinkingChars: 0,
        textChars: directives.join('\n').length,
        status: 'done',
        completedAt: Date.now(),
      };

      return {
        text: persistedText,
        handledAutoDraw: true,
        payloadPatch: {
          boardDrawing: {
            key: cacheKey,
            inputKey: answerHash,
            answerHash,
            scene: settled,
            revisionId,
            durationMs,
            trace,
            scenesByMode: {
              sketch: {
                revisionId,
                scene: settled,
                key: cacheKey,
                inputKey: answerHash,
                output: require('../../../../electron/main/domains/team/board-records.cjs').redactDrawingText(directives.join('\n')),
                trace,
              },
            },
          },
        },
      };
    },
  };
}

// Generic plugin pipeline helpers consumed by team-thread-orchestrator.cjs.
function createTurnPlugins({ boardPrefs, turn, threadKind } = {}) {
  const plugins = [];
  // An orchestrator can continue the same user-facing card on a child
  // receipt. Preserve its protocol without asking background workers to draw.
  const relay = threadKind === 'orchestrator' && turn?.question && !turn.includeInput;
  if (shouldUseLiveBoard(boardPrefs, { turn: relay ? undefined : turn })) {
    const plugin = createLiveBoardPlugin({ mode: boardPrefs.boardDefaultMode || 'auto' });
    plugins.push(relay ? { onStreamText: plugin.onStreamText, onFinalize: plugin.onFinalize } : plugin);
  }
  return plugins;
}

function runPromptPlugins(plugins, prompt) {
  if (!Array.isArray(plugins) || plugins.length === 0) return prompt;
  return plugins.reduce((acc, plugin) => (
    typeof plugin?.transformPrompt === 'function' ? plugin.transformPrompt(acc) : acc
  ), prompt);
}

function runStreamPlugins(plugins, rawText) {
  if (!Array.isArray(plugins) || plugins.length === 0) {
    return { text: rawText, payloadPatch: null };
  }
  let text = rawText;
  let payloadPatch = null;
  for (const plugin of plugins) {
    if (typeof plugin?.onStreamText !== 'function') continue;
    const res = plugin.onStreamText(text);
    if (!res) continue;
    if (typeof res.text === 'string') text = res.text;
    if (res.payloadPatch && typeof res.payloadPatch === 'object') {
      payloadPatch = payloadPatch ? { ...payloadPatch, ...res.payloadPatch } : { ...res.payloadPatch };
    }
  }
  return { text, payloadPatch };
}

function runFinalizePlugins(plugins, rawText, ctx) {
  if (!Array.isArray(plugins) || plugins.length === 0) {
    return { text: rawText, payloadPatch: null, handledAutoDraw: false };
  }
  let text = rawText;
  let payloadPatch = null;
  let handledAutoDraw = false;
  for (const plugin of plugins) {
    if (typeof plugin?.onFinalize !== 'function') continue;
    const res = plugin.onFinalize(text, ctx);
    if (!res) continue;
    if (typeof res.text === 'string') text = res.text;
    if (res.payloadPatch && typeof res.payloadPatch === 'object') {
      payloadPatch = payloadPatch ? { ...payloadPatch, ...res.payloadPatch } : { ...res.payloadPatch };
    }
    if (res.handledAutoDraw) handledAutoDraw = true;
  }
  return { text, payloadPatch, handledAutoDraw };
}

function stripLiveBoardSteps(steps, { final = false } = {}) {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const cleaned = [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (!step || step.kind !== 'text' || typeof step.text !== 'string') {
      cleaned.push(step);
      continue;
    }
    const isLast = i === steps.length - 1;
    const { text } = parseLiveBoardText(step.text, { final: final || !isLast });
    if (!text.trim()) continue;
    cleaned.push({ ...step, text });
  }
  return cleaned;
}

module.exports = {
  DIRECTIVE_PREFIX,
  CARD_OPEN_PREFIX,
  CARD_CLOSE_PREFIX,
  LIVE_BOARD_PROMPT_APPENDIX,
  LIVE_HTML_CARD_PROMPT_APPENDIX,
  parseLiveBoardText,
  stripLiveBoardSteps,
  shouldUseLiveBoard,
  createLiveBoardPlugin,
  createTurnPlugins,
  runPromptPlugins,
  runStreamPlugins,
  runFinalizePlugins,
};
