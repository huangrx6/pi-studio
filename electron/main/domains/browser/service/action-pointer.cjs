'use strict';

const { clickNativeReference, readNativeRef } = require('./accessibility.cjs');
const { traceBatchPhase } = require('./action-batch-trace.cjs');
const { flashHighlight, showBrowserCursorAction } = require('./action-overlay.cjs');
const {
  COMMIT_NATIVE_SELECT_HELPER,
  COMPUTE_TOP_POINT_HELPER,
  FIND_REF_HELPER,
  VISUAL_GLIDE_MS,
  assertPointerTarget,
  browserActionError,
  executeActionScript,
  maybeSnapshot,
  runInTab,
  shouldAnimateOverlay,
  sleep,
  withAgentInputFlag,
  withTabAction,
} = require('./action-runtime.cjs');
const {
  canUseCdpInput,
  dispatchCdpMouseClick,
  dispatchCdpMouseDrag,
  dispatchCdpMouseMove,
} = require('./cdp.cjs');
const { assertNotPaused } = require('./queue.cjs');
const { ACTION_SNAPSHOT_OPTIONS } = require('./snapshot.cjs');
const { getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');

const DISPATCH_SPEC_CLICK_HELPER = `
  const dispatchSpecClick = (el, cx, cy, btn, dbl) => {
    const win = el.ownerDocument?.defaultView || window;
    const PtrEvent = win.PointerEvent || PointerEvent;
    const MsEvent = win.MouseEvent || MouseEvent;
    const base = { bubbles: true, cancelable: true, composed: true, view: win, clientX: cx, clientY: cy, button: btn };
    const downMouse = { ...base, buttons: btn === 2 ? 2 : btn === 1 ? 4 : 1 };
    const upMouse = { ...base, buttons: 0 };
    const downPtr = { ...downMouse, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    const upPtr = { ...upMouse, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PtrEvent('pointerover', upPtr));
    el.dispatchEvent(new MsEvent('mouseover', upMouse));
    el.dispatchEvent(new PtrEvent('pointerdown', downPtr));
    el.dispatchEvent(new MsEvent('mousedown', downMouse));
    if (typeof el.focus === 'function') el.focus();
    el.dispatchEvent(new PtrEvent('pointerup', upPtr));
    el.dispatchEvent(new MsEvent('mouseup', upMouse));
    if (btn === 2) {
      el.dispatchEvent(new MsEvent('contextmenu', upMouse));
    } else {
      if (typeof el.click === 'function') el.click();
      else el.dispatchEvent(new MsEvent('click', { ...upMouse, detail: 1 }));
      if (dbl) {
        el.dispatchEvent(new PtrEvent('pointerdown', { ...downPtr, detail: 2 }));
        el.dispatchEvent(new MsEvent('mousedown', { ...downMouse, detail: 2 }));
        el.dispatchEvent(new PtrEvent('pointerup', { ...upPtr, detail: 2 }));
        el.dispatchEvent(new MsEvent('mouseup', { ...upMouse, detail: 2 }));
        if (typeof el.click === 'function') el.click();
        el.dispatchEvent(new MsEvent('dblclick', { ...upMouse, detail: 2 }));
      }
    }
  };
`;

async function clickPointerTarget(contents, selectorExpr, { tabId = '', buttonName = 'left', doubleClick = false, useDomEvents = false, onInput } = {}) {
  // Default AI pointer input uses CDP Input.dispatchMouseEvent so clicks work
  // without OS cursor movement, window focus, or frontmost activation.
  const useCdp = !useDomEvents && canUseCdpInput(contents);
  const buttonIndex = buttonName === 'right' ? 2 : buttonName === 'middle' ? 1 : 0;
  return withAgentInputFlag(contents, async () => {
    if (!useCdp) onInput?.('unknown');
    const result = await executeActionScript(contents, `(() => {
      ${FIND_REF_HELPER}
      ${COMPUTE_TOP_POINT_HELPER}
      ${useCdp ? '' : DISPATCH_SPEC_CLICK_HELPER}
      let el = ${selectorExpr};
      if (!el) return { code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      if (el.tagName === 'IFRAME') return { error: '请使用原生无障碍快照中的框内控件编号点击' };
      if (el.tagName === 'LABEL' && el.control) el = el.control;
      if (el.closest('[inert]')) return { error: '目标处于不可交互区域（inert）' };
      if (el.matches(':disabled') || el.closest('[aria-disabled="true"]')) return { error: '目标处于禁用状态' };
      const point = computeTopViewportPoint(el);
      ${useCdp ? '' : `if (point?.hittable) dispatchSpecClick(el, point.cx, point.cy, ${buttonIndex}, ${doubleClick});`}
      return { point };
    })()`);
    if (!useCdp && result) onInput?.(!result.error && result.point?.hittable ? 'dispatched' : 'not_dispatched');
    if (result?.error) throw browserActionError(result.code, result.error);
    assertPointerTarget(result?.point);
    if (useCdp) {
      await dispatchCdpMouseClick(contents, tabId || contents.id, result.point.topX, result.point.topY, {
        button: buttonName,
        doubleClick,
        onInput,
      });
      await sleep(50);
    }
    return result.point;
  });
}

async function clickBrowserRef(tabId, ref, options = {}) {
  const target = String(ref || '').trim();
  if (!target) throw browserActionError('browser_ref_required', '需要 ref（先 browser_snapshot）');
  const trace = options.trace;
  const doubleClick = options.doubleClick === true;
  const buttonName = ['left', 'right', 'middle'].includes(String(options.button || '').toLowerCase())
    ? String(options.button).toLowerCase()
    : 'left';
  const actionLabel = doubleClick ? '双击' : buttonName === 'right' ? '右键点击' : '点击';
  return withTabAction(tabId, 'act', async (id) => {
    const entry = resolveBrowserTab(id);
    const contents = getTabWebContents(entry);
    const native = readNativeRef(contents, target);
    if (native) {
      const element = await withAgentInputFlag(contents, () => clickNativeReference(contents, id, native, {
        button: buttonName, doubleClick, beforeInput: () => assertNotPaused(id), onInput: trace?.setInput,
      }));
      const alive = !contents.isDestroyed();
      if (alive && !contents.isLoadingMainFrame()) {
        void showBrowserCursorAction(id, { label: actionLabel, kind: 'click', x: element.x, y: element.y }).catch(() => {});
      }
      return {
        ok: true, tabId: id, url: alive ? contents.getURL() : entry.url, ref: target, button: buttonName, doubleClick, element,
        snapshot: alive ? await maybeSnapshot(entry, options.snapshot, { ...ACTION_SNAPSHOT_OPTIONS, mode: 'ax', tabId: id }) : null,
      };
    }
    await flashHighlight(id, target, options.label || actionLabel, 'click');
    const probe = await traceBatchPhase(trace, 'probe', async () => {
      // The guest can commit a native option while probing. Until it replies,
      // a transport failure leaves the input state unknown.
      trace?.setInput('unknown');
      const { result } = await runInTab(id, `(async () => {
      ${FIND_REF_HELPER}
      ${COMMIT_NATIVE_SELECT_HELPER}
      ${COMPUTE_TOP_POINT_HELPER}
      let el = findPiRef(${JSON.stringify(target)});
      if (!el) return { ok: false, code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      if (el.tagName === 'IFRAME') return { ok: false, error: '请使用原生无障碍快照中的框内控件编号点击' };
      if (el.tagName === 'LABEL' && el.control) el = el.control;
      const selectEl = el.tagName === 'OPTION' ? el.closest('select') : null;
      const pointerTarget = selectEl || el;
      if (el.closest('[inert]')) return { ok: false, error: '目标处于不可交互区域（inert）' };
      if (el.matches(':disabled') || pointerTarget.closest('[aria-disabled="true"]')) {
        return { ok: false, error: '目标处于禁用状态' };
      }
      pointerTarget.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      // Actionability stability check (inspired by playwright-mcp): wait up to ~100ms
      // if an animated drawer/button is still moving before measuring click coordinates.
      let prev = pointerTarget.getBoundingClientRect();
      const settleEnd = performance.now() + 100;
      while (performance.now() < settleEnd) {
        await new Promise((r) => requestAnimationFrame(r));
        const cur = pointerTarget.getBoundingClientRect();
        if (['left', 'top', 'width', 'height'].every(key => Math.abs(cur[key] - prev[key]) <= 1)) break;
        prev = cur;
      }
      if (!el.isConnected) return { ok: false, code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      const point = computeTopViewportPoint(pointerTarget);
      if (point?.hittable && selectEl) {
        const committed = commitNativeSelect(selectEl, [], el);
        if (!committed.ok) return committed;
        return { ok: true, handled: true, tag: 'option', name: el.label, point, value: committed.value, selected: committed.selected };
      }
      return {
        ok: true,
        handled: false,
        tag: el.tagName.toLowerCase(),
        name: String(el.getAttribute('aria-label') || el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
        point,
      };
    })()`);
      if (result) trace?.setInput(result.handled ? 'dispatched' : 'not_dispatched');
      if (!result?.ok) throw browserActionError(result?.code, result?.error || '点击失败');
      assertPointerTarget(result.point);
      return result;
    });

    const point = probe.handled ? probe.point : await clickPointerTarget(
      contents, `findPiRef(${JSON.stringify(target)})`, {
        buttonName,
        doubleClick,
        // Native <select> opens a blocking NSMenu when clicked via sendInputEvent on macOS.
        useDomEvents: probe.tag === 'select',
        onInput: trace?.setInput,
      },
    );

    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ref: target,
      button: buttonName,
      doubleClick,
      element: {
        ok: true,
        tag: probe.tag,
        name: probe.name,
        x: point.topX,
        y: point.topY,
        ...(probe.value !== undefined ? { value: probe.value } : {}),
        ...(probe.selected ? { selected: probe.selected } : {}),
      },
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'click', label: `${actionLabel} ${target}` });
}

async function hoverBrowserRef(tabId, ref, options = {}) {
  const target = String(ref || '').trim();
  if (!target) throw new Error('需要 ref（先 browser_snapshot）');
  return withTabAction(tabId, 'act', async (id) => {
    await flashHighlight(id, target, options.label || '悬停', 'move');
    const { entry, contents, result } = await runInTab(id, `(() => {
      ${FIND_REF_HELPER}
      let el = findPiRef(${JSON.stringify(target)});
      if (!el) return { ok: false, error: '找不到元素，请重新 snapshot' };
      if (el.tagName === 'LABEL' && el.control) el = el.control;
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const rect = el.getBoundingClientRect();
      const cx = rect.left + Math.min(rect.width / 2, Math.max(4, rect.width - 4));
      const cy = rect.top + Math.min(rect.height / 2, Math.max(4, rect.height - 4));
      const opts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
      el.dispatchEvent(new PointerEvent('pointerover', opts));
      el.dispatchEvent(new PointerEvent('pointerenter', { ...opts, bubbles: false }));
      el.dispatchEvent(new MouseEvent('mouseover', opts));
      el.dispatchEvent(new MouseEvent('mouseenter', { ...opts, bubbles: false }));
      el.dispatchEvent(new PointerEvent('pointermove', opts));
      el.dispatchEvent(new MouseEvent('mousemove', opts));
      return {
        ok: true,
        tag: el.tagName.toLowerCase(),
        name: String(el.getAttribute('aria-label') || el.innerText || el.value || '').trim().slice(0, 80),
        x: Math.round(cx),
        y: Math.round(cy),
      };
    })()`);
    if (!result?.ok) throw new Error(result?.error || '悬停失败');
    // Also send a CDP mouseMoved so CSS :hover selectors genuinely activate even while unfocused/parked.
    try {
      if (canUseCdpInput(contents)) {
        await withAgentInputFlag(contents, () => dispatchCdpMouseMove(contents, id, result.x, result.y));
      }
    } catch {
      // Fallback JS events already fired.
    }
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ref: target,
      element: result,
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'hover', label: `悬停 ${target}` });
}

async function dragBrowserRefs(tabId, sourceRef, targetRef, options = {}) {
  const fromRef = String(sourceRef || '').trim();
  const toRef = String(targetRef || '').trim();
  if (!fromRef || !toRef) throw new Error('拖拽需要提供 sourceRef 和 targetRef');
  return withTabAction(tabId, 'act', async (id) => {
    await flashHighlight(id, fromRef, '开始拖拽', 'drag');
    const { entry, contents, result } = await runInTab(id, `(() => {
      ${FIND_REF_HELPER}
      const src = findPiRef(${JSON.stringify(fromRef)});
      const dst = findPiRef(${JSON.stringify(toRef)});
      if (!src) return { ok: false, error: '找不到拖拽起点元素，请重新 snapshot' };
      if (!dst) return { ok: false, error: '找不到拖拽目标元素，请重新 snapshot' };
      src.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const sr = src.getBoundingClientRect();
      const dr = dst.getBoundingClientRect();
      const sx = Math.round(sr.left + sr.width / 2);
      const sy = Math.round(sr.top + sr.height / 2);
      const dx = Math.round(dr.left + dr.width / 2);
      const dy = Math.round(dr.top + dr.height / 2);
      const dt = typeof DataTransfer !== 'undefined' ? new DataTransfer() : undefined;
      src.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: sx, clientY: sy, buttons: 1 }));
      src.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: sx, clientY: sy, buttons: 1 }));
      if (dt) src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: sx, clientY: sy, dataTransfer: dt }));
      return {
        ok: true,
        sx, sy, dx, dy,
        sourceName: String(src.getAttribute('aria-label') || src.innerText || '').trim().slice(0, 40),
        targetName: String(dst.getAttribute('aria-label') || dst.innerText || '').trim().slice(0, 40),
      };
    })()`);
    if (!result?.ok) throw new Error(result?.error || '拖拽失败');
    await showBrowserCursorAction(id, {
      ref: toRef,
      label: `拖到「${result.targetName || toRef}」`,
      kind: 'drag',
    });
    if (shouldAnimateOverlay()) await sleep(VISUAL_GLIDE_MS);
    try {
      if (canUseCdpInput(contents)) {
        await withAgentInputFlag(contents, async () => {
          await dispatchCdpMouseDrag(contents, id, { sx: result.sx, sy: result.sy, dx: result.dx, dy: result.dy });
          await sleep(40);
        });
      }
    } catch {
      // Continue with DOM drop dispatch.
    }
    await runInTab(id, `(() => {
      ${FIND_REF_HELPER}
      const src = findPiRef(${JSON.stringify(fromRef)});
      const dst = findPiRef(${JSON.stringify(toRef)});
      if (!dst) return;
      const dx = ${result.dx};
      const dy = ${result.dy};
      const dt = typeof DataTransfer !== 'undefined' ? new DataTransfer() : undefined;
      dst.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, buttons: 1 }));
      dst.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, buttons: 1 }));
      if (dt) {
        dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
      }
      dst.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: dx, clientY: dy }));
      dst.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: dx, clientY: dy }));
      if (src && dt) src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
    })()`);
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      sourceRef: fromRef,
      targetRef: toRef,
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'drag', label: `拖拽 ${fromRef} → ${toRef}` });
}

module.exports = {
  DISPATCH_SPEC_CLICK_HELPER,
  clickBrowserRef,
  clickPointerTarget,
  dragBrowserRefs,
  hoverBrowserRef,
};
