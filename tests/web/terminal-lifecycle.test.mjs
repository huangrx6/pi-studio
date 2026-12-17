import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { formatShortcut } from '../../web/src/shared/lib/shortcuts.ts';
import { shortenHomePath } from '../../web/src/shared/lib/workspace-path.ts';
import { restoreTerminalReplay } from '../../web/src/features/terminal/terminal-replay.ts';
import {
  CommandTracker,
  adjacentCommand,
  commandFailed,
  parseOsc133,
} from '../../web/src/features/terminal/terminal-commands.ts';
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  needsPasteConfirm,
  parseTerminalLink,
  shellQuotePath,
  stepTerminalFontSize,
  terminalKeyIntent,
  terminalTabTitle,
} from '../../web/src/features/terminal/terminal-actions.ts';

const replay = data => ({ cols: 80, rows: 24, steps: [{ type: 'data', data }], truncated: false });

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

// Execute the actual component with controlled IPC, xterm and browser lifetimes.
// PTY process ownership remains covered by tests/electron/terminal-sessions.
function harness(platform = 'darwin') {
  let cursor = 0, deps, effect, cleanup, dirty = false, tree, frameId = 0;
  const slots = [], frames = new Map(), listeners = new Map(), events = new Set();
  const creates = [], resizes = [], writes = [], terms = [], fits = [], observers = [], fonts = [];
  const hostListeners = new Map();
  const host = {
    isConnected: true, clientWidth: 600, clientHeight: 400, contains: target => target === host,
    addEventListener(type, fn) { const set = hostListeners.get(type) ?? new Set(); set.add(fn); hostListeners.set(type, set); },
    removeEventListener(type, fn) { hostListeners.get(type)?.delete(fn); },
  };
  const document = {
    hidden: false, documentElement: {}, hasFocus: () => true,
    fonts: { load() { const pending = deferred(); fonts.push(pending); return pending.promise; } },
    addEventListener(type, fn) { const set = listeners.get(type) ?? new Set(); set.add(fn); listeners.set(type, set); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
  };
  const sameDeps = (left, right) => Array.isArray(right) && Array.isArray(left)
    && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  // 组件里不止一个 effect：按 hook 序号分别保存依赖与清理函数，渲染后统一调度。
  const cleanups = new Map();
  const dirtyEffects = new Set();
  const react = {
    useState(initial) {
      const index = cursor++; if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { const next = typeof value === 'function' ? value(slots[index]) : value; if (!Object.is(next, slots[index])) dirty = true; slots[index] = next; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useImperativeHandle(ref, create, dependencies) {
      react.useEffect(() => {
        if (!ref) return;
        ref.current = create();
        return () => { ref.current = null; };
      }, [...dependencies, ref]);
    },
    useCallback(fn, nextDeps) {
      const index = cursor++; const slot = slots[index];
      if (slot && sameDeps(slot.deps, nextDeps)) return slot.fn;
      slots[index] = { fn, deps: nextDeps }; return fn;
    },
    useMemo(factory, nextDeps) {
      const index = cursor++; const slot = slots[index];
      if (slot && sameDeps(slot.deps, nextDeps)) return slot.value;
      const value = factory(); slots[index] = { value, deps: nextDeps }; return value;
    },
    useEffect(next, nextDeps) {
      const index = cursor++; const slot = slots[index];
      if (slot && sameDeps(slot.deps, nextDeps)) return;
      slots[index] = { deps: nextDeps }; dirtyEffects.add(index);
      effects.set(index, next);
    },
  };
  const effects = new Map();
  class Terminal {
    constructor(options) { this.options = options; this.cols = 80; this.rows = 24; this.output = []; this.focuses = 0; this.refreshes = 0; this.unicode = {}; this.selection = ''; terms.push(this);
      this.buffer = { active: { baseY: 0, cursorY: 0, viewportY: 0 } };
      this.parser = { registerOscHandler: (ident, handler) => { this.oscHandler = handler; return { dispose: () => { this.oscDisposed = true; } }; } };
    }
    registerLinkProvider(provider) { this.linkProvider = provider; return { dispose: () => { this.linkProviderDisposed = true; } }; }
    hasSelection() { return this.selection.length > 0; }
    getSelection() { return this.selection; }
    selectAll() { this.selectAllCalls = (this.selectAllCalls ?? 0) + 1; }
    clear() { this.clearCalls = (this.clearCalls ?? 0) + 1; }
    scrollToBottom() { this.scrollCalls = (this.scrollCalls ?? 0) + 1; }
    touch() { this.touchCalls = (this.touchCalls ?? 0) + 1; }
    onSelectionChange() { return { dispose() {} }; }
    onTitleChange(handler) { this.titleHandler = handler; return { dispose: () => { this.titleDisposed = true; } }; }
    registerMarker() { return { line: 0, dispose() {} }; }
    registerDecoration() { return undefined; }
    loadAddon(fit) { fit.term = this; }
    open() {}
    write(data, callback) { assert.equal(this.disposed, undefined); if (data) { this.output.push(data); (this.writeSizes ??= []).push([this.cols, this.rows]); } if (this.holdWrites && callback) (this.callbacks ??= []).push(callback); else callback?.(); }
    resize(cols, rows) { this.cols = cols; this.rows = rows; }
    reset() { this.output = []; }
    refresh() { assert.equal(this.disposed, undefined); this.refreshes++; }
    focus() { this.focuses++; }
    blur() { this.blurs = (this.blurs ?? 0) + 1; }
    onData(fn) { this.input = fn; return { dispose: () => { this.inputDisposed = true; } }; }
    onBell(fn) { this.bellHandler = fn; return { dispose: () => { this.bellDisposed = true; } }; }
    attachCustomKeyEventHandler(fn) { this.customKeyHandler = fn; }
    dispose() { this.disposed = true; }
  }
  class SearchAddon {
    findNext(query) { this.lastQuery = query; }
    findPrevious(query) { this.lastQuery = query; }
    clearDecorations() { this.cleared = true; }
    onDidChangeResults(handler) { this.resultsHandler = handler; return { dispose: () => { this.resultsDisposed = true; } }; }
  }
  class Unicode11Addon {}
  class WebLinksAddon { constructor(handler) { this.handler = handler; } }
  class SerializeAddon { serialize() { return 'serialized output'; } }
  class WebglAddon { constructor() { this.disposed = false; } onContextLoss(handler) { this.contextLoss = handler; } dispose() { this.disposed = true; } }
  class SearchResults { dispose() { this.disposed = true; } }
  class FitAddon {
    constructor() { this.calls = 0; fits.push(this); }
    fit() { this.calls++; this.term.cols = Math.floor(host.clientWidth / 10); this.term.rows = Math.floor(host.clientHeight / 20); }
  }
  class Observer {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  const api = {
    platform,
    terminalCreate(payload) { const pending = deferred(); creates.push({ ...pending, payload }); return pending.promise; },
    terminalResize(...args) { resizes.push(args); return Promise.resolve(); },
    terminalWrite(...args) { writes.push(args); },
    terminalClose() { assert.fail('renderer mounts must never kill a user PTY'); },
    onTerminalEvent(fn) { events.add(fn); return () => events.delete(fn); },
  };
  const jsx = (type, props) => ({ type, props });
  const module = { exports: {} };
  const source = fs.readFileSync(new URL('../../web/src/features/terminal/TerminalPanel.tsx', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, {
    module, exports: module.exports, document, window: { piApi: api }, Promise,
    // 组合键判定按平台决定主修饰键：平台来自 piApi，不再依赖 navigator.platform。
    navigator: { platform: 'MacIntel', userAgent: 'Macintosh' },
    ResizeObserver: Observer, MutationObserver: Observer,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; }, cancelAnimationFrame(id) { frames.delete(id); },
    require(name) {
      if (name === 'react') return react;
      if (name === 'react-dom') return { createPortal: (node) => node };
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === '@xterm/xterm') return { Terminal };
      if (name === '@xterm/addon-fit') return { FitAddon };
      if (name === '@xterm/addon-search') return { SearchAddon };
      if (name === '@xterm/addon-unicode11') return { Unicode11Addon };
      if (name === '@xterm/addon-web-links') return { WebLinksAddon };
      if (name === '@xterm/addon-webgl') return { WebglAddon };
      if (name === '@xterm/addon-serialize') return { SerializeAddon };
      if (name.endsWith('/terminal-commands')) {
        return { CommandTracker, adjacentCommand, commandFailed, parseOsc133 };
      }
      if (name.endsWith('/terminal-themes')) {
        return {
          STUDIO_TERMINAL_THEME: 'studio',
          isBuiltinTerminalTheme: () => false,
          isTerminalTheme: () => false,
          customThemeCssVariables: () => ({}),
          normalizeHexColor: () => '',
          studioTerminalTheme: () => ({}),
          terminalTheme: () => null,
          composeTerminalColors: ({ theme, baseTheme, baseMinimumContrast = 1 }) => ({
            theme: theme ?? baseTheme,
            minimumContrastRatio: baseMinimumContrast,
            foregroundAdjusted: false,
          }),
        };
      }
      if (name.endsWith('/target-router')) {
        return {
          registerDictationTarget: () => () => {},
        };
      }
      if (name.endsWith('/terminal-actions')) {
        return {
          MAX_TERMINAL_FONT_SIZE, MIN_TERMINAL_FONT_SIZE,
          needsPasteConfirm, parseTerminalLink, shellQuotePath, stepTerminalFontSize, terminalKeyIntent, terminalTabTitle,
        };
      }
      if (name.endsWith('/ActionMenu')) return { ActionMenu: () => null };
      if (name.endsWith('/shortcuts')) return {
        formatShortcut: combo => formatShortcut(combo, platform === 'darwin'),
        resolvePlatform: () => platform === 'darwin' ? 'mac' : 'other',
      };
      if (name.endsWith('error-text')) return { errorText: error => error.message };
      if (name.endsWith('workspace-path')) return { shortenHomePath };
      if (name.endsWith('terminal-replay')) return { restoreTerminalReplay };
      return {};
    },
  });
  const nodes = (node) => !node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
  let props = {
    id: 'a', cwd: '/workspace/a',
    appearance: { fontSize: 12, fontFamily: '', lineHeight: 1.25, cursorStyle: 'bar', themeId: 'studio' },
    onFontSizeChange() {}, onNewTerminal() {},
  };
  function render(next) {
    props = { ...props, ...next };
    do {
      dirty = false; cursor = 0; tree = module.exports.TerminalPanel(props);
      nodes(tree).find(node => node.props?.className === 'terminal-host').props.ref.current = host;
      for (const index of [...dirtyEffects].sort((left, right) => left - right)) {
        dirtyEffects.delete(index);
        cleanups.get(index)?.();
        cleanups.set(index, effects.get(index)?.() ?? undefined);
      }
    } while (dirty);
  }
  render();
  return {
    creates, resizes, writes, terms, fits, observers, fonts, document, host, frames, events, render,
    emit(event) { for (const fn of events) fn(event); },
    browser(type, event = { target: {} }) { for (const fn of [...(listeners.get(type) ?? [])]) fn(event); },
    tick() { const next = [...frames.values()]; frames.clear(); next.forEach(fn => fn()); },
    button(label) { return nodes(tree).find(node => node.type === 'button' && node.props['aria-label'] === label); },
    text() { return JSON.stringify(tree); },
    pressKey(event) {
      const full = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(hostListeners.get('keydown') ?? [])]) fn(full);
    },
    unmount() { for (const [index] of cleanups) { cleanups.get(index)?.(); cleanups.delete(index); } },
    listenerCount() { return [...listeners.values()].reduce((sum, set) => sum + set.size, 0); },
    resolve(index = 0, extra = {}) { creates[index].resolve({ id: creates[index].payload.id, cwd: '/workspace/a', shell: 'zsh', status: 'running', sequence: 0, ...extra }); },
  };
}

test('workbench can refocus the current terminal without recreating the session', async () => {
  const h = harness();
  h.resolve(); await settle(); h.render();
  const focusRef = { current: null };
  h.render({ focusRef });
  const term = h.terms[0];
  const before = term.focuses;
  focusRef.current();
  assert.equal(term.focuses, before + 1);
  assert.equal(h.creates.length, 1);
  h.render({ focusRef: undefined });
  assert.equal(focusRef.current, null);
  h.render({ focusRef });
  h.unmount();
  assert.equal(focusRef.current, null);
});

test('creation waits before resizing, then synchronizes latest dimensions without repeated IPC', async () => {
  const h = harness(); assert.match(h.text(), /连接中/); assert.equal(h.resizes.length, 0);
  h.host.clientWidth = 900; h.observers[0].callback(); h.tick();
  assert.equal(h.resizes.length, 0);
  h.resolve(); await settle(); h.render(); h.tick();
  assert.deepEqual(h.resizes, [['a', 90, 20]]); assert.match(h.text(), /运行中/);
  h.observers[0].callback(); h.tick(); assert.equal(h.resizes.length, 1);
});

test('large bracketed pastes reach the PTY in order with complete Unicode characters in every write', async () => {
  const h = harness();
  h.resolve(); await settle();
  const limit = 64 * 1024;
  const start = '\x1b[200~';
  const data = start + 'a'.repeat(limit - start.length - 1) + '🙂' + 'b'.repeat(limit) + '\x1b[201~';
  h.terms[0].input(data);
  const chunks = h.writes.map(([id, chunk]) => {
    assert.equal(id, 'a');
    assert.ok(chunk.length <= limit && chunk.isWellFormed());
    return chunk;
  });
  assert.equal(chunks.join(''), data);
  h.unmount();
});

test('a newly created terminal restores its initial PTY dimensions before draining in-flight output', async () => {
  const h = harness(); const initial = h.creates[0].payload;
  h.host.clientWidth = 1000; h.observers[0].callback(); h.tick();
  assert.equal(h.terms[0].cols, 100); assert.equal(h.resizes.length, 0);
  h.emit({ id: 'a', type: 'data', sequence: 1, data: 'output at initial PTY width' });
  h.resolve(0, { createdNow: true, replay: { cols: initial.cols, rows: initial.rows, steps: [], truncated: false } });
  await settle();
  assert.deepEqual(h.terms[0].writeSizes, [[initial.cols, initial.rows]]);
  h.tick(); assert.equal(h.terms[0].cols, 100); assert.deepEqual(h.resizes.at(-1), ['a', 100, 20]);
  h.unmount();
});

test('snapshot and pending/live output preserve order and ignore other terminals and replay duplicates', async () => {
  const h = harness();
  h.emit({ id: 'a', type: 'data', sequence: 1, data: 'old' });
  h.emit({ id: 'b', type: 'data', sequence: 99, data: 'other' });
  h.emit({ id: 'a', type: 'data', sequence: 2, data: 'new' });
  h.emit({ id: 'a', type: 'exit', status: 'exited', exitCode: 7 });
  h.resolve(0, { sequence: 1, replay: replay('snapshot') }); await settle(); h.render();
  h.emit({ id: 'a', type: 'data', sequence: 2, data: 'duplicate' });
  assert.deepEqual(h.terms[0].output, ['snapshot', 'new']); assert.match(h.text(), /已退出 · 7/);
});

test('hidden windows defer appearance and fits but keep output; visible recovery does not steal focus', async () => {
  const h = harness(); h.document.hidden = true; h.browser('visibilitychange');
  h.observers[0].callback(); h.observers[1].callback(); h.fonts[0].resolve(); await settle();
  const fitCalls = h.fits[0].calls;
  h.resolve(); await settle(); h.emit({ id: 'a', type: 'data', sequence: 1, data: 'hidden output' });
  assert.equal(h.frames.size, 0); assert.equal(h.terms[0].refreshes, 0); assert.equal(h.terms[0].focuses, 0);
  assert.deepEqual(h.terms[0].output, ['hidden output']);
  h.document.hidden = false; h.browser('visibilitychange'); h.tick();
  assert.equal(h.fits[0].calls, fitCalls + 1); assert.equal(h.terms[0].refreshes, 1); assert.equal(h.terms[0].focuses, 0);
});

test('user interaction during attachment prevents late autofocus, untouched opening still focuses', async () => {
  for (const type of ['focusin', 'pointerdown', 'keydown']) {
    const h = harness(); h.browser(type); h.resolve(); await settle();
    assert.equal(h.terms[0].focuses, 0); h.unmount();
  }
  const h = harness(); h.resolve(); await settle(); assert.equal(h.terms[0].focuses, 1);
});

test('header reconnect clears failure and obsolete requests cannot mutate a replacement terminal', async () => {
  const h = harness(); h.creates[0].reject(new Error('offline')); await settle(); h.render();
  assert.match(h.text(), /offline/);
  h.button('重新连接终端').props.onClick(); h.render(); assert.doesNotMatch(h.text(), /offline/);
  assert.equal(h.terms[0].disposed, true); assert.equal(h.events.size, 1);
  h.render({ id: 'b', cwd: '/workspace/b' });
  h.resolve(1, { replay: replay('late A') }); await settle();
  assert.deepEqual(h.terms[2].output, []); assert.equal(h.terms[1].focuses, 0);
  h.resolve(2, { replay: replay('B') }); await settle(); h.render(); assert.deepEqual(h.terms[2].output, ['B']);
});

for (const platform of ['darwin', 'win32']) {
  test(`terminal search, clear and zoom use the primary shortcut on ${platform}`, async () => {
    const h = harness(platform); h.resolve(); await settle(); h.render();
    const shortcut = key => h.pressKey({ key, metaKey: platform === 'darwin', ctrlKey: platform === 'win32', altKey: false, shiftKey: false, isComposing: false });
    const changed = [];
    h.render({ onFontSizeChange: (size) => changed.push(size) });
    shortcut('f');
    h.render();
    assert.match(h.text(), /搜索终端输出/);
    shortcut('=');
    assert.deepEqual(changed, [13]);
    shortcut('k');
    assert.equal(h.terms[0].clearCalls, 1);
    shortcut('c');
    assert.equal(h.writes.length, 0, 'panel shortcuts never inject PTY input');
    h.unmount();
  });
}

test('unmount releases all renderer resources; late create/font/events cannot write, resize, or kill PTYs', async () => {
  const h = harness(); const lateEvent = [...h.events][0];
  h.observers[0].callback(); assert.equal(h.frames.size, 1);
  h.unmount(); h.resolve(); h.fonts[0].resolve(); await settle();
  lateEvent({ id: 'a', type: 'data', sequence: 1, data: 'late' }); h.terms[0].input('late input');
  assert.equal(h.events.size, 0); assert.equal(h.frames.size, 0); assert.equal(h.listenerCount(), 0);
  assert.ok(h.observers.every(observer => observer.disconnected)); assert.equal(h.terms[0].inputDisposed, true);
  assert.equal(h.terms[0].disposed, true); assert.deepEqual(h.terms[0].output, []);
  assert.equal(h.resizes.length, 0); assert.equal(h.writes.length, 0); assert.equal(h.terms[0].focuses, 0);
});

test('attachment overflow covered by the snapshot keeps the complete remaining event sequence', async () => {
  const h = harness();
  for (let sequence = 1; sequence <= 300; sequence++) h.emit({ id: 'a', type: 'data', sequence, data: String(sequence) });
  h.resolve(0, { sequence: 100, replay: replay('snapshot through 100') }); await settle(); h.render();
  assert.equal(h.terms[0].output[0], 'snapshot through 100');
  assert.deepEqual(h.terms[0].output.slice(1), Array.from({ length: 200 }, (_, index) => String(index + 101)));
  assert.doesNotMatch(h.text(), /同步中断/); h.unmount();
});

test('uncovered attachment overflow offers retry instead of silently dropping ANSI fragments', async () => {
  for (const overflow of ['events', 'chars']) {
    const h = harness();
    if (overflow === 'events') {
      for (let sequence = 1; sequence <= 300; sequence++) h.emit({ id: 'a', type: 'data', sequence, data: String(sequence) });
    } else {
      h.emit({ id: 'a', type: 'data', sequence: 1, data: 'x'.repeat(1_000_001) });
      h.emit({ id: 'a', type: 'data', sequence: 2, data: 'tail' });
    }
    h.resolve(); await settle(); h.render();
    assert.match(h.text(), /同步中断/); assert.deepEqual(h.terms[0].output, []);
    h.terms[0].input('must not enter a corrupted screen');
    assert.equal(h.writes.length, 0); assert.equal(h.terms[0].focuses, 0);
    h.button('重新连接终端').props.onClick(); h.render();
    h.resolve(1, { sequence: 300, replay: replay('latest snapshot') }); await settle(); h.render();
    h.emit({ id: 'a', type: 'data', sequence: 301, data: 'continued' });
    assert.deepEqual(h.terms[1].output, ['latest snapshot', 'continued']);
    assert.doesNotMatch(h.text(), /同步中断/); h.unmount();
  }
});

test('live sequence gap stops parser input and further writes until a fresh connection', async () => {
  const h = harness(); h.resolve(); await settle();
  h.emit({ id: 'a', type: 'data', sequence: 1, data: 'intact' });
  h.emit({ id: 'a', type: 'data', sequence: 3, data: 'missing CSI prefix' }); h.render();
  h.emit({ id: 'a', type: 'data', sequence: 4, data: 'later' }); h.terms[0].input('ignored');
  assert.deepEqual(h.terms[0].output, ['intact']); assert.match(h.text(), /同步中断/);
  assert.equal(h.writes.length, 0); h.unmount();
});

test('observers cannot change geometry during replay and pending output follows fully parsed history', async () => {
  const h = harness(); const term = h.terms[0]; term.holdWrites = true;
  h.resolve(0, { sequence: 2, replay: {
    cols: 36, rows: 39, truncated: true,
    steps: [{ type: 'data', data: 'narrow' }, { type: 'resize', cols: 55, rows: 33 }, { type: 'data', data: 'wide' }],
  } }); await settle();
  assert.equal(term.cols, 36);
  h.host.clientWidth = 1000; h.observers[0].callback(); h.tick();
  assert.equal(term.cols, 36); assert.equal(h.resizes.length, 0);
  h.emit({ id: 'a', type: 'data', sequence: 3, data: 'live' });
  term.callbacks.shift()(); await settle(); assert.equal(term.cols, 55);
  assert.deepEqual(term.output, ['narrow', 'wide']);
  term.callbacks.shift()(); await settle(); h.render();
  assert.deepEqual(term.output, ['narrow', 'wide', 'live']);
  assert.match(h.text(), /较早输出已清理/);
  h.tick(); assert.equal(term.cols, 55);
  term.callbacks.shift()(); assert.equal(term.cols, 100); assert.deepEqual(h.resizes.at(-1), ['a', 100, 20]);
  h.unmount();
});

test('queue overflow during slow replay is detected after the snapshot finishes parsing', async () => {
  const h = harness(); const term = h.terms[0]; term.holdWrites = true;
  h.resolve(0, { sequence: 1, replay: replay('snapshot') }); await settle();
  for (let sequence = 2; sequence <= 300; sequence++) h.emit({ id: 'a', type: 'data', sequence, data: 'late' });
  term.callbacks.shift()(); await settle(); h.render();
  assert.match(h.text(), /同步中断/); assert.deepEqual(term.output, ['snapshot']);
  assert.equal(term.focuses, 0); h.unmount();
});

test('output arriving behind a resize barrier is parsed before the size changes', async () => {
  const h = harness(); h.resolve(); await settle(); h.tick();
  const term = h.terms[0]; term.holdWrites = true;
  const before = h.resizes.length;
  h.host.clientWidth = 1000; h.observers[0].callback(); h.tick();
  h.emit({ id: 'a', type: 'data', sequence: 1, data: 'received before resize' });
  term.callbacks.shift()();
  assert.equal(term.cols, 60); assert.equal(h.resizes.length, before);
  assert.equal(term.callbacks.length, 1, 'a new barrier follows the new data');
  term.callbacks.shift()();
  assert.equal(term.cols, 100); assert.equal(h.resizes.length, before + 1);
  h.unmount();
});

test('inactive background terminal defers xterm writes and flushes once restored', async () => {
  const h = harness();
  h.resolve(); await settle(); h.render();
  const term = h.terms[0];
  h.emit({ id: 'a', type: 'data', sequence: 1, data: 'active-1' });
  assert.deepEqual(term.output, ['active-1']);

  h.render({ active: false });
  h.emit({ id: 'a', type: 'data', sequence: 2, data: 'bg-1' });
  h.emit({ id: 'a', type: 'data', sequence: 3, data: 'bg-2' });
  assert.deepEqual(term.output, ['active-1'], 'background tab must not write to hidden DOM renderer');

  h.render({ active: true });
  h.tick();
  assert.deepEqual(term.output, ['active-1', 'bg-1bg-2']);
  h.unmount();
});

test('inactive background terminal overflowing buffer cleanly resyncs on return instead of erroring', async () => {
  const h = harness();
  h.resolve(); await settle(); h.render();
  h.render({ active: false });
  h.emit({ id: 'a', type: 'data', sequence: 1, data: 'x'.repeat(600_000) });
  h.emit({ id: 'a', type: 'data', sequence: 2, data: 'y'.repeat(600_000) });
  assert.equal(h.terms[0].output.length, 0);

  h.render({ active: true });
  h.tick();
  h.render();
  assert.equal(h.creates.length, 2, 'overflowed background tab reconnects to replay latest snapshot');
  h.resolve(1, { sequence: 2, replay: replay('latest-bounded-replay') });
  await settle(); h.render();
  assert.deepEqual(h.terms[1].output, ['latest-bounded-replay']);
  assert.doesNotMatch(h.text(), /同步中断/);
  h.unmount();
});
