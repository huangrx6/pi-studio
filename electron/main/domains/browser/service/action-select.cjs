'use strict';

const { readNativeRef, withNativeFrame } = require('./accessibility.cjs');
const {
  NATIVE_TARGET_HELPER,
  assertNativeActionResult,
  parseKeyCombo,
  sendBrowserKeyEventsCdp,
} = require('./action-input.cjs');
const { flashHighlight } = require('./action-overlay.cjs');
const { clickPointerTarget } = require('./action-pointer.cjs');
const {
  COMMIT_NATIVE_SELECT_HELPER,
  FIND_REF_HELPER,
  browserActionError,
  maybeSnapshot,
  runInTab,
  sleep,
  withAgentInputFlag,
  withTabAction,
} = require('./action-runtime.cjs');
const { canUseCdpInput } = require('./cdp.cjs');
const { assertNotPaused } = require('./queue.cjs');
const { ACTION_SNAPSHOT_OPTIONS } = require('./snapshot.cjs');
const { getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');

function buildFindCustomOptionScript(wantedList, triggerSelector) {
  return `(() => {
    ${FIND_REF_HELPER}
    const wanted = ${JSON.stringify(wantedList)}.map((v) => String(v ?? ''));
    const norm = (raw) => String(raw ?? '')
      .replace(/[\\u200B\\u200C\\u200D\\u2060\\uFEFF]/g, '')
      .replace(/\\s+/g, ' ')
      .trim();
    const wantedNorm = wanted.map(norm);
    const wantedLower = wantedNorm.map((v) => v.toLowerCase());
    const trigger = ${triggerSelector};
    const optionNameOf = (node) => {
      const labelledBy = String(node.getAttribute('aria-labelledby') || '').trim();
      if (labelledBy) {
        const root = node.getRootNode?.() || document;
        const parts = labelledBy.split(/\\s+/).map((id) => {
          const el = root.getElementById?.(id) || document.getElementById(id);
          return el ? norm(el.textContent) : '';
        }).filter(Boolean);
        if (parts.length) return norm(parts.join(' '));
      }
      return norm(node.getAttribute('aria-label')) || norm(node.innerText || node.textContent);
    };
    const isVisible = (node) => {
      if (!node || node.nodeType !== 1) return false;
      try {
        const win = node.ownerDocument?.defaultView || window;
        const style = win.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      } catch {
        return false;
      }
    };
    const optionSelector = '[role="option"], [role="menuitemradio"], [role="menuitem"], [data-radix-collection-item]';
    const seen = new Set();
    const candidates = [];
    const addCandidate = (node) => {
      if (!node || node.nodeType !== 1 || seen.has(node)) return;
      if (node.getAttribute('aria-disabled') === 'true' || node.disabled) return;
      if (!isVisible(node)) return;
      seen.add(node);
      candidates.push(node);
    };
    const collectUnder = (root) => {
      if (!root || typeof root.querySelectorAll !== 'function') return;
      try {
        root.querySelectorAll(optionSelector).forEach(addCandidate);
      } catch {}
    };
    let explicitControlPending = false;
    if (trigger) {
      const rootNode = trigger.getRootNode?.() || document;
      const ctrlIds = String(trigger.getAttribute('aria-controls') || trigger.getAttribute('aria-owns') || '')
        .split(/\\s+/)
        .map((id) => id.trim())
        .filter(Boolean);
      if (ctrlIds.length > 0) {
        let foundControlled = false;
        for (const cid of ctrlIds) {
          try {
            const controlled = rootNode.getElementById?.(cid) || document.getElementById(cid);
            if (controlled) {
              foundControlled = true;
              collectUnder(controlled);
            }
          } catch {}
        }
        // Radix sets aria-controls before the portal popup mounts: wait for that target
        // rather than accidentally grabbing options from another listbox on the page.
        if (!foundControlled) explicitControlPending = true;
      }
      if (['listbox', 'menu'].includes(String(trigger.getAttribute('role') || '').toLowerCase())) {
        collectUnder(trigger);
      }
    }
    if (explicitControlPending) return { ok: false, pending: true, count: 0 };
    const scanDeep = (root) => {
      if (!root || typeof root.querySelectorAll !== 'function') return;
      collectUnder(root);
      try {
        for (const node of root.querySelectorAll('*')) {
          if (node.shadowRoot) scanDeep(node.shadowRoot);
          if (node.tagName === 'IFRAME') {
            try { if (node.contentDocument) scanDeep(node.contentDocument); } catch {}
          }
        }
      } catch {}
    };
    if (!candidates.length) scanDeep(document);
    if (!candidates.length) return { ok: false, pending: true, count: 0 };

    const matchCandidates = (caseInsensitive) => {
      for (const node of candidates) {
        const dataVal = norm(node.getAttribute('data-value'));
        const attrVal = norm(node.getAttribute('value'));
        const ariaLabel = norm(node.getAttribute('aria-label'));
        const accName = optionNameOf(node);
        const text = norm(node.innerText || node.textContent);
        const vals = [dataVal, attrVal].filter((v, idx, arr) => v && arr.indexOf(v) === idx);
        const labels = [accName, text, ariaLabel].filter((v, idx, arr) => v && arr.indexOf(v) === idx);
        const hit = caseInsensitive
          ? (
            vals.some((v) => wantedLower.includes(v.toLowerCase()))
            || labels.some((l) => wantedLower.includes(l.toLowerCase()))
          )
          : (
            vals.some((v) => wanted.includes(v) || wantedNorm.includes(v))
            || labels.some((l) => wantedNorm.includes(l))
          );
        if (hit) {
          const alreadySelected = Boolean(
            trigger
            && trigger.getAttribute('aria-multiselectable') === 'true'
            && node.getAttribute('aria-selected') === 'true'
          );
          return {
            node,
            alreadySelected,
            value: dataVal || attrVal || accName || text,
            text: accName || text || dataVal,
          };
        }
      }
      return null;
    };
    const matched = matchCandidates(false) || matchCandidates(true);
    if (!matched) {
      const available = candidates
        .slice(0, 12)
        .map((node) => optionNameOf(node) || norm(node.getAttribute('data-value')))
        .filter(Boolean);
      return { ok: false, pending: false, count: candidates.length, available };
    }
    clearAttrDeep('data-pi-select-opt');
    matched.node.setAttribute('data-pi-select-opt', '1');
    matched.node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    return {
      ok: true,
      alreadySelected: matched.alreadySelected,
      value: matched.value,
      text: matched.text,
    };
  })()`;
}

async function selectNativeReference(contents, tabId, record, values, trace) {
  return withNativeFrame(contents, tabId, record, 'act', async frame => {
    const node = await frame.resolve(record);
    assertNotPaused(tabId);
    const committed = assertNativeActionResult(await frame.call(node, `function (values) {
      ${NATIVE_TARGET_HELPER}
      ${COMMIT_NATIVE_SELECT_HELPER}
      let el = this.control || this;
      if (el.localName === 'option') el = el.closest('select');
      const check = checkTarget(el);
      if (check.stale || check.error) return { ...check, input: 'not_dispatched' };
      if (el.localName !== 'select') return { error: '目标不是原生下拉框，请用 AX 选项编号点击自定义下拉选项', input: 'not_dispatched' };
      const result = commitNativeSelect(el, values);
      if (!result.ok) return { ...result, input: 'not_dispatched' };
      return { ...result, input: 'dispatched' };
    }`, [values], trace?.setInput));
    const current = await frame.call(node, `function () {
      let el = this.control || this;
      if (el.localName === 'option') el = el.closest('select');
      if (!el?.isConnected) return { stale: true };
      return { value: el.value, selected: Array.from(el.selectedOptions, option => option.value) };
    }`);
    if (JSON.stringify(current.selected.sort()) !== JSON.stringify(committed.expectedValues.sort())) {
      throw browserActionError('browser_selection_unconfirmed', 'iframe 下拉框未保留所选值');
    }
    return { kind: 'native-select', selected: committed.selected, selectedText: committed.selectedText, value: current.value };
  });
}

async function selectBrowserRef(tabId, ref, values, options = {}) {
  const target = String(ref || '').trim();
  if (!target) throw new Error('需要 ref（先 browser_snapshot）');
  const rawList = Array.isArray(values)
    ? values
    : (values === undefined || values === null ? [] : [values]);
  const list = rawList.filter((item) => item !== undefined && item !== null).map((item) => String(item));
  if (!list.length) throw new Error('需要 values');

  return withTabAction(tabId, 'act', async (id) => {
    const activeEntry = resolveBrowserTab(id);
    const activeContents = getTabWebContents(activeEntry);
    const native = readNativeRef(activeContents, target);
    if (native) {
      const selection = await selectNativeReference(activeContents, id, native, list, options.trace);
      const alive = !activeContents.isDestroyed();
      return {
        ok: true, tabId: id, url: alive ? activeContents.getURL() : activeEntry.url, ref: target, ...selection,
        snapshot: alive ? await maybeSnapshot(activeEntry, options.snapshot, { ...ACTION_SNAPSHOT_OPTIONS, mode: 'ax', tabId: id }) : null,
      };
    }
    await flashHighlight(id, target, options.label || `选择「${list[0]}」`, 'click');
    const { entry, contents, result: initial } = await runInTab(id, `(async () => {
      ${FIND_REF_HELPER}
      ${COMMIT_NATIVE_SELECT_HELPER}
      let el = findPiRef(${JSON.stringify(target)});
      if (!el) return { ok: false, code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      if (el.tagName === 'LABEL' && el.control) el = el.control;
      const wanted = ${JSON.stringify(list)};

      const findPairedCombobox = (selectNode) => {
        const scopes = [selectNode.parentElement, selectNode.parentElement?.parentElement].filter(Boolean);
        for (const scope of scopes) {
          const hit = scope.querySelector('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="menu"]');
          if (!hit || hit === selectNode) continue;
          const rect = hit.getBoundingClientRect();
          if (rect.width > 2 && rect.height > 2) return hit;
        }
        return null;
      };

      const runNative = async (selectNode, explicitOpt = null) => {
        const committed = commitNativeSelect(selectNode, wanted, explicitOpt);
        if (!committed.ok) return committed;
        // Let controlled frameworks (React/Vue/Lit) flush onChange state updates and verify commit.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (selectNode.isConnected && !committed.multiple && String(selectNode.value ?? '') !== committed.expectedValue) {
          const paired = findPairedCombobox(selectNode);
          if (paired) {
            clearAttrDeep('data-pi-select-tmp');
            paired.setAttribute('data-pi-select-tmp', '1');
            paired.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            return {
              ok: false,
              mode: 'custom-trigger',
              useTmpTrigger: true,
              expanded: paired.getAttribute('aria-expanded') === 'true',
            };
          }
          return {
            ok: false,
            error: '下拉框未能提交所选值（当前值仍为 ' + JSON.stringify(String(selectNode.value ?? '')) + '）',
          };
        }
        return {
          ok: true,
          kind: 'native-select',
          selected: committed.selected,
          selectedText: committed.selectedText,
          value: selectNode.isConnected ? String(selectNode.value ?? '') : committed.value,
        };
      };

      if (el.tagName === 'SELECT') {
        return runNative(el);
      }
      if (el.tagName === 'OPTION') {
        const parentSelect = typeof el.closest === 'function' ? el.closest('select') : null;
        if (parentSelect) return runNative(parentSelect);
      }

      const role = String(el.getAttribute('role') || '').toLowerCase();
      const hasPopup = String(el.getAttribute('aria-haspopup') || '').toLowerCase();
      if (role === 'option' || role === 'menuitemradio' || role === 'menuitem') {
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        return {
          ok: false,
          mode: 'direct-option',
          value: String(el.getAttribute('data-value') || el.getAttribute('value') || normSelectText(el.innerText || el.textContent)),
          text: normSelectText(el.innerText || el.textContent || el.getAttribute('aria-label')),
        };
      }
      if (role === 'listbox' || role === 'menu') {
        return { ok: false, mode: 'open-listbox', useTmpTrigger: false };
      }
      if (
        role === 'combobox'
        || hasPopup === 'listbox'
        || hasPopup === 'menu'
        || hasPopup === 'true'
        || el.hasAttribute('aria-expanded')
        || el.hasAttribute('aria-controls')
      ) {
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        return {
          ok: false,
          mode: 'custom-trigger',
          useTmpTrigger: false,
          expanded: el.getAttribute('aria-expanded') === 'true',
        };
      }
      // Wrapper around a single visible native <select> or combobox.
      const nestedSelect = typeof el.querySelector === 'function' ? el.querySelector('select') : null;
      if (nestedSelect) return runNative(nestedSelect);
      const nestedCombo = typeof el.querySelector === 'function'
        ? el.querySelector('[role="combobox"], [aria-haspopup="listbox"]')
        : null;
      if (nestedCombo) {
        clearAttrDeep('data-pi-select-tmp');
        nestedCombo.setAttribute('data-pi-select-tmp', '1');
        nestedCombo.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        return {
          ok: false,
          mode: 'custom-trigger',
          useTmpTrigger: true,
          expanded: nestedCombo.getAttribute('aria-expanded') === 'true',
        };
      }
      return { ok: false, error: '目标不是下拉框（tag=' + el.tagName.toLowerCase() + (role ? ', role=' + role : '') + '）' };
    })()`);

    if (initial?.ok) {
      return {
        ok: true,
        tabId: entry.id,
        url: entry.url,
        ref: target,
        kind: initial.kind,
        selected: initial.selected,
        selectedText: initial.selectedText,
        value: initial.value,
        snapshot: await maybeSnapshot(entry, options.snapshot),
      };
    }

    if (!initial?.mode) {
      if (initial?.code === 'browser_ref_stale') options.trace?.setInput('not_dispatched');
      throw browserActionError(initial?.code, initial?.error || '选择失败');
    }

    const triggerExpr = initial.useTmpTrigger
      ? "findAttrDeep('data-pi-select-tmp', '1')"
      : `findPiRef(${JSON.stringify(target)})`;

    try {
      if (initial.mode === 'direct-option') {
        await clickPointerTarget(contents, `findPiRef(${JSON.stringify(target)})`);
        await sleep(60);
        return {
          ok: true,
          tabId: entry.id,
          url: entry.url,
          ref: target,
          kind: 'combobox-option',
          selected: [initial.value || initial.text],
          selectedText: initial.text ? [initial.text] : [],
          value: initial.value,
          snapshot: await maybeSnapshot(entry, options.snapshot),
        };
      }

      if (initial.mode === 'custom-trigger' && !initial.expanded) {
        await clickPointerTarget(contents, triggerExpr);
      }

      const findScript = buildFindCustomOptionScript(list, triggerExpr);
      let optionHit = null;
      let lastAvailable = [];
      const deadline = Date.now() + 550;
      let triedKeyboardOpen = false;
      while (Date.now() < deadline) {
        const { result: found } = await runInTab(id, findScript);
        if (found?.ok) {
          optionHit = found;
          break;
        }
        if (Array.isArray(found?.available) && found.available.length) {
          lastAvailable = found.available;
          break;
        }
        if (!triedKeyboardOpen && initial.mode === 'custom-trigger' && Date.now() + 300 >= deadline) {
          triedKeyboardOpen = true;
          await runInTab(id, `(() => {
            ${FIND_REF_HELPER}
            const node = ${triggerExpr};
            if (node && typeof node.focus === 'function') node.focus();
            if (node) node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true }));
          })()`);
          if (canUseCdpInput(contents)) {
            await withAgentInputFlag(contents, async () => {
              await sendBrowserKeyEventsCdp(contents, id, parseKeyCombo('ArrowDown'));
            });
          }
        }
        await sleep(45);
      }

      if (!optionHit) {
        const hint = lastAvailable.length ? `（可选：${lastAvailable.join(' / ')}）` : '（未检测到展开的下拉选项）';
        throw new Error(`没有匹配的选项${hint}`);
      }

      if (!optionHit.alreadySelected) {
        await clickPointerTarget(contents, "findAttrDeep('data-pi-select-opt', '1')");
        await sleep(70);
      }
      const { result: after } = await runInTab(id, `(async () => {
        ${FIND_REF_HELPER}
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const node = ${triggerExpr};
        const norm = (raw) => String(raw ?? '').replace(/\\s+/g, ' ').trim();
        return {
          text: node ? norm(node.innerText || node.textContent || node.getAttribute('aria-label')) : '',
          value: node && 'value' in node ? String(node.value ?? '') : '',
        };
      })()`);

      return {
        ok: true,
        tabId: entry.id,
        url: entry.url,
        ref: target,
        kind: 'combobox',
        selected: [optionHit.value || optionHit.text],
        selectedText: optionHit.text ? [optionHit.text] : [],
        value: after?.value || optionHit.value || after?.text || optionHit.text,
        snapshot: await maybeSnapshot(entry, options.snapshot),
      };
    } finally {
      try {
        await runInTab(id, `(() => {
          ${FIND_REF_HELPER}
          clearAttrDeep('data-pi-select-tmp');
          clearAttrDeep('data-pi-select-opt');
        })()`);
      } catch {
        // Ignore navigation/destruction during cleanup.
      }
    }
  }, { action: 'select', label: `选择 ${list.join(', ')}` });
}

module.exports = {
  selectBrowserRef,
};
