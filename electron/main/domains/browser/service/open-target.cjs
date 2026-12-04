/**
 * Resolve Agent/browser open targets and keep ordinary previews in the
 * workbench when the user prefers it over the system browser.
 *
 * Preferences apply to *all* matching links:
 * - webLinkOpenTarget  → http(s) links
 * - localLinkOpenTarget → localhost / loopback / file:// / local paths
 */
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { getBrowserPreferences } = require('./settings.cjs');

function stripQuotes(value) {
  return String(value || '').trim().replace(/^['"]|['"]$/g, '');
}

function looksLikeHtmlPath(value) {
  const text = stripQuotes(value);
  if (!text) return false;
  try {
    if (/^file:/i.test(text)) {
      const filePath = decodeURIComponent(new URL(text).pathname || '');
      return /\.html?$/i.test(filePath);
    }
  } catch {
    // Fall through.
  }
  return /\.html?$/i.test(text.split(/[?#]/)[0] || '');
}

function isLoopbackOrLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost'
    || host === '127.0.0.1'
    || host === '::1'
    || host.endsWith('.localhost');
}

function classifyOpenTarget(value) {
  const text = stripQuotes(value);
  if (!text) return 'none';
  if (text === 'about:blank') return 'web';
  try {
    if (/^https?:\/\//i.test(text)) {
      const parsed = new URL(text);
      return isLoopbackOrLocalHost(parsed.hostname) ? 'local' : 'web';
    }
    if (/^file:/i.test(text)) return 'local';
  } catch {
    // Fall through to path heuristics.
  }
  // Absolute / relative filesystem paths and bare localhost hosts.
  if (text.startsWith('/') || text.startsWith('~') || /^[A-Za-z]:[\\/]/.test(text) || text.startsWith('.')) {
    return 'local';
  }
  if (/^localhost(?::\d+)?(?:[/?#].*)?$/i.test(text) || /^127\.0\.0\.1(?::\d+)?(?:[/?#].*)?$/i.test(text)) {
    return 'local';
  }
  if (/^https?:\/\//i.test(text)) return 'web';
  return 'none';
}

/**
 * Turn a browser_open argument into a loadable URL.
 * Accepts http(s), about:blank, file:// HTML, or an absolute/relative HTML path.
 */
function resolveBrowserOpenUrl(input, cwd) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('url 不能为空');
  if (raw === 'about:blank' || /^https?:\/\//i.test(raw)) return raw;

  if (/^file:/i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error('本地文件 URL 无效');
    }
    if (parsed.protocol !== 'file:') throw new Error('只支持 file:// 本地 HTML');
    const filePath = decodeURIComponent(parsed.pathname || '');
    if (!/\.html?$/i.test(filePath)) {
      throw new Error('工作台浏览器的本地文件预览只支持 .html / .htm');
    }
    return parsed.href;
  }

  const candidate = stripQuotes(raw);
  if (/\.html?$/i.test(candidate.split(/[?#]/)[0] || '')) {
    const absolute = path.isAbsolute(candidate)
      ? path.normalize(candidate)
      : path.resolve(String(cwd || process.cwd()), candidate);
    if (!/\.html?$/i.test(absolute)) {
      throw new Error('工作台浏览器的本地文件预览只支持 .html / .htm');
    }
    return pathToFileURL(absolute).href;
  }

  // Bare localhost hosts typed without a scheme.
  if (/^localhost(?::\d+)?(?:[/?#].*)?$/i.test(candidate)
    || /^127\.0\.0\.1(?::\d+)?(?:[/?#].*)?$/i.test(candidate)
    || (
      /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/i.test(candidate)
      // Do not treat bare filenames like notes.md / report.pdf as hostnames.
      && !/\.(html?|md|markdown|pdf|png|jpe?g|gif|webp|svg|css|js|mjs|cjs|ts|tsx|jsx|json|txt|csv|xlsx?|docx?|pptx?|zip|tgz|gz|wasm|map)$/i.test(
        candidate.split(/[/?#:]/)[0] || '',
      )
    )) {
    return `http://${candidate}`;
  }

  throw new Error('请提供 http(s) 链接、about:blank，或本地 HTML 文件路径');
}

/**
 * Detect shell commands that open a link/file in the OS browser (or via
 * Playwright) instead of Studio's workbench / in-app preview.
 */
function isSystemBrowserOpenCommand(command) {
  const text = String(command || '').trim();
  if (!text) return false;

  const hasOpenHelper = /(?:^|[;&|\n\r(`])\s*(?:open|xdg-open|gio\s+open|start)\b/i.test(text);
  const hasBrowserApp = /\b(?:google\s*chrome|chromium|microsoft\s*edge|safari|firefox|brave)\b/i.test(text);
  const hasAutomation = /\b(?:playwright|puppeteer|chromedriver)\b/i.test(text);

  if (!hasOpenHelper && !hasBrowserApp && !hasAutomation) return false;

  // Any http(s) / file / localhost / local path argument.
  if (/https?:\/\//i.test(text) || /file:\/\//i.test(text)) return true;
  if (/\blocalhost\b/i.test(text) || /\b127\.0\.0\.1\b/i.test(text)) return true;
  if (looksLikeHtmlPath(text)) return true;
  // `open /abs/path` or `open ./rel` — treat as local open via OS.
  if (hasOpenHelper && /(?:^|\s)(?:~\/|\/|\.\/|\.\.\/|[A-Za-z]:[\\/])\S+/.test(text)) return true;
  // Browser app launched with a path-like arg.
  if (hasBrowserApp && /(?:^|\s)(?:~\/|\/|\.\/|\.\.\/|[A-Za-z]:[\\/])\S+/.test(text)) return true;
  return false;
}

function preferWorkbenchForKind(kind, preferences = getBrowserPreferences()) {
  if (kind === 'web') {
    return String(preferences?.webLinkOpenTarget || 'workbench') !== 'system';
  }
  if (kind === 'local') {
    return String(preferences?.localLinkOpenTarget || 'workbench') !== 'system';
  }
  return true;
}

function preferWorkbenchForLocalHtml(preferences = getBrowserPreferences()) {
  return preferWorkbenchForKind('local', preferences);
}

function preferWorkbenchForWeb(preferences = getBrowserPreferences()) {
  return preferWorkbenchForKind('web', preferences);
}

/**
 * Single decision for where a URL/path should open.
 * target is always `workbench` or `system` (never a third UI mode).
 */
function resolveOpenDestination(value, preferences = getBrowserPreferences()) {
  const kind = classifyOpenTarget(value);
  if (kind === 'none') {
    return { kind: 'none', target: 'workbench' };
  }
  const workbench = preferWorkbenchForKind(kind, preferences);
  return { kind, target: workbench ? 'workbench' : 'system' };
}

/** Pages the workbench browser can load (vs in-app file preview). */
function isWorkbenchBrowsableTarget(value) {
  const text = stripQuotes(value);
  if (!text) return false;
  if (text === 'about:blank' || /^https?:\/\//i.test(text)) return true;
  if (/^file:/i.test(text) || looksLikeHtmlPath(text)) return true;
  if (/^localhost(?::\d+)?(?:[/?#].*)?$/i.test(text) || /^127\.0\.0\.1(?::\d+)?(?:[/?#].*)?$/i.test(text)) {
    return true;
  }
  return false;
}

/**
 * Whether a bash open command should be blocked under current preferences.
 */
function shouldBlockSystemBrowserOpen(command, preferences = getBrowserPreferences()) {
  // Master enforcement switch from Settings → 浏览器.
  if (preferences && preferences.linkOpenBlockExternal === false) return false;
  if (!isSystemBrowserOpenCommand(command)) return false;
  const text = String(command || '');

  // Classify by the strongest signal in the command.
  let kind = 'none';
  if (/https?:\/\//i.test(text)) {
    try {
      const match = text.match(/https?:\/\/[^\s'"]+/i);
      if (match) kind = classifyOpenTarget(match[0]);
    } catch {
      kind = 'web';
    }
  } else if (/file:\/\//i.test(text) || looksLikeHtmlPath(text) || /\blocalhost\b/i.test(text) || /\b127\.0\.0\.1\b/i.test(text)) {
    kind = 'local';
  } else if (/(?:^|\s)(?:~\/|\/|\.\/|\.\.\/|[A-Za-z]:[\\/])\S+/.test(text)) {
    kind = 'local';
  } else {
    // Browser app with no clear target — still respect web preference.
    kind = 'web';
  }

  return preferWorkbenchForKind(kind, preferences);
}

function systemBrowserOpenBlockMessage(command, preferences = getBrowserPreferences()) {
  const web = preferWorkbenchForWeb(preferences) ? '工作台浏览器' : '系统浏览器';
  const local = preferWorkbenchForLocalHtml(preferences) ? '应用内（浏览器或预览）' : '系统默认应用';
  return [
    '已拦截：设置 → 浏览器 中「拦截外部打开」已开启，且打开位置要求在 Studio 内。',
    `网页链接：${web}；本地链接：${local}。`,
    '请优先使用工作台内置浏览器（browser_open / browser_snapshot / browser_discover_fields / browser_extract / browser_extract_pages / browser_click / browser_hover / browser_type / browser_press / browser_viewport / browser_console / browser_network / browser_screenshot），其他本地文件用应用内预览。不要 bash open / Playwright / 用终端启动系统 Chrome。',
    '已配置的 MCP（例如 Chrome DevTools MCP）仅在工作台浏览器无法覆盖的深度调试场景作为备选，常规预览、交互操控与验收一律优先工作台 browser_*。',
    '若需要系统打开：到设置 → 浏览器，关闭「拦截外部打开」，或把对应「打开位置」改为系统。',
    command ? `原命令：${String(command).slice(0, 240)}` : '',
  ].filter(Boolean).join('\n');
}

function browserPreferenceInstructions(preferences = getBrowserPreferences()) {
  if (preferences && preferences.linkOpenInstructAgent === false) {
    return '';
  }
  const web = preferWorkbenchForWeb(preferences) ? 'workbench' : 'system';
  const local = preferWorkbenchForLocalHtml(preferences) ? 'workbench' : 'system';
  const agentControl = preferences?.agentControlEnabled !== false;
  const lines = [
    'Link opening and browser automation follow Studio settings (Settings → Browser):',
    `- http(s) web links → ${web === 'workbench' ? 'browser_open in the right-side workbench browser' : 'system browser (settings: system)'}`,
    `- local links (localhost, file://, any local path) → ${local === 'workbench' ? 'open inside Studio (browser for browsable pages; in-app preview for other files)' : 'system default app / system browser (settings: system)'}`,
  ];
  if (agentControl && (web === 'workbench' || local === 'workbench')) {
    lines.push(
      'PRIORITY: Always use the built-in Studio workbench browser tools (browser_open, browser_navigate, browser_snapshot, browser_discover_fields, browser_extract, browser_extract_pages, browser_inspect, browser_click, browser_hover, browser_type, browser_press, browser_drag, browser_scroll, browser_select, browser_batch, browser_wait, browser_viewport, browser_console, browser_network, browser_screenshot) as the PRIMARY default for web browsing, website design/motion cloning, UI verification, form interaction, keyboard/viewport testing, and console/network inspection in the conversation’s background browser workspace. The user opens the live tab when they want to watch or take over.',
    );
    lines.push(
      'SPEED, DOM-FIRST & BATCHING: browser_open, browser_navigate, browser_click, browser_type, browser_select, browser_scroll, and browser_batch ALREADY return an updated compact DOM outline (or unified diff) with stable [eN] refs — act directly on those refs. For multi-step UI sequences (e.g. click + type + select + submit), prefer browser_batch(steps=[...]) or browser_type(fields=[...]) in ONE call instead of chaining round-trips. Use browser_snapshot(interactiveOnly=true) for compact clickable control trees and browser_wait(networkIdle=true) after async actions. Do NOT call browser_screenshot to read text or verify routine clicks/forms; reserve browser_screenshot (with fullPage=true when full vertical layout is needed) strictly for visual layout/theme/chart verification.',
      'For Chromium accessibility and iframe content, use browser_snapshot(mode="ax"). To focus on an iframe, pass its AX frameRef to a new AX snapshot, then click refs inside that frame. Cross-origin iframe reads and clicks require explicit permissions for the iframe origin in Studio browser settings.',
      'When the table or header names are unknown, call browser_discover_fields first. Inspect all candidates and retain the chosen candidateId when extracting. For orders, tables, or cards when field constraints are known, prefer browser_extract. Pass a unique scope and exact headers or row-relative selectors. Preserve the returned source coordinates and report field issues. Follow nextOffset for more rows in the current page. For an iframe, obtain a frameRef with browser_snapshot(mode="ax") first.',
      'For authorized order collection, pass the discovered extractArgs and exact string order field to browser_extract_pages. Use next or load_more with a unique nextSelector, or infinite_scroll with the document viewport or a unique scrollSelector. Set virtualized=true only for a table with recycled rows. Use readiness and end markers when available. Unconfirmed input, ambiguity or a batch without new orders ends the run. Review the evidence without repeating the action.',
    );
    lines.push(
      'WEBSITE DESIGN & MOTION EXTRACTION: When recreating or analyzing a website\'s styling, layout, animations, hover/click transitions, or scroll effects, call browser_inspect BEFORE taking extra screenshots: mode="tokens" extracts design tokens (CSS variables, normalized oklch/oklab colors, typography, spacing grid, shadows, radii, breakpoints, button/input fingerprints, SVG inventory), mode="element" reads box model + computed styles + matched cross-origin CSS rules & @keyframes for a ref, mode="motion" captures durations/easings (with spring classification), @keyframes, automatic interactiveDeltas hover transitions, and targeted hoverRef/focusRef/clickRef CSS diffs, and mode="scroll" probes sticky/fixed/parallax/reveal choreography across the page. For light/dark checks, use browser_viewport(colorScheme="light"|"dark"|"reset").',
    );
    lines.push(
      'Do NOT switch to external browser MCP tools (such as Chrome DevTools MCP) when Studio workbench browser_* tools can complete the task; treat external MCP browser tools strictly as a secondary fallback only for capabilities unavailable in the workbench browser (e.g. CPU/memory performance traces or attaching to an external Chrome session).',
    );
  } else {
    lines.push('MCP tools (including a configured Chrome DevTools MCP) remain separate from bash open; follow the Studio settings above.');
  }
  if (preferences?.linkOpenBlockExternal !== false && (web === 'workbench' || local === 'workbench')) {
    lines.push('Do not use bash open/xdg-open, Playwright, Puppeteer, or launching system Chrome via the shell when the matching open-target preference is workbench. Changing settings is the only way to allow those shell opens.');
  } else if (preferences?.linkOpenBlockExternal === false) {
    lines.push('External open blocking is disabled in settings; still follow the open-target preferences above.');
  }
  lines.push('browser_open accepts http(s), about:blank, file:// pages, or a local page path the workbench browser can load.');
  return lines.join(' ');
}

module.exports = {
  browserPreferenceInstructions,
  classifyOpenTarget,
  isLoopbackOrLocalHost,
  isSystemBrowserOpenCommand,
  isWorkbenchBrowsableTarget,
  looksLikeHtmlPath,
  preferWorkbenchForKind,
  preferWorkbenchForLocalHtml,
  preferWorkbenchForWeb,
  resolveBrowserOpenUrl,
  resolveOpenDestination,
  shouldBlockSystemBrowserOpen,
  systemBrowserOpenBlockMessage,
};
