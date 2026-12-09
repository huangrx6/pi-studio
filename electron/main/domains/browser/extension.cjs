/**
 * Agent tools for the in-app browser (Phase 2–4: read, act, highlight, optional evaluate).
 */
const toolSchema = require('../tools/tool-schema.cjs');
const {
  ACTION_SNAPSHOT_OPTIONS,
  assertBrowserAgentControlEnabled,
  assertSiteActionAllowed,
  attachExternalChromeTarget,
  beginBrowserActivity,
  beginBrowserSession,
  captureBrowserScreenshot,
  captureBrowserSnapshot,
  clearBrowserHighlights,
  clickBrowserRef,
  controlBrowserTab,
  detachExternalChrome,
  discoverBrowserFields,
  dragBrowserRefs,
  endBrowserActivity,
  endBrowserSession,
  evaluateBrowserScript,
  evaluateExternalChrome,
  executeBrowserBatch,
  extractBrowserData,
  extractBrowserPages,
  fillBrowserFields,
  getBrowserPreferences,
  getElementRect,
  getTabWebContents,
  handleBrowserDialog,
  highlightBrowserRef,
  hoverBrowserRef,
  inspectBrowserPage,
  isBrowserEvaluateEnabled,
  listBrowserConsole,
  listBrowserDialogs,
  listBrowserDownloads,
  listBrowserNetwork,
  listBrowserTabs,
  listExternalChromeSessions,
  listExternalChromeTargets,
  navigateBrowserTab,
  navigateExternalChrome,
  browserPreferenceInstructions,
  pressBrowserKey,
  rememberTabOutline,
  requestCloseBrowserTab,
  requestFocusBrowserTab,
  requestOpenBrowserTab,
  resolveBrowserOpenUrl,
  resolveBrowserTab,
  scrollBrowser,
  selectBrowserRef,
  sendBrowserCdp,
  sendExternalChromeCdp,
  setBrowserOverlayVisible,
  setBrowserViewport,
  setBrowserTabAttention,
  shouldBlockSystemBrowserOpen,
  showBrowserCursorAction,
  systemBrowserOpenBlockMessage,
  typeBrowserRef,
  waitBrowser,
  withBrowserOwner,
} = require('./service/index.cjs');

function textResult(text, details) {
  const payload = { output: [{ type: 'text', text: String(text || '') }] };
  if (details !== undefined) payload.details = details;
  return payload;
}

function formatActionSnapshot(snapshot) {
  if (!snapshot) return '';
  if (snapshot.delta) {
    if (snapshot.delta.mode === 'unchanged') {
      return '（页面结构无变化）';
    }
    if (snapshot.delta.mode === 'diff' && snapshot.delta.text) {
      return [
        snapshot.url ? `url: ${snapshot.url}` : '',
        `变更（+${snapshot.delta.additions}/-${snapshot.delta.removals}）：`,
        snapshot.delta.text,
      ].filter(Boolean).join('\n');
    }
  }
  if (!snapshot.outline) return '';
  const scroll = snapshot.scroll
    ? `viewport: ${snapshot.scroll.viewportWidth}×${snapshot.scroll.viewportHeight}, scroll: ${snapshot.scroll.y}/${Math.max(0, snapshot.scroll.height - snapshot.scroll.viewportHeight)}px`
    : '';
  return [
    snapshot.url ? `url: ${snapshot.url}` : '',
    snapshot.title ? `title: ${snapshot.title}` : '',
    scroll,
    snapshot.outline,
  ].filter(Boolean).join('\n');
}

function actionTextResult(headline, result) {
  const block = formatActionSnapshot(result?.snapshot);
  return textResult(block ? `${headline}\n${block}` : headline, result);
}

function batchTextResult(headline, result) {
  const lines = result.results.map(({ step, action, ok, status, diagnostic }) => {
    const phases = diagnostic.phases.map(({ phase, durationMs, code }) =>
      `${phase} ${durationMs}ms${code ? ` [${code}]` : ''}`).join(' / ');
    return `#${step} ${action} ${status ?? (ok ? 'ok' : 'failed')} ${diagnostic.durationMs}ms · ${diagnostic.input} · ${phases}`;
  });
  return actionTextResult([headline, ...lines].join('\n'), result);
}

async function captureCompactTabSnapshot(tabId, enabled) {
  if (enabled === false || !tabId) return undefined;
  try {
    const entry = resolveBrowserTab(tabId);
    const contents = getTabWebContents(entry);
    if (!contents) return undefined;
    const snap = await captureBrowserSnapshot(contents, ACTION_SNAPSHOT_OPTIONS);
    const outline = snap.outline || '';
    rememberTabOutline(entry.id, snap.url || entry.url, outline, snap.outlineScope);
    return {
      url: snap.url,
      title: snap.title,
      mode: snap.mode,
      scroll: snap.scroll,
      nodeCount: Object.keys(snap.refs || {}).length,
      truncated: snap.truncated,
      warnings: snap.warnings,
      outline,
    };
  } catch {
    return undefined;
  }
}

function formatTabs(tabs) {
  if (!tabs.length) return '当前没有打开的浏览器标签。';
  return tabs.map((tab) => {
    const mark = tab.active ? '*' : ' ';
    const title = tab.title || tab.url || tab.id;
    return `${mark} ${tab.id}  ${title}  ${tab.url || ''}`.trimEnd();
  }).join('\n');
}

function ensureAgentBrowser() {
  assertBrowserAgentControlEnabled();
}

const { raceWithAbort } = require('../../core/abortable.cjs');

function createBrowserTools(durable, { temporary = false } = {}) {
  const { defineExtension } = durable;
  function defineTool(spec) {
    return durable.defineTool({ ...spec, execute(args, api, context) {
      const owner = require('../../services/tool-window/index.cjs').browserConversationOwner(api.conversationId, temporary);
      return raceWithAbort(
        () => withBrowserOwner(owner, () => spec.execute(args, api, context)),
        context?.abortSignal,
        `浏览器操作 ${spec.name} 已取消`,
      );
    } });
  }
  const Type = toolSchema;

  const browserTabs = defineTool({
    name: 'browser_tabs',
    description: 'List, select, or close Studio workbench browser tabs. Focus selects the target for subsequent Agent tools within this conversation and leaves the user’s window and selected tab alone.',
    parameters: Type.Object({
      action: Type.Optional(Type.String({ description: 'list (default), focus, or close' })),
      tabId: Type.Optional(Type.String({ description: 'Tab id when action is focus or close' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      const action = String(args.action || 'list').toLowerCase();
      if (action === 'focus') {
        if (!args.tabId) throw new Error('聚焦标签需要 tabId');
        const tab = await requestFocusBrowserTab(args.tabId);
        return textResult(`已选择 AI 操作标签：${tab.title || tab.url || tab.id}`, { tab, tabs: listBrowserTabs() });
      }
      if (action === 'close') {
        if (!args.tabId) throw new Error('关闭标签需要 tabId');
        const tab = requestCloseBrowserTab(args.tabId);
        return textResult(`已关闭：${tab.title || tab.url || tab.id}`, { tab, tabs: listBrowserTabs() });
      }
      if (action !== 'list') throw new Error(`不支持的 action：${args.action}`);
      const tabs = listBrowserTabs();
      return textResult(formatTabs(tabs), { tabs });
    },
  });

  const browserOpen = defineTool({
    name: 'browser_open',
    description: 'Open a page in the conversation’s Studio browser workspace in the background. Returns a compact initial DOM snapshot with [eN] refs. The user can open the workbench and select the live AI browser tab whenever they want to watch or take over.',
    parameters: Type.Object({
      url: Type.String({ description: 'http(s) URL, about:blank, file:// HTML URL, or absolute/relative path to a .html file' }),
      newTab: Type.Optional(Type.Boolean({ description: 'Force a new tab even if URL is already open' })),
      snapshot: Type.Optional(Type.Boolean({ description: 'Include initial viewport snapshot with [eN] refs (default true)' })),
    }),
    async execute(args, api, context) {
      ensureAgentBrowser();
      let cwd = '';
      try {
        cwd = (await api.agent(context)).cwd || '';
      } catch {
        cwd = '';
      }
      const url = resolveBrowserOpenUrl(args.url, cwd);
      assertSiteActionAllowed(url, 'navigate');
      const token = beginBrowserActivity({ action: 'open', label: `打开 ${url.slice(0, 48)}` });
      try {
        const tab = await requestOpenBrowserTab(url, { newTab: args.newTab === true });
        if (tab?.id) {
          void showBrowserCursorAction(tab.id, { label: `已打开 ${url.slice(0, 48)}`, kind: 'move' });
        }
        const snapshot = tab?.id ? await captureCompactTabSnapshot(tab.id, args.snapshot) : undefined;
        return actionTextResult(`已打开：${tab.url || url}`, { tab, tabs: listBrowserTabs(), snapshot });
      } finally {
        endBrowserActivity(token);
      }
    },
  });

  const browserNavigate = defineTool({
    name: 'browser_navigate',
    description: 'Navigate the active (or specified) workbench browser tab: load a URL, go back/forward, or reload. Includes a compact updated snapshot with [eN] refs by default.',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String({ description: 'Target tab id; defaults to the active tab' })),
      url: Type.Optional(Type.String({ description: 'URL to load' })),
      action: Type.Optional(Type.String({ description: 'back | forward | reload when not loading a URL' })),
      snapshot: Type.Optional(Type.Boolean({ description: 'Include compact post-navigation snapshot (default true)' })),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const tabId = args.tabId ? String(args.tabId) : undefined;
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
      const label = url ? `导航到 ${url.slice(0, 48)}` : ({ back: '后退', forward: '前进', reload: '刷新页面' }[action] || '页面导航');
      const token = beginBrowserActivity({ tabId: tabId || '', action: 'navigate', label });
      try {
        let tab;
        if (url) {
          assertSiteActionAllowed(url, 'navigate');
          tab = await navigateBrowserTab(tabId, url);
        } else if (action) {
          const current = resolveBrowserTab(tabId);
          assertSiteActionAllowed(current.url, 'navigate');
          tab = await controlBrowserTab(tabId, action);
        } else {
          throw new Error('请提供 url，或 action（back/forward/reload）');
        }
        if (tab?.id) void showBrowserCursorAction(tab.id, { label, kind: 'move' });
        const snapshot = tab?.id ? await captureCompactTabSnapshot(tab.id, args.snapshot) : undefined;
        return actionTextResult(`${tab.title || ''} ${tab.url || ''}`.trim(), { tab, snapshot });
      } finally {
        endBrowserActivity(token);
      }
    },
  });

  const browserSnapshot = defineTool({
    name: 'browser_snapshot',
    description: 'PRIMARY page reading & targeting tool. Use the default DOM snapshot for everyday actions, or mode="ax" for Chromium accessibility and authorized cross-origin iframes. An iframe ref can scope another AX snapshot using frameRef. AX control refs work with browser_click. Use interactiveOnly or selector to keep results compact.',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String({ description: 'Target tab id; defaults to the active tab' })),
      mode: Type.Optional(Type.String({ description: 'dom_lite (default) | a11y (DOM outline) | ax (Chromium accessibility tree) | text (main text and Markdown tables)' })),
      frameRef: Type.Optional(Type.String({ description: 'In mode="ax", a frame ref from an AX snapshot to read that iframe.' })),
      interactiveOnly: Type.Optional(Type.Boolean({ description: 'Only include interactive controls and top headings (ultra-compact, inspired by snapshot -i)' })),
      viewportOnly: Type.Optional(Type.Boolean({ description: 'Only include elements currently visible in the viewport (recommended after scrolling long pages)' })),
      selector: Type.Optional(Type.String({ description: 'Optional CSS selector to scope the snapshot (e.g. main, article, table, form)' })),
      maxChars: Type.Optional(Type.Number({ minimum: 2000, maximum: 40000, description: 'Soft size budget for the snapshot output' })),
      includeIframes: Type.Optional(Type.Boolean({ description: 'Include iframe outlines (default true). Cross-origin content is available in ax mode with explicit read permission for the iframe origin.' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      const entry = resolveBrowserTab(args.tabId);
      assertSiteActionAllowed(entry.url, 'read');
      const contents = getTabWebContents(entry);
      if (!contents) throw new Error('浏览器标签尚未就绪，请先 browser_open 或等待页面加载');
      const snapshot = await captureBrowserSnapshot(contents, {
        maxChars: args.maxChars,
        mode: args.mode,
        frameRef: args.frameRef,
        tabId: entry.id,
        interactiveOnly: args.interactiveOnly === true,
        viewportOnly: args.viewportOnly === true,
        selector: args.selector,
        includeIframes: args.includeIframes,
      });
      if (snapshot.mode !== 'text' && snapshot.outline) {
        rememberTabOutline(entry.id, snapshot.url || entry.url, snapshot.outline, snapshot.outlineScope);
      }
      const details = {
        tabId: entry.id,
        url: snapshot.url,
        title: snapshot.title,
        mode: snapshot.mode,
        viewportOnly: Boolean(snapshot.viewportOnly),
        scroll: snapshot.scroll,
        truncated: snapshot.truncated,
        omittedCount: snapshot.omittedCount,
        stampedCount: snapshot.stampedCount,
        nodeCount: Object.keys(snapshot.refs || {}).length,
        refs: snapshot.refs,
        tree: snapshot.tree,
        warnings: snapshot.warnings,
      };
      const scrollLine = snapshot.scroll
        ? `viewport: ${snapshot.scroll.viewportWidth}×${snapshot.scroll.viewportHeight}, scroll: ${snapshot.scroll.y}/${Math.max(0, snapshot.scroll.height - snapshot.scroll.viewportHeight)}px (total height ${snapshot.scroll.height}px)`
        : '';
      const body = snapshot.mode === 'text'
        ? (snapshot.text || '（页面无可读文本）')
        : (snapshot.outline || JSON.stringify({ refs: snapshot.refs, tree: snapshot.tree }));
      const frameRefs = snapshot.mode === 'ax'
        ? Object.entries(snapshot.refs).filter(([, ref]) => ref.role === 'iframe').slice(0, 10)
        : [];
      const summary = [
        `url: ${snapshot.url || entry.url || ''}`,
        `title: ${snapshot.title || entry.title || ''}`,
        `mode: ${snapshot.mode || 'dom_lite'}${snapshot.viewportOnly ? ' (viewportOnly)' : ''}`,
        scrollLine,
        snapshot.mode !== 'text' ? `nodes: ${details.nodeCount}${snapshot.truncated ? ' (truncated)' : ''}` : '',
        snapshot.warnings?.length ? `warnings: ${snapshot.warnings.join('; ')}` : '',
        ...frameRefs.map(([ref, frame]) => `iframe [${ref}] ${frame.name}${frame.states?.length ? ` (${frame.states.join(',')})` : ''}`),
        body,
      ].filter(Boolean).join('\n');
      return textResult(summary, details);
    },
  });

  const browserDiscoverFields = defineTool({
    name: 'browser_discover_fields',
    description: 'List visible native and ARIA table candidates and their field labels when the scope or exact headers are unknown. Optionally give a table hint and exact field label aliases. Multiple matches remain candidates; select one explicitly. Only a single table with uniquely matched requested fields gets ready browser_extract arguments.',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String({ description: 'Target tab id; defaults to the active tab' })),
      frameRef: Type.Optional(Type.String({ description: 'Authorized iframe ref from an AX snapshot' })),
      selector: Type.Optional(Type.String({ maxLength: 512, description: 'Optional selector for visible scopes; multiple scopes are searched without picking one. Defaults to the whole page.' })),
      tableHint: Type.Optional(Type.String({ maxLength: 128, description: 'Literal match against a visible table caption, heading, accessible label, or element id' })),
      fields: Type.Optional(Type.Array(Type.Object({
        name: Type.String({ maxLength: 40, description: 'Output field name and the default exact label when aliases are omitted' }),
        labels: Type.Optional(Type.Array(Type.String({ maxLength: 128 }), { minItems: 1, maxItems: 8, description: 'Exact acceptable header aliases; no fuzzy matching' })),
        type: Type.Optional(Type.Union([Type.Literal('string'), Type.Literal('number'), Type.Literal('boolean')], { description: 'Type to pass to extraction when uniquely matched; default string' })),
      }), { maxItems: 12 })),
      offset: Type.Optional(Type.Number({ minimum: 0, maximum: 10000, description: 'Zero-based table offset; use nextOffset to continue' })),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 8, description: 'Maximum tables in this result (default 5)' })),
      columnOffset: Type.Optional(Type.Number({ minimum: 0, maximum: 511, description: 'Zero-based field offset; use nextColumnOffset for a specific table' })),
      columnLimit: Type.Optional(Type.Number({ minimum: 1, maximum: 32, description: 'Maximum displayed fields per table (default 16)' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      const result = await discoverBrowserFields(args);
      return textResult(result.text, result.details);
    },
  });

  const extractScope = {
    tabId: Type.Optional(Type.String({ description: 'Target tab id; defaults to the active tab' })),
    frameRef: Type.Optional(Type.String({ description: 'Authorized iframe reference from an AX snapshot' })),
    candidateId: Type.Optional(Type.String({ maxLength: 64, description: 'Binds extraction to the chosen table from browser_discover_fields' })),
    selector: Type.Optional(Type.String({ maxLength: 512, description: 'Unique visible scope selector. Required for column extraction; defaults to body for selector extraction.' })),
    rowSelector: Type.Optional(Type.String({ maxLength: 512, description: 'Record selector within the scope. Omit for one record or automatic native table rows.' })),
    fields: Type.Array(Type.Object({
      name: Type.String({ maxLength: 40, description: 'Unique output field name' }),
      type: Type.Union([Type.Literal('string'), Type.Literal('number'), Type.Literal('boolean')]),
      column: Type.Optional(Type.String({ maxLength: 128, description: 'Exact visible native table header; when used with columnIndex it also checks the chosen header' })),
      columnIndex: Type.Optional(Type.Number({ minimum: 1, maximum: 512, description: 'One-based logical native table column; use a discovered index to disambiguate duplicate titles' })),
      selector: Type.Optional(Type.String({ maxLength: 512, description: 'Unique visible field selector relative to the row; :scope reads the row itself' })),
      required: Type.Optional(Type.Boolean({ description: 'Mark unresolved values as required issues (default true); optional issues are also reported' })),
      enum: Type.Optional(Type.Array(Type.String({ maxLength: 256 }), { minItems: 1, maxItems: 20, description: 'Allowed exact values for a string field' })),
    }), { minItems: 1, maxItems: 12 }),
  };

  const browserExtract = defineTool({
    name: 'browser_extract',
    description: 'Read typed records from an open workbench page. For a native table, give a unique table selector and exact column headers or explicit column indexes. For cards or ARIA grids, give a rowSelector and field selectors relative to each row. When scope or columns are unknown, call browser_discover_fields first and preserve its candidateId. Values, sources and issues are returned together. Use nextOffset for more rows on the current page.',
    parameters: Type.Object({
      ...extractScope,
      offset: Type.Optional(Type.Number({ minimum: 0, maximum: 10000, description: 'Zero-based visible record offset' })),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 50, description: 'Maximum records (default 20); output size may end this page sooner' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      const result = await extractBrowserData(args);
      return textResult(result.text, result.details);
    },
  });

  const browserExtractPages = defineTool({
    name: 'browser_extract_pages',
    description: 'After field discovery, extract orders from a tab in successive batches using Next, Load more, or infinite scrolling. Choose the mode from the actual page controls and pass discovery extractArgs unchanged. Trigger once per batch and confirm stable new order numbers. Preserve sources and stop on ambiguity, unconfirmed input, or no new orders. Next mode can renew iframe references and rediscover fields after navigation. The other modes stay in the current document.',
    parameters: Type.Object({
      extract: Type.Object(extractScope, { description: 'Extract arguments, including candidateId when returned by browser_discover_fields. Omit offset and limit.' }),
      orderField: Type.String({ minLength: 1, maxLength: 40, description: 'String field holding the literal order number' }),
      mode: Type.Optional(Type.Union([Type.Literal('next'), Type.Literal('load_more'), Type.Literal('infinite_scroll')], { description: 'Loading mechanism. Default: next.' })),
      nextSelector: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: 'Required in next and load_more modes. Selector for the unique visible control.' })),
      scrollSelector: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: 'Infinite scroll only. Unique scroll container containing the table. Default: document viewport.' })),
      virtualized: Type.Optional(Type.Boolean({ description: 'Infinite scroll only. Use half-viewport moves and require overlapping successive rendered windows.' })),
      markerSelector: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: 'Unique current page or batch marker whose visible text must advance' })),
      endSelector: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: 'Unique visible end-of-list marker. Never click or scroll when present.' })),
      readySelector: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: 'Unique visible element indicating that the current page finished loading' })),
      maxPages: Type.Optional(Type.Number({ minimum: 1, maximum: 10, description: 'Maximum accepted pages or batches including the initial observation (default 5)' })),
      timeoutMs: Type.Optional(Type.Number({ minimum: 250, maximum: 15000, description: 'Verification deadline for each transition (default 5000 ms)' })),
    }),
    replay: 'unsafe',
    executionMode: 'sequential',
    async execute(args, _api, context) {
      ensureAgentBrowser();
      const result = await extractBrowserPages(args, { signal: context?.abortSignal });
      return textResult(JSON.stringify(result), result);
    },
  });

  const browserScreenshot = defineTool({
    name: 'browser_screenshot',
    description: 'Capture a compact JPEG screenshot of the current workbench browser viewport, a full scrollable page (fullPage=true), or a specific element by ref. Use ONLY when visual appearance matters (layout, CSS styling, colors, light/dark themes, charts/canvas, or user-requested screenshots). Do NOT take screenshots after routine clicks, typing, selecting, or navigation — those tools already return compact DOM diffs.',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String({ description: 'Target tab id; defaults to the active tab' })),
      ref: Type.Optional(Type.String({ description: 'Optional element ref from browser_snapshot to crop the screenshot to that element' })),
      fullPage: Type.Optional(Type.Boolean({ description: 'Capture the full scrollable page in one shot (up to 6400px height; incompatible with ref)' })),
      clean: Type.Optional(Type.Boolean({ description: 'Temporarily hide the live AI cursor overlay during capture (default true)' })),
    }),
    replay: 'safe',
    async execute(args, _api, context) {
      ensureAgentBrowser();
      const signal = context?.abortSignal;
      if (args.ref && args.fullPage === true) {
        throw new Error('ref 与 fullPage 不能同时指定');
      }
      const entry = resolveBrowserTab(args.tabId);
      assertSiteActionAllowed(entry.url, 'read');
      const contents = getTabWebContents(entry);
      if (!contents) throw new Error('浏览器标签尚未就绪，请先 browser_open 或等待页面加载');
      const hideOverlay = args.clean !== false;
      let rect;
      if (args.ref) {
        rect = await getElementRect(entry.id, args.ref);
        if (!rect) throw new Error(`找不到截图目标元素 ${args.ref}，请重新 browser_snapshot`);
      }
      if (hideOverlay) await setBrowserOverlayVisible(entry.id, false, { signal });
      let shot;
      try {
        shot = await captureBrowserScreenshot(contents, {
          tabId: entry.id,
          rect,
          fullPage: args.fullPage === true,
          signal,
        });
      } finally {
        if (hideOverlay && !signal?.aborted) {
          await setBrowserOverlayVisible(entry.id, true);
        } else if (hideOverlay) {
          void setBrowserOverlayVisible(entry.id, true);
        }
      }
      const label = `${entry.title || entry.url || entry.id}${args.ref ? ` [${args.ref}]` : args.fullPage ? ' [全页]' : ''} (${shot.width}×${shot.height})`;
      return {
        output: [
          { type: 'text', text: `截图：${label}` },
          { type: 'image', mimeType: shot.mimeType, data: shot.data },
        ],
        details: {
          tabId: entry.id,
          url: entry.url,
          title: entry.title,
          ref: args.ref || undefined,
          fullPage: Boolean(shot.fullPage),
          width: shot.width,
          height: shot.height,
        },
      };
    },
  });

  const browserInspect = defineTool({
    name: 'browser_inspect',
    description: 'Read-only design system, CSS cascade, motion, interactive state diff, and scroll choreography inspector for cloning or analyzing websites without screenshots or L4 eval. Modes: "tokens" (CSS variables, normalized hex palette, typography scale, spacing grid, radii, shadows, button/input styles, breakpoints, SVGs), "element" (exact box model, computed styles, ::before/::after, cross-origin matched CSS rules & @keyframes via read-only CDP, inline SVG), "motion" (durations, spring/easing curves per component context, @keyframes, active Web Animations, automatic hover interactiveDeltas or targeted hoverRef/focusRef/clickRef style diff), "scroll" (multi-stop scroll choreography detecting sticky/fixed, parallax transforms, opacity reveals, and header transitions).',
    parameters: Type.Object({
      mode: Type.Optional(Type.String({ description: 'tokens (default) | element | motion | scroll' })),
      tabId: Type.Optional(Type.String({ description: 'Target tab id; defaults to the active tab' })),
      ref: Type.Optional(Type.String({ description: 'Element ref from browser_snapshot (for mode="element")' })),
      selector: Type.Optional(Type.String({ description: 'CSS selector (for mode="element")' })),
      hoverRef: Type.Optional(Type.String({ description: 'Trigger real hover on this ref and report before/after CSS diff (for mode="motion")' })),
      focusRef: Type.Optional(Type.String({ description: 'Trigger focus on this ref and report before/after CSS diff (for mode="motion")' })),
      clickRef: Type.Optional(Type.String({ description: 'Trigger click on this ref and report before/after CSS diff (for mode="motion")' })),
      sampleHover: Type.Optional(Type.Boolean({ description: 'Automatically sample hover deltas across visible buttons/links in mode="motion" (default true)' })),
      stops: Type.Optional(Type.Number({ minimum: 3, maximum: 8, description: 'Number of scroll positions to sample in mode="scroll" (default 5)' })),
      includeSvg: Type.Optional(Type.Boolean({ description: 'Include inline SVG markup in mode="element" (default true)' })),
      includeMatchedCss: Type.Optional(Type.Boolean({ description: 'Include matched author CSS rules & @keyframes via read-only CDP in mode="element" (default true)' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      const result = await inspectBrowserPage(args.tabId, args);
      const serialized = JSON.stringify(result, null, 2);
      const clipped = serialized.length > 16_000 ? `${serialized.slice(0, 15_960)}\n... (truncated)` : serialized;
      return textResult(clipped, result);
    },
  });

  const browserClick = defineTool({
    name: 'browser_click',
    description: 'Click an element by ref (left/right/middle or double click). AX refs inside a cross-origin iframe require read and act permission for the iframe origin. Re-snapshot after navigation and dismiss any covering UI before retrying.',
    parameters: Type.Object({
      ref: Type.String({ description: 'Element ref from browser_snapshot (e.g. e12)' }),
      tabId: Type.Optional(Type.String()),
      button: Type.Optional(Type.String({ description: 'left (default) | right | middle' })),
      doubleClick: Type.Optional(Type.Boolean({ description: 'Double-click the target element' })),
      snapshot: Type.Optional(Type.Boolean({ description: 'Include a compact follow-up snapshot summary (default true)' })),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const result = await clickBrowserRef(args.tabId, args.ref, {
        button: args.button,
        doubleClick: args.doubleClick,
        snapshot: args.snapshot,
      });
      return actionTextResult(`已点击 ${args.ref}（${result.element?.name || result.element?.tag || ''}）`, result);
    },
  });

  const browserHover = defineTool({
    name: 'browser_hover',
    description: 'Hover the live pointer over an element from browser_snapshot by ref to reveal tooltips, hover menus, or CSS :hover states.',
    parameters: Type.Object({
      ref: Type.String({ description: 'Element ref from browser_snapshot (e.g. e12)' }),
      tabId: Type.Optional(Type.String()),
      snapshot: Type.Optional(Type.Boolean({ description: 'Include a compact follow-up snapshot outline (default true)' })),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const result = await hoverBrowserRef(args.tabId, args.ref, { snapshot: args.snapshot });
      return actionTextResult(`已悬停 ${args.ref}（${result.element?.name || result.element?.tag || ''}）`, result);
    },
  });

  const browserType = defineTool({
    name: 'browser_type',
    description: 'Fill one or more form fields by ref. For an iframe use control refs from an AX snapshot and allow read and act for the iframe origin. An AX fields list must use one document. Submit an iframe form with browser_batch and a frame-local expect.',
    parameters: Type.Object({
      ref: Type.Optional(Type.String({ description: 'Element ref from browser_snapshot; omit to type into the currently focused input' })),
      text: Type.Optional(Type.String({ description: 'Full text to type when filling a single field' })),
      fields: Type.Optional(Type.Array(Type.Object({
        ref: Type.String({ description: 'Element ref from browser_snapshot' }),
        value: Type.String({ description: 'Text, select option value/label, or "true"/"false" for checkbox/radio' }),
        clear: Type.Optional(Type.Boolean({ description: 'Clear existing value first (default true)' })),
      }), { description: 'Optional batch of form fields to fill in one turn' })),
      tabId: Type.Optional(Type.String()),
      clear: Type.Optional(Type.Boolean({ description: 'Clear existing value first (default true)' })),
      submit: Type.Optional(Type.Boolean({ description: 'Press Enter / submit form after typing' })),
      snapshot: Type.Optional(Type.Boolean({ description: 'Include compact post-action snapshot outline (default true)' })),
    }),
    replay: 'unsafe',
    async execute(args) {
      ensureAgentBrowser();
      if (Array.isArray(args.fields) && args.fields.length > 0) {
        const result = await fillBrowserFields(args.tabId, args.fields, {
          submit: args.submit,
          snapshot: args.snapshot,
        });
        return actionTextResult(`已批量填写 ${result.filled.length} 个字段`, result);
      }
      if (args.text === undefined || args.text === null) {
        throw new Error('请提供 text，或提供 fields 数组进行批量填写');
      }
      const result = await typeBrowserRef(args.tabId, args.ref, args.text, {
        clear: args.clear,
        submit: args.submit,
        snapshot: args.snapshot,
      });
      return actionTextResult(args.ref ? `已输入到 ${args.ref}` : '已输入到当前聚焦输入框', result);
    },
  });

  const browserPress = defineTool({
    name: 'browser_press',
    description: 'Send one key or shortcut (e.g. Escape, Tab, Shift+Tab, Enter, ArrowDown, Meta+K). Use an AX control ref in an iframe. If pressing a key submits a form, use browser_batch with expect. Use browser_type for text.',
    parameters: Type.Object({
      key: Type.String({ description: 'Key or chord such as Escape, Tab, Shift+Tab, Enter, Space, ArrowDown, Meta+K' }),
      ref: Type.Optional(Type.String({ description: 'Optional element ref to focus before pressing the key' })),
      tabId: Type.Optional(Type.String()),
      snapshot: Type.Optional(Type.Boolean({ description: 'Include a compact follow-up snapshot outline (default false)' })),
    }),
    replay: 'unsafe',
    async execute(args) {
      ensureAgentBrowser();
      const result = await pressBrowserKey(args.tabId, args.key, {
        ref: args.ref,
        snapshot: args.snapshot,
      });
      return actionTextResult(`已按下 ${result.key}`, result);
    },
  });

  const browserDrag = defineTool({
    name: 'browser_drag',
    description: 'Drag an element from sourceRef to targetRef in the workbench browser with live cursor feedback.',
    parameters: Type.Object({
      sourceRef: Type.String({ description: 'Source element ref from browser_snapshot' }),
      targetRef: Type.String({ description: 'Target element ref from browser_snapshot' }),
      tabId: Type.Optional(Type.String()),
      snapshot: Type.Optional(Type.Boolean()),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const result = await dragBrowserRefs(args.tabId, args.sourceRef, args.targetRef, { snapshot: args.snapshot });
      return actionTextResult(`已拖拽 ${args.sourceRef} → ${args.targetRef}`, result);
    },
  });

  const browserViewport = defineTool({
    name: 'browser_viewport',
    description: 'Emulate viewport size/presets (desktop 1440×900, laptop 1280×800, tablet 768×1024, mobile 390×844, or reset) and/or CSS media features (colorScheme: "light" | "dark" | "no-preference" | "reset" for prefers-color-scheme, reducedMotion: "reduce" | "no-preference" | "reset"). You can pass colorScheme alone without changing viewport dimensions to capture light/dark screenshots directly in the workbench browser.',
    parameters: Type.Object({
      preset: Type.Optional(Type.String({ description: 'desktop | laptop | tablet | mobile | reset' })),
      width: Type.Optional(Type.Number({ minimum: 320, maximum: 2560, description: 'Viewport width in CSS pixels' })),
      height: Type.Optional(Type.Number({ minimum: 320, maximum: 1800, description: 'Viewport height in CSS pixels' })),
      colorScheme: Type.Optional(Type.String({ description: 'Emulate prefers-color-scheme: light | dark | no-preference | reset' })),
      reducedMotion: Type.Optional(Type.String({ description: 'Emulate prefers-reduced-motion: reduce | no-preference | reset' })),
      reset: Type.Optional(Type.Boolean({ description: 'Reset viewport and active media emulation when true' })),
      tabId: Type.Optional(Type.String()),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const result = await setBrowserViewport(args.tabId, args);
      const parts = [];
      if (Object.hasOwn(result, 'viewport')) {
        parts.push(result.viewport
          ? `视口 ${result.viewport.width}×${result.viewport.height}（实际 ${result.actual?.innerWidth || '?'}×${result.actual?.innerHeight || '?'}）`
          : `自适应视口（实际 ${result.actual?.innerWidth || '?'}×${result.actual?.innerHeight || '?'}）`);
      }
      if (result.media) {
        parts.push(`prefers-color-scheme=${result.actual?.prefersColorScheme || result.media.colorScheme || 'default'}`);
        if (result.media.reducedMotion) parts.push(`prefers-reduced-motion=${result.media.reducedMotion}`);
      }
      return textResult(`已更新模拟：${parts.join('，') || '完成'}`, result);
    },
  });

  const browserConsole = defineTool({
    name: 'browser_console',
    description: 'Read the current page’s console logs, warnings, uncaught errors, and load failures, even when its DevTools window is closed. Use level="error" to check a test for runtime failures.',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String({ description: 'Target tab id; defaults to the active tab' })),
      level: Type.Optional(Type.String({ description: 'Filter by level: error | warning | info | verbose' })),
      search: Type.Optional(Type.String({ description: 'Case-insensitive substring filter' })),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200, description: 'Max entries to return (default 60)' })),
      clear: Type.Optional(Type.Boolean({ description: 'Clear console buffer after reading' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      const result = listBrowserConsole(args.tabId, args);
      const lines = result.entries.map((item) => {
        const loc = item.source ? ` (${item.source}${item.line ? `:${item.line}` : ''})` : '';
        return `[${item.level}] ${item.message}${loc}`;
      });
      const header = `console: total=${result.summary.total}, errors=${result.summary.errors}, warnings=${result.summary.warnings}`;
      return textResult(lines.length ? `${header}\n${lines.join('\n')}` : `${header}\n（无匹配日志）`, result);
    },
  });

  const browserNetwork = defineTool({
    name: 'browser_network',
    description: 'Read captured HTTP network requests, status codes, durations, and failures for the workbench browser tab (works without enabling CDP).',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String({ description: 'Target tab id; defaults to the active tab' })),
      failedOnly: Type.Optional(Type.Boolean({ description: 'Only return 4xx/5xx or network errors' })),
      statusMin: Type.Optional(Type.Number({ minimum: 100, maximum: 599, description: 'Minimum HTTP status code (e.g. 400)' })),
      resourceType: Type.Optional(Type.String({ description: 'Filter by resource type such as xhr, fetch, mainFrame, script, stylesheet, image' })),
      urlIncludes: Type.Optional(Type.String({ description: 'Case-insensitive URL substring filter' })),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200, description: 'Max entries to return (default 60)' })),
      clear: Type.Optional(Type.Boolean({ description: 'Clear network buffer after reading' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      const entry = resolveBrowserTab(args.tabId);
      assertSiteActionAllowed(entry.url, 'read');
      const result = listBrowserNetwork(entry.id, args);
      const lines = result.entries.map((item) => {
        const status = item.error ? `ERR(${item.error})` : String(item.statusCode || '—');
        return `${item.method} ${status} [${item.resourceType}] ${item.durationMs}ms ${item.url}`;
      });
      const header = `network: total=${result.summary.total}, failed=${result.summary.failed}`;
      return textResult(lines.length ? `${header}\n${lines.join('\n')}` : `${header}\n（无匹配请求）`, result);
    },
  });

  const browserScroll = defineTool({
    name: 'browser_scroll',
    description: 'Scroll the page by direction/amount, jump directly to top/bottom (position), scroll a specific ref or CSS selector into view, or scroll inside a scrollable container (pass both ref and direction). Includes a compact updated viewport snapshot by default.',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String()),
      ref: Type.Optional(Type.String({ description: 'Element ref to scroll into view, or scrollable container ref when paired with direction' })),
      selector: Type.Optional(Type.String({ description: 'Optional CSS selector (e.g. #browser_compatibility, h2) to scroll directly into view' })),
      position: Type.Optional(Type.String({ description: 'top | bottom to jump directly to the top or bottom of the page' })),
      direction: Type.Optional(Type.String({ description: 'down | up | left | right' })),
      amount: Type.Optional(Type.Number({ minimum: 1, maximum: 4000 })),
      snapshot: Type.Optional(Type.Boolean({ description: 'Include compact updated viewport snapshot (default true)' })),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const result = await scrollBrowser(args.tabId, args);
      const maxScroll = Math.max(0, (result.scrollHeight || 0) - (result.viewportHeight || 0));
      const pos = result.containerScroll
        ? `（容器 scrollTop=${result.containerScroll.y}/${Math.max(0, result.containerScroll.scrollHeight - result.containerScroll.clientHeight)}px）`
        : Number.isFinite(result.y) && result.scrollHeight
          ? `（scrollY=${result.y}/${maxScroll}px）`
          : '';
      const label = result.mode === 'container'
        ? `已在容器 ${args.ref} 内滚动 ${args.direction || 'down'}`
        : result.mode === 'ref'
          ? `已滚到 ${args.ref}`
          : result.mode === 'selector'
            ? `已滚到 ${args.selector}`
            : result.mode === 'top'
              ? '已滚回顶部'
              : result.mode === 'bottom'
                ? '已滚到底部'
                : `已滚动 ${args.direction || 'down'}`;
      return actionTextResult(`${label}${pos}`, result);
    },
  });

  const browserWait = defineTool({
    name: 'browser_wait',
    description: 'Wait until a CSS selector or ref appears, URL contains text, page text appears (textIncludes), loading text disappears (textGone), or network becomes idle (networkIdle).',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String()),
      ref: Type.Optional(Type.String()),
      selector: Type.Optional(Type.String({ description: 'CSS selector to wait for (e.g. [role="dialog"], .toast)' })),
      urlIncludes: Type.Optional(Type.String()),
      textIncludes: Type.Optional(Type.String()),
      textGone: Type.Optional(Type.String({ description: 'Wait until this text disappears from the page (e.g. Loading...)' })),
      networkIdle: Type.Optional(Type.Boolean({ description: 'Wait until all in-flight HTTP requests settle (~280ms quiet window)' })),
      timeoutMs: Type.Optional(Type.Number({ minimum: 100, maximum: 60000 })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      if (!args.ref && !args.selector && !args.urlIncludes && !args.textIncludes && !args.textGone && args.networkIdle !== true) {
        throw new Error('请提供 selector、ref、urlIncludes、textIncludes、textGone 或 networkIdle');
      }
      const result = await waitBrowser(args.tabId, args);
      return textResult(`等待完成（${result.waitedMs}ms） ${result.url || ''}`.trim(), result);
    },
  });

  const browserSelect = defineTool({
    name: 'browser_select',
    description: 'Select native <select> options by value or label, including iframe controls by AX ref. DOM refs also support custom ARIA widgets. For custom widgets inside an iframe, open the widget, take a frame AX snapshot and click the option ref.',
    parameters: Type.Object({
      ref: Type.String(),
      values: Type.Array(Type.String(), { description: 'Option values or visible labels' }),
      tabId: Type.Optional(Type.String()),
      snapshot: Type.Optional(Type.Boolean()),
    }),
    replay: 'unsafe',
    async execute(args) {
      ensureAgentBrowser();
      const result = await selectBrowserRef(args.tabId, args.ref, args.values, { snapshot: args.snapshot });
      const label = result.selected?.join(', ') || result.value || '';
      return actionTextResult(`已选择 ${label}${result.value !== undefined && result.value !== label ? `（当前值：${result.value}）` : ''}`, result);
    },
  });

  const batchCondition = {
    selector: Type.Optional(Type.String({ description: 'CSS selector. When paired with a text check, limits the check to matching elements.' })),
    textIncludes: Type.Optional(Type.String()),
    textGone: Type.Optional(Type.String()),
    urlIncludes: Type.Optional(Type.String()),
    timeoutMs: Type.Optional(Type.Number({ minimum: 100, maximum: 60000 })),
  };

  const browserBatch = defineTool({
    name: 'browser_batch',
    description: 'Run up to 15 sequential browser actions. Use target for DOM role and exact name, or an AX ref for an iframe control. For an iframe AX ref, waitFor and expect apply to its original frame document. Always describe a new result with expect for submissions. An unconfirmed submission stops the batch without retrying.',
    parameters: Type.Object({
      steps: Type.Array(Type.Object({
        action: Type.String({ description: 'click | hover | type | select | press | scroll | wait | viewport' }),
        ref: Type.Optional(Type.String()),
        target: Type.Optional(Type.Object({
          role: Type.String({ description: 'Element role, for example button, textbox, or link' }),
          name: Type.String({ description: 'Exact element name, ignoring surrounding and repeated whitespace' }),
          within: Type.Optional(Type.Object({
            role: Type.Optional(Type.String({ description: 'Ancestor role, for example row or dialog' })),
            name: Type.Optional(Type.String({ description: 'Exact ancestor name' })),
            textIncludes: Type.Optional(Type.String({ description: 'Text in the ancestor, for example an order number' })),
            selector: Type.Optional(Type.String({ description: 'Ancestor CSS selector' })),
          }, { description: 'Use one or more conditions to identify the containing row, section, or dialog.' })),
        }, { description: 'Semantic target instead of ref. Waits up to 3000 ms by default for a unique, visible target and for it to be enabled for input actions.' })),
        waitFor: Type.Optional(Type.Object(batchCondition, { description: 'Conditions that must all hold before acting. With a target or ref, timeoutMs alone waits for the target to be ready.' })),
        expect: Type.Optional(Type.Object(batchCondition, { description: 'Conditions that must all become true after the action. A condition already satisfied before the action is rejected. Default timeout: 5000 ms.' })),
        text: Type.Optional(Type.String()),
        value: Type.Optional(Type.String()),
        values: Type.Optional(Type.Array(Type.String())),
        fields: Type.Optional(Type.Array(Type.Object({
          ref: Type.String(),
          value: Type.String(),
          clear: Type.Optional(Type.Boolean()),
        }))),
        key: Type.Optional(Type.String()),
        button: Type.Optional(Type.String()),
        doubleClick: Type.Optional(Type.Boolean()),
        clear: Type.Optional(Type.Boolean()),
        submit: Type.Optional(Type.Boolean()),
        selector: Type.Optional(Type.String()),
        position: Type.Optional(Type.String()),
        direction: Type.Optional(Type.String()),
        amount: Type.Optional(Type.Number()),
        urlIncludes: Type.Optional(Type.String()),
        textIncludes: Type.Optional(Type.String()),
        textGone: Type.Optional(Type.String()),
        networkIdle: Type.Optional(Type.Boolean()),
        timeoutMs: Type.Optional(Type.Number()),
        preset: Type.Optional(Type.String()),
        width: Type.Optional(Type.Number()),
        height: Type.Optional(Type.Number()),
        colorScheme: Type.Optional(Type.String()),
        reducedMotion: Type.Optional(Type.String()),
        reset: Type.Optional(Type.Boolean()),
      }), { description: 'Ordered list of steps to execute sequentially (1–15)' }),
      tabId: Type.Optional(Type.String()),
      stopOnError: Type.Optional(Type.Boolean({ description: 'Abort on the first failed step (default true). A failed step with expect always stops the batch.' })),
      snapshot: Type.Optional(Type.Boolean({ description: 'Include final compact DOM diff after batch completes (default true)' })),
    }),
    replay: 'unsafe',
    executionMode: 'sequential',
    async execute(args) {
      ensureAgentBrowser();
      let result;
      try {
        result = await executeBrowserBatch(args.tabId, args.steps, {
          stopOnError: args.stopOnError,
          snapshot: args.snapshot,
        });
      } catch (error) {
        if (!error?.details?.results) throw error;
        // Durable drops details from thrown errors. Keep the failed step and any
        // completed steps in the tool result while still marking it as an error.
        return { ...batchTextResult(error.message, error.details), isError: true };
      }
      if (result.status === 'unconfirmed') {
        const step = result.results.at(-1);
        const actionState = step.diagnostic.input === 'unknown' ? '输入可能已送出' : '动作已执行';
        return batchTextResult(`第 ${step.step} 步${actionState}，结果未确认，批次已停止。请先检查页面，避免重复提交。${step.error}`, result);
      }
      return batchTextResult(`已批量完成 ${result.completed}/${result.total} 步操作`, result);
    },
  });

  const browserDialog = defineTool({
    name: 'browser_dialog',
    description: 'Prepare the next alert/confirm/prompt response, or list recent dialogs.',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String()),
      action: Type.Optional(Type.String({ description: 'handle (default) | list' })),
      accept: Type.Optional(Type.Boolean({ description: 'Accept confirm/prompt (default true)' })),
      promptText: Type.Optional(Type.String({ description: 'Text for prompt dialogs' })),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const action = String(args.action || 'handle').toLowerCase();
      if (action === 'list') {
        const result = await listBrowserDialogs(args.tabId);
        return textResult(JSON.stringify(result.pending || [], null, 2) || '无对话框', result);
      }
      const result = await handleBrowserDialog(args.tabId, {
        accept: args.accept,
        promptText: args.promptText,
      });
      return textResult(`已设置下一次对话框响应（accept=${result.accept}）`, result);
    },
  });


  const browserHighlight = defineTool({
    name: 'browser_highlight',
    description: 'Highlight or clear the on-page outline for a snapshot ref so the user can see the Agent target.',
    parameters: Type.Object({
      tabId: Type.Optional(Type.String()),
      ref: Type.Optional(Type.String({ description: 'Element ref from browser_snapshot' })),
      label: Type.Optional(Type.String({ description: 'Optional badge label' })),
      clear: Type.Optional(Type.Boolean({ description: 'Clear highlights when true' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      if (args.clear === true || !args.ref) {
        const result = await clearBrowserHighlights(args.tabId);
        return textResult('已清除页面标注', result);
      }
      if (getBrowserPreferences().annotatedScreenshots === 'never') {
        return textResult('批注截图已在设置中关闭', { skipped: true });
      }
      const result = await highlightBrowserRef(args.tabId, args.ref, { label: args.label });
      return textResult(`已高亮 ${args.ref}`, result);
    },
  });

  const browserEvaluate = defineTool({
    name: 'browser_evaluate',
    description: 'Run a JavaScript expression in the page. Disabled by default; requires advanced setting and site evaluate allow.',
    parameters: Type.Object({
      expression: Type.String({ description: 'JavaScript expression to evaluate in the page context' }),
      tabId: Type.Optional(Type.String()),
      note: Type.Optional(Type.String({ description: 'Short reason shown in audit/UI' })),
    }),
    async execute(args) {
      ensureAgentBrowser();
      if (!isBrowserEvaluateEnabled()) {
        throw new Error('页面脚本求值默认关闭。请先在设置 → 浏览器中开启，并为当前站点允许 evaluate。');
      }
      const result = await evaluateBrowserScript(args.tabId, args.expression, { note: args.note });
      return textResult(String(result.preview ?? ''), result);
    },
  });

  const browserDownload = defineTool({
    name: 'browser_download',
    description: 'List recent in-app browser downloads (metadata only).',
    parameters: Type.Object({
      action: Type.Optional(Type.String({ description: 'list (default)' })),
    }),
    replay: 'safe',
    async execute(args) {
      ensureAgentBrowser();
      const action = String(args.action || 'list').toLowerCase();
      if (action !== 'list') throw new Error(`暂不支持 action：${args.action}`);
      const downloads = listBrowserDownloads().slice(0, 30).map((item) => ({
        id: item.id,
        filename: item.filename,
        state: item.state,
        url: item.url,
        risky: item.risky,
        receivedBytes: item.receivedBytes,
        totalBytes: item.totalBytes,
      }));
      const lines = downloads.map((item) => `${item.state}  ${item.filename}  ${item.url}`).join('\n') || '暂无下载';
      return textResult(lines, { downloads });
    },
  });


  const browserCdp = defineTool({
    name: 'browser_cdp',
    description: 'Send a Chrome DevTools Protocol method to an in-app browser tab. Disabled by default; requires developer CDP setting and site cdp allow.',
    parameters: Type.Object({
      method: Type.String({ description: 'CDP method, e.g. Runtime.evaluate or Page.navigate' }),
      params: Type.Optional(Type.Object({}, { additionalProperties: true, description: 'CDP params object' })),
      tabId: Type.Optional(Type.String()),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const result = await sendBrowserCdp(args.tabId, args.method, args.params || {});
      return textResult(JSON.stringify(result.result ?? result, null, 2).slice(0, 8000), result);
    },
  });

  const browserAskUser = defineTool({
    name: 'browser_ask_user',
    label: '请求人工处理网页',
    description: 'Explicitly ask the user to handle login, CAPTCHA, 2FA, payment confirmation, or sensitive manual steps in the workbench browser. Highlights the AI status bar without stealing focus, and sends a silent system notification only when Studio is not in the foreground. Never autofill passwords, CAPTCHAs, or payment details yourself.',
    parameters: Type.Object({
      reason: Type.String({ description: 'Short explanation of what the user needs to do (e.g. "请完成账号登录和图形验证码")' }),
      kind: Type.Optional(Type.String({ description: 'login | captcha | payment | confirm | other' })),
      tabId: Type.Optional(Type.String({ description: 'Target tab id (defaults to active AI tab)' })),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const entry = resolveBrowserTab(args.tabId);
      const reason = String(args.reason || '').trim().slice(0, 200) || '需要你处理当前网页（登录、验证或确认）';
      const kind = ['login', 'captcha', 'payment', 'confirm', 'other'].includes(String(args.kind || '').toLowerCase())
        ? String(args.kind).toLowerCase()
        : 'other';
      setBrowserTabAttention(entry.id, {
        state: 'needs_you',
        needsYou: reason,
        label: reason,
        action: 'ask_user',
      });
      let notified = false;
      try {
        const { notifyBrowserAttention } = require('../notifications/index.cjs');
        const delivery = notifyBrowserAttention({
          tabId: entry.id,
          title: entry.title ? `AI 浏览器需要你处理 · ${entry.title}` : 'AI 浏览器需要你处理',
          body: reason,
          kind: 'needs_you',
        });
        notified = Boolean(delivery?.shown);
      } catch {
        // Notifications domain optional in isolated unit tests.
      }
      return textResult(
        `已将标签 ${entry.id}（${entry.title || entry.url}）标记为「需要你处理」：${reason}。请暂停等待用户完成操作并告知后再继续。`,
        { ok: true, tabId: entry.id, url: entry.url, state: 'needs_you', kind, reason, notified },
      );
    },
  });

  const browserExternal = defineTool({
    name: 'browser_external',
    description: 'List, attach, drive, or detach a user-launched Chrome with remote debugging. Requires CDP + external Chrome settings. Never the default path.',
    parameters: Type.Object({
      action: Type.String({ description: 'list | attach | sessions | navigate | evaluate | cdp | detach' }),
      targetId: Type.Optional(Type.String({ description: 'Chrome target id for attach' })),
      sessionId: Type.Optional(Type.String({ description: 'Attached external session id' })),
      url: Type.Optional(Type.String()),
      expression: Type.Optional(Type.String()),
      method: Type.Optional(Type.String({ description: 'CDP method when action is cdp' })),
      params: Type.Optional(Type.Object({}, { additionalProperties: true })),
    }),
    async execute(args) {
      ensureAgentBrowser();
      const action = String(args.action || 'list').toLowerCase();
      if (action === 'list') {
        const result = await listExternalChromeTargets();
        const lines = (result.targets || []).map((row) => `${row.id}  ${row.title || ''}  ${row.url || ''}`).join('\n') || '没有可连接的 page 目标';
        return textResult(`${result.warning || ''}\n${lines}`.trim(), result);
      }
      if (action === 'sessions') {
        const sessions = listExternalChromeSessions();
        const lines = sessions.map((row) => `${row.sessionId}  ${row.title || ''}  ${row.url || ''}`).join('\n') || '没有外接会话';
        return textResult(lines, { sessions });
      }
      if (action === 'attach') {
        if (!args.targetId) throw new Error('attach 需要 targetId（先 list）');
        const result = await attachExternalChromeTarget(args.targetId);
        return textResult(`已连接 ${result.session?.sessionId || ''}`, result);
      }
      if (action === 'detach') {
        const result = detachExternalChrome(args.sessionId);
        return textResult('已断开外接会话', result);
      }
      if (action === 'navigate') {
        if (!args.sessionId) throw new Error('navigate 需要 sessionId');
        if (!args.url) throw new Error('navigate 需要 url');
        const result = await navigateExternalChrome(args.sessionId, args.url);
        return textResult(`已导航 ${args.url}`, result);
      }
      if (action === 'evaluate') {
        if (!args.sessionId) throw new Error('evaluate 需要 sessionId');
        const result = await evaluateExternalChrome(args.sessionId, args.expression);
        return textResult(String(result.preview || ''), result);
      }
      if (action === 'cdp') {
        if (!args.sessionId) throw new Error('cdp 需要 sessionId');
        if (!args.method) throw new Error('cdp 需要 method');
        const result = await sendExternalChromeCdp(args.sessionId, args.method, args.params || {});
        return textResult(JSON.stringify(result.result ?? result, null, 2).slice(0, 8000), result);
      }
      throw new Error(`不支持的 action：${args.action}`);
    },
  });

  return defineExtension({
    name: 'studio-browser-tools',
    tools: [
      browserTabs,
      browserOpen,
      browserNavigate,
      browserSnapshot,
      browserDiscoverFields,
      browserExtract,
      browserExtractPages,
      browserScreenshot,
      browserInspect,
      browserClick,
      browserHover,
      browserType,
      browserPress,
      browserDrag,
      browserScroll,
      browserWait,
      browserSelect,
      browserBatch,
      browserViewport,
      browserAskUser,
      browserConsole,
      browserNetwork,
      browserDialog,
      browserDownload,
      browserHighlight,
      browserEvaluate,
      browserCdp,
      browserExternal,
    ],
    sections: [
      // Controlled by Settings → 浏览器 →「向 Agent 说明打开规则」.
      durable.section('studio-browser-open', () => {
        const preferences = getBrowserPreferences();
        if (preferences.linkOpenInstructAgent === false) return '';
        return browserPreferenceInstructions(preferences);
      }),
    ],
    hooks: [
      durable.hook(durable.ToolTask, {
        async beforeTool(call, api) {
          const name = String(call?.name || '');
          if (name.startsWith('browser_')) {
            let ownerKey = '';
            try {
              ownerKey = require('../../services/tool-window/index.cjs').browserConversationOwner(api?.conversationId, temporary)?.key || '';
            } catch {
              // Conversation owner lookup is optional in unit tests.
            }
            beginBrowserSession(api?.conversationId || 'default', { ownerKey });
            return;
          }
          if (name !== 'bash') return;
          const command = String(call.arguments?.command || '');
          // Controlled by Settings → 浏览器 →「拦截外部打开」(+ open targets).
          if (!shouldBlockSystemBrowserOpen(command)) return;
          return {
            block: systemBrowserOpenBlockMessage(command),
          };
        },
      }),
      durable.hook(durable.GenerationTask, {
        async afterRun(_run, api) {
          endBrowserSession(api?.conversationId || 'default');
          return undefined;
        },
      }),
    ],
  });
}

module.exports = {
  createBrowserTools,
};
