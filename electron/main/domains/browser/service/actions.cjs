/**
 * DOM actions against guest tabs using document-scoped refs from snapshots,
 * enhanced with real-time virtual AI cursor, floating action pills, click
 * ripples, native keyboard/hover input, drag-and-drop, and viewport emulation.
 */

'use strict';

const { readNativeRef, sameNativeDocument, withNativeFrame } = require('./accessibility.cjs');
const { batchFailureCode, createBatchTrace, traceBatchPhase } = require('./action-batch-trace.cjs');
const { ENABLED_TARGET_ACTIONS, validateBatchSteps } = require('./action-batch-validation.cjs');
const {
  NATIVE_TARGET_HELPER,
  fillBrowserFields,
  parseKeyCombo,
  pressBrowserKey,
  typeBrowserRef,
} = require('./action-input.cjs');
const {
  clearBrowserHighlights,
  flashHighlight,
  getElementRect,
  highlightBrowserRef,
  setBrowserOverlayVisible,
  showBrowserCursorAction,
} = require('./action-overlay.cjs');
const {
  DISPATCH_SPEC_CLICK_HELPER,
  clickBrowserRef,
  clickPointerTarget,
  dragBrowserRefs,
  hoverBrowserRef,
} = require('./action-pointer.cjs');
const {
  COMMIT_NATIVE_SELECT_HELPER,
  FIND_REF_HELPER,
  browserActionError,
  browserBatchContext,
  maybeSnapshot,
  runInTab,
  sleep,
  waitBrowserTimeout,
  withAgentInputFlag,
  withTabAction,
} = require('./action-runtime.cjs');
const { selectBrowserRef } = require('./action-select.cjs');
const { beginBatchTimeline } = require('./batch-timeline.cjs');
const { setTabMediaEmulation } = require('./cdp.cjs');
const { requestSetBrowserViewport } = require('./commands.cjs');
const { assertNotPaused, enqueueBrowserAction, setBrowserTabStepProgress } = require('./queue.cjs');
const { assertBrowserEvaluateAllowed } = require('./settings.cjs');
const { assertSiteActionAllowed } = require('./site-policy.cjs');
const {
  documentRevision,
  executeBrowserRefScript,
  resolveBrowserActionTarget,
} = require('./snapshot.cjs');
const { getBrowserTab, getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');
const { getInflightRequestCount } = require('./telemetry.cjs');

const VIEWPORT_PRESETS = Object.freeze({
  desktop: { width: 1440, height: 900, label: '桌面 1440×900' },
  laptop: { width: 1280, height: 800, label: '笔记本 1280×800' },
  tablet: { width: 768, height: 1024, label: '平板 768×1024' },
  mobile: { width: 390, height: 844, label: '手机 390×844' },
});

function resolveViewportSpec(options = {}) {
  if (options.reset === true || String(options.preset || '').toLowerCase() === 'reset') {
    return null;
  }
  const presetKey = String(options.preset || '').trim().toLowerCase();
  if (presetKey && Object.hasOwn(VIEWPORT_PRESETS, presetKey)) {
    return { ...VIEWPORT_PRESETS[presetKey] };
  }
  const width = Number(options.width);
  const height = Number(options.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    throw new Error('请提供 width 和 height（像素），或 preset（desktop/laptop/tablet/mobile/reset）');
  }
  const clampedW = Math.min(2560, Math.max(320, Math.round(width)));
  const clampedH = Math.min(1800, Math.max(320, Math.round(height)));
  return { width: clampedW, height: clampedH, label: `${clampedW}×${clampedH}` };
}

function resolveMediaSpec(options = {}) {
  const media = {};
  let hasMedia = false;
  if (options.colorScheme !== undefined && options.colorScheme !== null) {
    const raw = String(options.colorScheme).trim().toLowerCase();
    if (raw === 'reset' || raw === '' || raw === 'system' || raw === 'auto') {
      media.colorScheme = '';
      hasMedia = true;
    } else if (raw === 'light' || raw === 'dark' || raw === 'no-preference') {
      media.colorScheme = raw;
      hasMedia = true;
    } else {
      throw new Error(`不支持的 colorScheme：${options.colorScheme}（支持 light / dark / no-preference / reset）`);
    }
  }
  if (options.reducedMotion !== undefined && options.reducedMotion !== null) {
    const raw = String(options.reducedMotion).trim().toLowerCase();
    if (raw === 'reset' || raw === '' || raw === 'auto') {
      media.reducedMotion = '';
      hasMedia = true;
    } else if (raw === 'reduce' || raw === 'no-preference') {
      media.reducedMotion = raw;
      hasMedia = true;
    } else {
      throw new Error(`不支持的 reducedMotion：${options.reducedMotion}（支持 reduce / no-preference / reset）`);
    }
  }
  return hasMedia ? media : null;
}

async function setBrowserViewport(tabId, options = {}) {
  const hasViewportInput = options.reset === true
    || options.preset !== undefined
    || options.width !== undefined
    || options.height !== undefined;
  const mediaInput = resolveMediaSpec(options);
  const fullReset = options.reset === true || String(options.preset || '').trim().toLowerCase() === 'reset';
  if (!hasViewportInput && !mediaInput) {
    throw new Error('请提供 width 和 height、preset（desktop/laptop/tablet/mobile/reset），或 colorScheme（light/dark/no-preference/reset）');
  }
  const spec = hasViewportInput ? resolveViewportSpec(options) : undefined;
  const mediaToApply = mediaInput || (fullReset ? { colorScheme: '', reducedMotion: '' } : null);
  const labelParts = [];
  if (hasViewportInput) labelParts.push(spec ? `视口 ${spec.label}` : '恢复自适应视口');
  if (mediaInput?.colorScheme !== undefined) {
    labelParts.push(mediaInput.colorScheme ? `配色 ${mediaInput.colorScheme}` : '恢复默认配色');
  }
  if (mediaInput?.reducedMotion !== undefined) {
    labelParts.push(mediaInput.reducedMotion ? `动态偏好 ${mediaInput.reducedMotion}` : '恢复动态偏好');
  }
  const label = labelParts.join(' · ') || '设置视口与媒体模拟';

  return withTabAction(tabId, 'act', async (id) => {
    if (hasViewportInput) {
      requestSetBrowserViewport(id, spec);
    }
    let mediaState;
    if (mediaToApply) {
      const live = resolveBrowserTab(id);
      const contents = getTabWebContents(live);
      if (!contents) throw new Error('浏览器标签尚未就绪');
      mediaState = await setTabMediaEmulation(contents, live.id, mediaToApply);
    }
    await showBrowserCursorAction(id, { label, kind: 'move' });
    await sleep(hasViewportInput ? 120 : 30);
    const { entry, result } = await runInTab(id, `(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const prefersDark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
      const prefersLight = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches;
      const prefersReducedMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
        prefersColorScheme: prefersDark ? 'dark' : prefersLight ? 'light' : 'no-preference',
        prefersReducedMotion,
      };
    })()`);
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ...(hasViewportInput ? { viewport: spec } : {}),
      ...(mediaState ? { media: mediaState } : {}),
      actual: result,
    };
  }, { action: 'viewport', label });
}

async function scrollBrowser(tabId, options = {}) {
  const ref = String(options.ref || '').trim();
  const selector = String(options.selector || '').trim().slice(0, 300);
  const position = ['top', 'bottom'].includes(String(options.position || '').toLowerCase())
    ? String(options.position).toLowerCase()
    : '';
  const hasExplicitDirection = options.direction !== undefined && String(options.direction || '').trim() !== '';
  const direction = String(options.direction || 'down').toLowerCase();
  const dirLabel = position === 'top'
    ? '滚回顶部'
    : position === 'bottom'
      ? '滚到底部'
      : selector
        ? `滚动到 ${selector.slice(0, 24)}`
        : ({ down: '向下滚动', up: '向上滚动', left: '向左滚动', right: '向右滚动' }[direction] || '滚动页面');
  return withTabAction(tabId, 'act', async (id) => {
    const amount = Math.min(4_000, Math.max(1, Number(options.amount) || 600));
    const delta = {
      down: [0, amount],
      up: [0, -amount],
      right: [amount, 0],
      left: [-amount, 0],
    }[direction] || [0, amount];
    if (ref) await flashHighlight(id, ref, hasExplicitDirection ? `容器内${dirLabel}` : '滚动到目标', 'move');
    else {
      const actionText = (position || selector) ? dirLabel : `${dirLabel} ${amount}px`;
      await showBrowserCursorAction(id, { label: actionText, kind: 'move' });
    }
    const { entry, result } = await runInTab(id, `(async () => {
      ${FIND_REF_HELPER}
      const ref = ${JSON.stringify(ref)};
      const selector = ${JSON.stringify(selector)};
      const position = ${JSON.stringify(position)};
      const scrollContainer = ${hasExplicitDirection ? 'true' : 'false'};
      let mode = 'window';
      let containerScroll = null;
      if (ref) {
        const el = findPiRef(ref);
        if (!el) return { ok: false, error: '找不到元素，请重新 snapshot' };
        if (scrollContainer && (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2)) {
          el.scrollBy({ left: ${delta[0]}, top: ${delta[1]}, behavior: 'instant' });
          mode = 'container';
          containerScroll = {
            x: Math.round(el.scrollLeft || 0),
            y: Math.round(el.scrollTop || 0),
            scrollHeight: Math.round(el.scrollHeight || 0),
            clientHeight: Math.round(el.clientHeight || 0),
          };
        } else {
          el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          mode = 'ref';
        }
      } else if (selector) {
        let el = null;
        try { el = document.querySelector(selector); } catch { return { ok: false, error: '无效的 selector' }; }
        if (!el) return { ok: false, error: '找不到匹配元素：' + selector };
        el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
        mode = 'selector';
      } else if (position === 'top') {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        mode = 'top';
      } else if (position === 'bottom') {
        const maxH = Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0);
        window.scrollTo({ top: maxH, behavior: 'instant' });
        mode = 'bottom';
      } else {
        window.scrollBy({ left: ${delta[0]}, top: ${delta[1]}, behavior: 'instant' });
      }
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
      return {
        ok: true,
        mode,
        direction: ${JSON.stringify(direction)},
        x: Math.round(window.scrollX || 0),
        y: Math.round(window.scrollY || 0),
        scrollHeight: Math.round(document.documentElement?.scrollHeight || document.body?.scrollHeight || 0),
        viewportHeight: Math.round(window.innerHeight || 0),
        ...(containerScroll ? { containerScroll } : {}),
      };
    })()`);
    if (!result?.ok) throw new Error(result?.error || '滚动失败');
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ...result,
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'scroll', label: ref ? `滚动到 ${ref}` : dirLabel });
}

async function waitBrowser(tabId, options = {}) {
  const timeoutMs = waitBrowserTimeout(options.timeoutMs);
  const ref = String(options.ref || '').trim();
  const selector = String(options.selector || '').trim().slice(0, 300);
  const urlIncludes = String(options.urlIncludes || '').trim();
  const textIncludes = String(options.textIncludes || '').trim();
  const textGone = String(options.textGone || '').trim();
  const networkIdle = options.networkIdle === true;
  const waitDesc = textIncludes
    ? `等待「${textIncludes.slice(0, 24)}」`
    : textGone
      ? `等待「${textGone.slice(0, 20)}」消失`
      : selector
        ? `等待 ${selector.slice(0, 24)}`
        : urlIncludes
          ? `等待跳转 ${urlIncludes.slice(0, 28)}`
          : networkIdle
            ? '等待网络空闲'
            : `等待元素 ${ref}`;
  return withTabAction(tabId, 'wait', async (id) => {
    await showBrowserCursorAction(id, { label: waitDesc, kind: 'move', idleMs: Math.min(timeoutMs + 1000, 12_000) });
    const started = Date.now();
    let idleSince = 0;
    let lastError = '等待超时';
    while (Date.now() - started < timeoutMs) {
      const live = resolveBrowserTab(id);
      if (networkIdle) {
        const inflight = getInflightRequestCount(live.webContentsId);
        if (inflight > 0 || live.loading) {
          idleSince = 0;
          lastError = `仍有 ${inflight} 个在途请求`;
          await sleep(80);
          continue;
        }
        if (!idleSince) idleSince = Date.now();
        if (Date.now() - idleSince < 280) {
          await sleep(80);
          continue;
        }
      }
      const { entry, result } = await runInTab(id, `(() => {
        ${FIND_REF_HELPER}
        const ref = ${JSON.stringify(ref)};
        const selector = ${JSON.stringify(selector)};
        const urlIncludes = ${JSON.stringify(urlIncludes)};
        const textIncludes = ${JSON.stringify(textIncludes)};
        const textGone = ${JSON.stringify(textGone)};
        if (ref) {
          const el = findPiRef(ref);
          if (!el) return { ok: false, error: 'ref 尚未出现' };
        }
        if (selector) {
          let hit = null;
          try { hit = document.querySelector(selector); } catch { return { ok: false, error: '无效的 selector' }; }
          if (!hit) return { ok: false, error: '元素尚未出现：' + selector };
        }
        if (urlIncludes && !String(location.href).includes(urlIncludes)) {
          return { ok: false, error: 'URL 尚未匹配' };
        }
        if (textIncludes || textGone) {
          const body = document.body ? (document.body.innerText || '') : '';
          if (textIncludes && !body.includes(textIncludes)) return { ok: false, error: '文本尚未出现' };
          if (textGone && body.includes(textGone)) return { ok: false, error: '文本尚未消失' };
        }
        return { ok: true, url: location.href, title: document.title || '' };
      })()`);
      if (result?.ok) {
        if (ref) await flashHighlight(id, ref, '已出现', 'move');
        return {
          ok: true,
          tabId: entry.id,
          url: result.url || entry.url,
          title: result.title || entry.title,
          waitedMs: Date.now() - started,
        };
      }
      lastError = result?.error || lastError;
      await sleep(80);
    }
    throw browserActionError('browser_wait_timeout', `${lastError}（${timeoutMs}ms）`);
  }, { action: 'wait', label: waitDesc });
}

function batchPage(tabId, actionClass) {
  assertNotPaused(tabId);
  const entry = resolveBrowserTab(tabId);
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('浏览器标签尚未就绪');
  const url = contents.getURL() || entry.url;
  assertSiteActionAllowed(url, actionClass);
  return { contents, url, revision: documentRevision(contents) };
}

function sameBatchDocument(before, current) {
  return before.contents === current.contents && before.revision === current.revision && before.url === current.url;
}

async function observeBatchCondition(contents, checks, nativeFrame) {
  if (Object.keys(checks).length === 0) return {};
  const expression = `(() => {
    const checks = ${JSON.stringify(checks)};
    let scope = [document.body];
    if (checks.selector) {
      try {
        scope = Array.from(document.querySelectorAll(checks.selector))
          .filter(node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
      }
      catch { return { error: '无效的 selector' }; }
      if (!scope.length) return { pending: '匹配元素尚未出现', reason: 'selector_missing' };
    }
    if (checks.urlIncludes && !location.href.includes(checks.urlIncludes)) return { pending: 'URL 尚未匹配', reason: 'url_not_matched' };
    if (checks.textIncludes || checks.textGone) {
      const texts = scope.map(node => node?.innerText || '');
      if (checks.textIncludes && !texts.some(text => text.includes(checks.textIncludes))) return { pending: '文本尚未出现', reason: 'text_missing' };
      if (checks.textGone && texts.some(text => text.includes(checks.textGone))) return { pending: '文本尚未消失', reason: 'text_still_present' };
    }
    return {};
  })()`;
  const result = await (nativeFrame ? nativeFrame.evaluate(expression) : executeBrowserRefScript(contents, expression));
  if (result?.error) throw browserActionError('browser_condition_invalid', result.error);
  return result;
}

async function waitForBatchCheck(check, timeoutMs, timeoutCode) {
  const deadline = performance.now() + timeoutMs;
  let reason = '页面尚未就绪';
  let waitReason;
  while (performance.now() < deadline) {
    let timer;
    try {
      // A renderer already navigating may defer JS execution until after load.
      const outcome = await Promise.race([
        check(),
        new Promise(resolve => {
          timer = setTimeout(() => resolve({ pending: reason, reason: waitReason }), Math.max(0, Math.ceil(deadline - performance.now())));
        }),
      ]);
      if (!outcome.pending && performance.now() <= deadline) return outcome;
      reason = outcome.pending || reason;
      waitReason = outcome.reason;
    } finally {
      clearTimeout(timer);
    }
    const remaining = deadline - performance.now();
    if (remaining > 0) await sleep(Math.min(80, remaining));
  }
  const error = browserActionError(timeoutCode, `${reason}（${timeoutMs}ms）`);
  if (waitReason) error.waitReason = waitReason;
  throw error;
}

async function verifyBatchAction(tabId, expect, native) {
  await waitForBatchCheck(async () => {
    const before = batchPage(tabId, 'read');
    if (native?.isChild) {
      return withNativeFrame(before.contents, tabId, native, 'read',
        frame => observeBatchCondition(before.contents, expect.checks, frame));
    }
    if (before.contents.isLoadingMainFrame?.()) return { pending: '页面仍在加载', reason: 'page_loading' };
    let observation;
    try {
      observation = await observeBatchCondition(before.contents, expect.checks);
    } catch (error) {
      if (sameBatchDocument(before, batchPage(tabId, 'read')) && !before.contents.isLoadingMainFrame?.()) throw error;
      return { pending: '页面已导航，等待结果', reason: 'page_navigating' };
    }
    const after = batchPage(tabId, 'read');
    return sameBatchDocument(before, after) ? observation : { pending: '页面已导航，等待结果', reason: 'page_navigating' };
  }, expect.timeoutMs, 'browser_confirmation_timeout');
}

function batchNativeTarget(contents, step) {
  if (step.action === 'type' && Array.isArray(step.fields) && step.fields.length) {
    const records = step.fields.map(field => readNativeRef(contents, String(field?.ref || '').trim()));
    const native = records.find(Boolean);
    if (native && !records.every(record => sameNativeDocument(native, record))) {
      throw browserActionError('browser_frame_scope_mismatch', '批量填写的编号须来自同一 AX 文档，可在 browser_batch 中分步骤填写');
    }
    return native;
  }
  return readNativeRef(contents, String(step.ref || '').trim());
}

async function prepareBatchAction(tabId, step, trace) {
  const { target, ref, waitFor, expect } = step;
  if (!target && !waitFor && !expect) {
    const contents = getTabWebContents(resolveBrowserTab(tabId));
    const native = batchNativeTarget(contents, step);
    trace.setScope(native);
    return { ref, native };
  }
  const actionClass = step.action === 'wait' ? 'wait' : 'act';
  const before = await traceBatchPhase(trace, 'preflight', () => batchPage(tabId, actionClass));
  const native = batchNativeTarget(before.contents, step);
  trace.setScope(native);
  const assertSameDocument = () => {
    const current = batchPage(tabId, actionClass);
    if (!sameBatchDocument(before, current)) {
      throw browserActionError('browser_document_changed', '动作前页面已导航，请重新确认目标');
    }
    return current;
  };
  let resolved;
  if (target || waitFor) {
    resolved = await traceBatchPhase(trace, 'wait', () => waitForBatchCheck(async () => {
      const current = assertSameDocument();
      assertSiteActionAllowed(current.url, 'read');
      if (current.contents.isLoadingMainFrame?.()) return { pending: '页面仍在加载', reason: 'page_loading' };
      if (native) {
        return withNativeFrame(current.contents, tabId, native, 'read', async frame => {
          const condition = await observeBatchCondition(current.contents, waitFor?.checks || {}, native.isChild ? frame : undefined);
          if (condition.pending) return condition;
          const node = await frame.resolve(native);
          const state = await frame.call(node, `function () {
            ${NATIVE_TARGET_HELPER}
            const el = this.control || this;
            return checkTarget(el, false);
          }`);
          return state.error ? { pending: state.error, reason: state.reason } : { ref };
        });
      }
      const condition = await observeBatchCondition(current.contents, waitFor?.checks || {});
      if (condition.pending || (!target && !ref)) return condition;
      const locator = await resolveBrowserActionTarget(current.contents, { target, ref, requireEnabled: ENABLED_TARGET_ACTIONS.has(step.action) });
      if (locator.error) throw browserActionError(locator.code, locator.error);
      return locator;
    }, waitFor?.timeoutMs ?? 3_000, 'browser_precondition_timeout'));
    trace.setRef(resolved?.ref || ref);
  }
  if (expect) {
    await traceBatchPhase(trace, 'baseline', async () => {
      const { contents } = batchPage(tabId, 'read');
      const observation = await waitForBatchCheck(async () => ({
        observed: native?.isChild
          ? await withNativeFrame(contents, tabId, native, 'read', frame => observeBatchCondition(contents, expect.checks, frame))
          : await observeBatchCondition(contents, expect.checks),
      }), expect.timeoutMs, 'browser_baseline_timeout');
      if (!observation.observed.pending) {
        throw browserActionError('browser_condition_already_met', '结果条件在动作执行前已成立，请使用能确认本次结果的条件');
      }
    });
  }
  return traceBatchPhase(trace, 'recheck', () => {
    assertSameDocument();
    return { ref: resolved?.ref || ref, native };
  });
}

async function executeBrowserBatch(tabId, steps, options = {}) {
  const validated = validateBatchSteps(steps);
  const { id } = resolveBrowserTab(tabId);
  // Keep the action and its verification in the same tab queue slot.
  return enqueueBrowserAction(id, () => {
    const timeline = beginBatchTimeline(getTabWebContents(getBrowserTab(id)), id, validated.length);
    const batch = { tabId: id, active: true, timeline };
    return browserBatchContext.run(batch, async () => {
      let status = 'failed';
      try {
        const result = await executeBatchSteps(id, validated, options);
        status = result.status === 'unconfirmed' ? 'unconfirmed' : result.ok ? 'completed' : 'failed';
        return result;
      } finally {
        batch.active = false;
        timeline?.finish(status);
      }
    });
  });
}

async function performBatchAction(tabId, step, ref, trace) {
  if (step.action === 'click') {
    await clickBrowserRef(tabId, ref, {
      button: step.button,
      doubleClick: step.doubleClick,
      trace,
      snapshot: false,
    });
  } else if (step.action === 'hover') {
    await hoverBrowserRef(tabId, ref, { snapshot: false });
  } else if (step.action === 'type') {
    const options = { submit: step.submit, hasExpectation: Boolean(step.expect), trace, snapshot: false };
    if (Array.isArray(step.fields) && step.fields.length) {
      await fillBrowserFields(tabId, step.fields, options);
    } else {
      await typeBrowserRef(tabId, ref, step.text ?? step.value ?? '', {
        ...options,
        clear: step.clear,
      });
    }
  } else if (step.action === 'select') {
    const vals = Array.isArray(step.values) ? step.values : (step.value !== undefined ? [step.value] : []);
    await selectBrowserRef(tabId, ref, vals, { trace, snapshot: false });
  } else if (step.action === 'press') {
    await pressBrowserKey(tabId, step.key, { ref, trace, hasExpectation: Boolean(step.expect), snapshot: false });
  } else if (step.action === 'scroll') {
    await scrollBrowser(tabId, {
      ref,
      selector: step.selector,
      position: step.position,
      direction: step.direction,
      amount: step.amount,
      snapshot: false,
    });
  } else if (step.action === 'wait') {
    await waitBrowser(tabId, {
      ref,
      selector: step.selector,
      urlIncludes: step.urlIncludes,
      textIncludes: step.textIncludes,
      textGone: step.textGone,
      networkIdle: step.networkIdle,
      timeoutMs: step.timeoutMs,
    });
  } else if (step.action === 'viewport') {
    await setBrowserViewport(tabId, {
      preset: step.preset,
      width: step.width,
      height: step.height,
      colorScheme: step.colorScheme,
      reducedMotion: step.reducedMotion,
      reset: step.reset,
    });
  }
}

async function executeBatchSteps(tabId, validated, options) {
  const stopOnError = options.stopOnError !== false;
  const batch = browserBatchContext.getStore();
  const results = [];
  let unconfirmed;

  for (const [index, step] of validated.entries()) {
    const record = { step: index + 1, action: step.action };
    setBrowserTabStepProgress(tabId, {
      step: index + 1,
      total: validated.length,
      action: step.action,
      label: `第 ${index + 1}/${validated.length} 步：${step.action}`,
    });
    const trace = createBatchTrace(step, batch.timeline && (update => batch.timeline.updateStep({ ...record, ...update })));
    trace.setRef(step.ref);
    trace.notify();
    let actionCompleted = false;
    try {
      const { ref, native } = await prepareBatchAction(tabId, step, trace);
      if (step.target) batch.locator = { ref, target: step.target };
      // Clicks can report their input boundary precisely. Other input helpers
      // may partially complete before failing, so assume unknown until they return.
      const trackedInput = step.action === 'click' || (native && ['press', 'type', 'select'].includes(step.action));
      const genericInput = !trackedInput && trace.diagnostic.input !== 'not_applicable';
      await traceBatchPhase(trace, 'action', async () => {
        if (genericInput) trace.setInput('unknown');
        await performBatchAction(tabId, step, ref, trace);
        if (genericInput) trace.setInput('dispatched');
      });
      actionCompleted = true;
      if (step.expect) await traceBatchPhase(trace, 'verify', () => verifyBatchAction(tabId, step.expect, native));
      results.push({ ...record, ok: true, ...(step.expect ? { status: 'confirmed' } : {}), diagnostic: trace.finish() });
      trace.notify(step.expect ? 'confirmed' : 'ok');
    } catch (error) {
      const message = error?.message ? String(error.message) : String(error || '执行失败');
      const failed = { ...record, ok: false, error: message, diagnostic: trace.finish() };
      const inputMayHaveRun = ['unknown', 'dispatched'].includes(failed.diagnostic.input);
      if (step.expect && (actionCompleted || inputMayHaveRun)) {
        unconfirmed = { ...failed, status: 'unconfirmed' };
        results.push(unconfirmed);
        trace.notify('unconfirmed', batchFailureCode(error));
        break;
      }
      results.push(failed);
      trace.notify('failed', batchFailureCode(error));
      if (stopOnError || step.expect || error?.code === 'paused_by_user' || error?.code === 'browser_confirmation_required') {
        const err = browserActionError(batchFailureCode(error), `批量操作在第 ${record.step} 步（${step.action}）失败：${message}`);
        err.details = { results };
        throw err;
      }
    } finally {
      batch.locator = undefined;
    }
  }

  let url = '';
  let snapshot;
  try {
    const page = batchPage(tabId, 'read');
    url = page.url;
    if (!unconfirmed && !page.contents.isLoadingMainFrame?.()) snapshot = await maybeSnapshot(resolveBrowserTab(tabId), options.snapshot);
  } catch {
    // The batch result is still authoritative when the user takes over or the tab is gone.
  }
  return {
    ok: results.every((r) => r.ok),
    tabId,
    url,
    completed: results.filter((r) => r.ok).length,
    total: validated.length,
    results,
    ...(unconfirmed ? { status: 'unconfirmed', stoppedAt: unconfirmed.step } : {}),
    snapshot,
  };
}

async function installDialogBridge(tabId) {
  const entry = resolveBrowserTab(tabId);
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('浏览器标签尚未就绪');
  await contents.executeJavaScript(`(() => {
    if (window.__piDialogBridge) return true;
    window.__piDialogQueue = window.__piDialogQueue || [];
    window.__piDialogNext = window.__piDialogNext || null;
    const push = (type, message, def) => {
      const item = { id: 'dlg_' + Date.now().toString(36), type, message: String(message || ''), defaultValue: def, at: Date.now() };
      window.__piDialogQueue.push(item);
      while (window.__piDialogQueue.length > 20) window.__piDialogQueue.shift();
      const next = window.__piDialogNext;
      window.__piDialogNext = null;
      if (!next) {
        if (type === 'confirm') return true;
        if (type === 'prompt') return def == null ? '' : String(def);
        return undefined;
      }
      if (type === 'confirm') return next.accept !== false;
      if (type === 'prompt') return next.accept === false ? null : String(next.promptText ?? def ?? '');
      return undefined;
    };
    window.alert = (message) => { push('alert', message); };
    window.confirm = (message) => push('confirm', message);
    window.prompt = (message, def) => push('prompt', message, def);
    window.__piDialogBridge = true;
    return true;
  })()`, true);
  return entry;
}

async function handleBrowserDialog(tabId, options = {}) {
  const accept = options.accept !== false;
  return withTabAction(tabId, 'dialog', async (id) => {
    await installDialogBridge(id);
    const promptText = options.promptText == null ? '' : String(options.promptText);
    const { entry, result } = await runInTab(id, `(() => {
      window.__piDialogNext = {
        accept: ${accept ? 'true' : 'false'},
        promptText: ${JSON.stringify(promptText)},
      };
      const pending = Array.isArray(window.__piDialogQueue) ? window.__piDialogQueue.slice(-5) : [];
      return { ok: true, pending, next: window.__piDialogNext };
    })()`);
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      accept,
      promptText,
      pending: result?.pending || [],
    };
  }, { action: 'dialog', label: accept ? '确认对话框' : '取消对话框' });
}

async function listBrowserDialogs(tabId) {
  const entry = resolveBrowserTab(tabId);
  assertSiteActionAllowed(entry.url, 'dialog');
  await installDialogBridge(entry.id);
  const { result } = await runInTab(entry.id, `(() => ({
    pending: Array.isArray(window.__piDialogQueue) ? window.__piDialogQueue.slice(-10) : [],
    next: window.__piDialogNext || null,
  }))()`);
  return { tabId: entry.id, ...(result || { pending: [] }) };
}

async function evaluateBrowserScript(tabId, expression, options = {}) {
  const source = String(expression || '').trim();
  if (!source) throw new Error('需要 expression');
  if (source.length > 20_000) throw new Error('脚本过长');
  const entry = resolveBrowserTab(tabId);
  assertBrowserEvaluateAllowed(entry.url);
  return withTabAction(entry.id, 'evaluate', async (id) => {
    const live = resolveBrowserTab(id);
    assertBrowserEvaluateAllowed(live.url);
    const { entry: current, result } = await runInTab(id, `(() => {
      try {
        const value = (0, eval)(${JSON.stringify(source)});
        let preview;
        try {
          preview = JSON.stringify(value, (_key, item) => {
            if (typeof item === 'bigint') return String(item);
            if (typeof item === 'function') return '[Function]';
            if (item && typeof item === 'object') {
              if (item instanceof Error) return { name: item.name, message: item.message };
              if (typeof Node !== 'undefined' && item instanceof Node) {
                return { nodeType: item.nodeType, tag: item.nodeName };
              }
            }
            return item;
          });
        } catch {
          preview = String(value);
        }
        if (typeof preview === 'string' && preview.length > 4000) {
          preview = preview.slice(0, 4000) + '…';
        }
        return { ok: true, preview, type: value === null ? 'null' : typeof value };
      } catch (error) {
        return {
          ok: false,
          error: error && error.message ? String(error.message) : String(error || 'evaluate failed'),
        };
      }
    })()`);
    if (!result?.ok) throw new Error(result?.error || '脚本执行失败');
    return {
      ok: true,
      tabId: current.id,
      url: current.url,
      type: result.type,
      preview: result.preview,
      note: options.note ? String(options.note).slice(0, 200) : undefined,
    };
  }, { action: 'evaluate', label: options.note ? `执行脚本：${options.note}` : '执行页面脚本' });
}

module.exports = {
  COMMIT_NATIVE_SELECT_HELPER,
  DISPATCH_SPEC_CLICK_HELPER,
  VIEWPORT_PRESETS,
  clearBrowserHighlights,
  clickBrowserRef,
  clickPointerTarget,
  dragBrowserRefs,
  evaluateBrowserScript,
  executeBrowserBatch,
  fillBrowserFields,
  getElementRect,
  handleBrowserDialog,
  highlightBrowserRef,
  hoverBrowserRef,
  installDialogBridge,
  listBrowserDialogs,
  parseKeyCombo,
  pressBrowserKey,
  resolveMediaSpec,
  resolveViewportSpec,
  scrollBrowser,
  selectBrowserRef,
  setBrowserOverlayVisible,
  setBrowserViewport,
  showBrowserCursorAction,
  typeBrowserRef,
  validateBatchSteps,
  waitBrowser,
  withAgentInputFlag,
};
