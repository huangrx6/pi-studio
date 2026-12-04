/** Chromium accessibility snapshots and trusted pointer input for a Studio guest. */
const { withFrameCdp } = require('./cdp.cjs');
const { assertFrameSiteActionAllowed, assertSiteActionAllowed, frameOrigin } = require('./site-policy.cjs');
const { paginationControl } = require('./pagination-control.cjs');

const references = new WeakMap();
const PAGINATION_FRAME_TREE_MS = 400;
const INTERACTIVE_ROLES = new Set([
  'button', 'checkbox', 'combobox', 'link', 'listbox', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'radio', 'searchbox', 'slider', 'spinbutton', 'switch', 'tab', 'textbox', 'treeitem',
]);

function referenceState(contents) {
  let state = references.get(contents);
  if (!state) {
    state = { mainRevision: 0, frameRevision: 0, byRef: new Map(), byNode: new Map() };
    references.set(contents, state);
    contents.on('did-frame-navigate', (_event, _url, _code, _status, isMainFrame) => {
      if (isMainFrame) state.mainRevision += 1;
      state.frameRevision += 1;
      for (const [ref, record] of state.byRef) {
        if (!isMainFrame && !record.isChild) continue;
        state.byRef.delete(ref);
        state.byNode.delete(record.key);
      }
    });
    contents.on('render-process-gone', () => {
      state.mainRevision += 1;
      state.frameRevision += 1;
      state.byRef.clear();
      state.byNode.clear();
    });
  }
  return state;
}

function readNativeRef(contents, ref) {
  return contents && references.get(contents)?.byRef.get(ref);
}

function rememberReference(state, frame, nodeId, allocateRef, name) {
  const isChild = Boolean(frame.parentId);
  const key = JSON.stringify([frame.id, frame.loaderId, nodeId]);
  const existing = state.byNode.get(key);
  if (existing) return existing;
  const ref = allocateRef();
  state.byNode.set(key, ref);
  state.byRef.set(ref, {
    key, frameId: frame.id, loaderId: frame.loaderId, origin: frame.securityOrigin, isChild, nodeId, name,
    revision: isChild ? state.frameRevision : state.mainRevision,
  });
  return ref;
}

function staleReference() {
  const error = new Error('页面或 iframe 已导航，元素引用已失效，请重新 browser_snapshot');
  error.code = 'browser_ref_stale';
  return error;
}

function resolveReference(state, frames, record) {
  const frame = frames.get(record.frameId);
  const revision = record.isChild ? state.frameRevision : state.mainRevision;
  if (!frame || frame.loaderId !== record.loaderId || frame.securityOrigin !== record.origin || record.revision !== revision) {
    throw staleReference();
  }
  return frame;
}

function assertFrameAccess(cdp, frame, action) {
  if (frame.id === cdp.root.id) return assertSiteActionAllowed(cdp.root.url, action);
  for (let node = frame; node.id !== cdp.root.id;) {
    assertFrameSiteActionAllowed(cdp.root.securityOrigin, node.securityOrigin, 'read');
    node = cdp.frames.get(node.parentId);
    if (!node) throw staleReference();
  }
  if (action === 'act') {
    assertFrameSiteActionAllowed(cdp.root.securityOrigin, frame.securityOrigin, 'act');
  }
}

function assertFocusedFrameAct(contents) {
  const main = contents.mainFrame;
  const active = contents.focusedFrame;
  if (!active || active === main) return;
  for (let frame = active; frame && frame !== main; frame = frame.parent) {
    assertFrameSiteActionAllowed(main.origin, frame.origin, 'read');
  }
  assertFrameSiteActionAllowed(main.origin, active.origin, 'act');
}

function sameNativeDocument(left, right) {
  return Boolean(left && right && left.frameId === right.frameId && left.loaderId === right.loaderId
    && left.origin === right.origin && left.revision === right.revision);
}

async function withNativeFrame(contents, tabId, record, action, work, { pagination = false } = {}) {
  const state = referenceState(contents);
  const frameTreeTimeoutMs = pagination ? PAGINATION_FRAME_TREE_MS : undefined;
  return withFrameCdp(contents, tabId, { includeIframes: record.isChild, frameTreeTimeoutMs }, async cdp => {
    const frame = resolveReference(state, cdp.frames, record);
    const assertAccess = () => {
      resolveReference(state, cdp.frames, record);
      if (frame.parentId || action === 'read') assertFrameAccess(cdp, cdp.root, 'read');
      if (action === 'act') assertFrameAccess(cdp, cdp.root, 'act');
      assertFrameAccess(cdp, frame, action);
    };
    assertAccess();
    const { executionContextId } = await cdp.send(frame.session, 'Page.createIsolatedWorld', {
      frameId: frame.id, worldName: 'pi-studio-accessibility',
    });
    // The frame id can survive a navigation. Check the committed loader again
    // after obtaining the world before executing anything in it.
    const { frameTree } = await cdp.send(frame.session, 'Page.getFrameTree');
    const pending = [frameTree];
    while (pending.length && pending.at(-1).frame.id !== frame.id) {
      pending.push(...(pending.pop().childFrames || []));
    }
    const live = pending.at(-1)?.frame;
    if (!live || live.loaderId !== record.loaderId || live.securityOrigin !== record.origin) throw staleReference();
    // The scoped CDP session owns the renderer's handles throughout the call.
    return work({
      assertAccess,
      async dispatchKey(event) {
        assertAccess();
        return cdp.send(frame.session, 'Input.dispatchKeyEvent', event);
      },
      async evaluate(expression) {
        assertAccess();
        const { result, exceptionDetails } = await cdp.send(frame.session, 'Runtime.evaluate', {
          expression, contextId: executionContextId, returnByValue: true,
        });
        assertAccess();
        if (exceptionDetails) throw new Error('无法在 iframe 中检查结果');
        return result.value;
      },
      async resolve(target) {
        if (!sameNativeDocument(record, target) || target.nodeId === null) throw staleReference();
        assertAccess();
        const { object } = await cdp.send(frame.session, 'DOM.resolveNode', {
          backendNodeId: target.nodeId, executionContextId, objectGroup: 'pi-studio-frame-action',
        }).catch(() => { throw staleReference(); });
        if (!object?.objectId) throw staleReference();
        return object.objectId;
      },
      async call(objectId, functionDeclaration, args = [], onInput) {
        assertAccess();
        onInput?.('unknown');
        const { result, exceptionDetails } = await cdp.send(frame.session, 'Runtime.callFunctionOn', {
          objectId, functionDeclaration, arguments: args.map(value => ({ value })), returnByValue: true,
        });
        if (exceptionDetails || !result?.value) throw new Error('iframe 控件操作未返回结果');
        if (result.value.input) onInput?.(result.value.input);
        if (result.value.stale) throw staleReference();
        assertAccess();
        return result.value;
      },
    });
  });
}

async function withScreenshotFrameAccess(contents, capture) {
  const state = referenceState(contents);
  const revision = state.frameRevision;
  const assertAccess = () => {
    const main = contents.mainFrame;
    assertSiteActionAllowed(main.url, 'read');
    for (const frame of main.framesInSubtree) {
      if (frame !== main) assertFrameSiteActionAllowed(main.origin, frame.origin, 'read');
    }
  };
  assertAccess();
  const result = await capture();
  if (revision !== state.frameRevision) throw new Error('截图期间页面或 iframe 已导航，请重新截图');
  assertAccess();
  return result;
}

function simpleText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
}

function nativeStates(node) {
  const states = [];
  for (const { name, value } of node.properties || []) {
    if (['disabled', 'expanded', 'focused', 'required', 'selected'].includes(name) && value.value === true) states.push(name);
    if (name === 'checked' && [true, 'true', 'mixed'].includes(value.value)) states.push(value.value === 'mixed' ? 'mixed' : 'checked');
  }
  return states;
}

async function sessionViewport(cdp, session) {
  const frameId = session === cdp.rootSession ? cdp.root.id : cdp.sessions.get(session)?.targetId;
  if (!frameId) throw staleReference();
  const { executionContextId } = await cdp.send(session, 'Page.createIsolatedWorld', {
    frameId, worldName: 'pi-studio-accessibility',
  });
  const { result } = await cdp.send(session, 'Runtime.evaluate', {
    expression: '({ clientWidth: innerWidth, clientHeight: innerHeight })',
    contextId: executionContextId,
    returnByValue: true,
  });
  return result.value;
}

function viewportFor(cdp, session, layouts) {
  if (!layouts.has(session)) layouts.set(session, sessionViewport(cdp, session));
  return layouts.get(session);
}

async function intersectsViewport(cdp, frame, nodeId, layouts) {
  const [{ clientWidth, clientHeight }, { quads }] = await Promise.all([
    viewportFor(cdp, frame.session, layouts),
    cdp.send(frame.session, 'DOM.getContentQuads', { backendNodeId: nodeId }).catch(() => ({ quads: [] })),
  ]);
  return quads.some(([x1, y1, x2, y2, x3, y3, x4, y4]) => Math.min(x1, x2, x3, x4) < clientWidth
    && Math.max(x1, x2, x3, x4) >= 0 && Math.min(y1, y2, y3, y4) < clientHeight && Math.max(y1, y2, y3, y4) >= 0);
}

async function readSelector(cdp, frame, selector, pagination = false) {
  const { executionContextId } = await cdp.send(frame.session, 'Page.createIsolatedWorld', {
    frameId: frame.id, worldName: 'pi-studio-accessibility',
  });
  const arg = JSON.stringify(selector);
  const expression = pagination
    ? `(${paginationControl.toString()})(${arg}, ${Boolean(frame.parentId)}, ${pagination === 'load_more'}).node || null` : `document.querySelector(${arg})`;
  const { result, exceptionDetails } = await cdp.send(frame.session, 'Runtime.evaluate', {
    expression, contextId: executionContextId,
  });
  if (exceptionDetails) throw new Error('原生无障碍快照的 selector 无效');
  if (!result.objectId) throw new Error(pagination ? '下一页控件已变化或无法点击' : '原生无障碍快照找不到匹配 selector 的元素');
  try {
    const { node } = await cdp.send(frame.session, 'DOM.describeNode', { objectId: result.objectId });
    return node.backendNodeId;
  } finally {
    await cdp.send(frame.session, 'Runtime.releaseObject', { objectId: result.objectId }).catch(() => {});
  }
}

async function captureAccessibilitySnapshot(contents, options) {
  const state = referenceState(contents);
  const captureFrames = options.includeIframes || Boolean(options.frameRef);
  const captureRevision = () => captureFrames ? state.frameRevision : state.mainRevision;
  const revision = captureRevision();
  let budget = options.maxNodes;
  let truncated = false;
  const refs = {};
  const warnings = [];
  const layouts = new Map();
  const takeNode = () => {
    if (budget > 0) {
      budget -= 1;
      return true;
    }
    truncated = true;
    return false;
  };
  const addRef = (frame, nodeId, data) => {
    const ref = rememberReference(state, frame, nodeId, options.allocateRef, data.name);
    refs[ref] = data;
    return ref;
  };
  return withFrameCdp(contents, options.tabId, { includeIframes: captureFrames }, async (cdp) => {
    assertFrameAccess(cdp, cdp.root, 'read');
    const seen = new Set();
    const readFrame = async (frame, selector) => {
      assertFrameAccess(cdp, frame, 'read');
      seen.add(frame);
      const selected = selector ? await readSelector(cdp, frame, selector) : undefined;
      const { nodes } = await cdp.send(frame.session, 'Accessibility.getFullAXTree', { frameId: frame.id });
      if (captureRevision() !== revision) throw staleReference();
      const liveNodes = new Set(nodes.map(node => node.backendDOMNodeId));
      for (const [ref, record] of state.byRef) {
        if (record.frameId === frame.id && record.nodeId !== null && !liveNodes.has(record.nodeId)) {
          state.byRef.delete(ref);
          state.byNode.delete(record.key);
        }
      }
      const byId = new Map(nodes.map(node => [node.nodeId, node]));
      const root = selected ? nodes.find(node => node.backendDOMNodeId === selected) : nodes[0];
      if (selected && !root) throw new Error('匹配元素没有出现在原生无障碍树中');
      async function project(node, depth) {
        if (!node || depth > 32) return [];
        if (budget <= 0) { truncated = true; return []; }
        const role = simpleText(node.role?.value).toLowerCase();
        // Child documents are collected separately after checking their origins.
        if (role === 'iframe' || role === 'inlinetextbox') return [];
        const interactive = role !== 'rootwebarea' && (INTERACTIVE_ROLES.has(role)
          || (node.properties || []).some(prop => prop.name === 'focusable' && prop.value.value));
        const show = !node.ignored && (!options.interactiveOnly || interactive || ['heading', 'rootwebarea'].includes(role));
        let entry;
        if (show && (!options.viewportOnly || !node.backendDOMNodeId || role === 'rootwebarea'
          || await intersectsViewport(cdp, frame, node.backendDOMNodeId, layouts))) {
          if (!takeNode()) return [];
          const name = simpleText(node.name?.value);
          const states = nativeStates(node);
          entry = { role, name, ...(states.length ? { states } : {}) };
          if (interactive && node.backendDOMNodeId) {
            entry.ref = addRef(frame, node.backendDOMNodeId, { ...entry, frameOrigin: frameOrigin(frame.securityOrigin), native: true });
          }
        }
        const children = [];
        for (const id of node.childIds || []) children.push(...await project(byId.get(id), depth + 1));
        if (!entry) return children;
        if (children.length) entry.children = children;
        return [entry];
      }
      return project(root, 0);
    };

    async function describeChildFrames(parent) {
      const children = [];
      for (const frame of cdp.frames.values()) {
        if (frame.parentId !== parent.id) continue;
        if (options.viewportOnly) {
          const owner = await cdp.send(parent.session, 'DOM.getFrameOwner', { frameId: frame.id }).catch(() => null);
          if (!owner || !await intersectsViewport(cdp, parent, owner.backendNodeId, layouts)) continue;
        }
        if (!takeNode()) break;
        const origin = frameOrigin(frame.securityOrigin);
        const wrapper = { role: 'iframe', name: origin || '不透明来源', frameOrigin: origin, native: true };
        const ref = addRef(frame, null, wrapper);
        const entry = { ...wrapper, ref };
        try {
          assertFrameAccess(cdp, frame, 'read');
        } catch (error) {
          if (!['site_policy_deny', 'site_policy_ask'].includes(error.code)) throw error;
          entry.states = [error.code === 'site_policy_deny' ? 'read-denied' : 'read-not-authorized'];
          refs[ref] = { ...wrapper, states: entry.states };
        }
        children.push({ frame, entry });
      }
      return children;
    }

    async function readChildren(children) {
      for (const { frame, entry } of children) {
        if (entry.states) continue;
        if (budget <= 0) { truncated = true; break; }
        const next = await describeChildFrames(frame);
        entry.children = [...await readFrame(frame), ...await readChildren(next)];
      }
      return children.map(({ entry }) => entry);
    }

    let selectedFrame = cdp.root;
    if (options.frameRef) {
      const record = state.byRef.get(options.frameRef);
      if (!record || record.nodeId !== null) throw staleReference();
      selectedFrame = resolveReference(state, cdp.frames, record);
    }
    assertFrameAccess(cdp, selectedFrame, 'read');
    const children = options.includeIframes && !options.selector ? await describeChildFrames(selectedFrame) : [];
    const tree = await readFrame(selectedFrame, options.selector);
    tree.push(...await readChildren(children));
    if (captureRevision() !== revision) throw staleReference();
    for (const frame of seen) assertFrameAccess(cdp, frame, 'read');
    if (Object.values(refs).some(ref => ref.states?.some(status => status.startsWith('read-')))) {
      warnings.push('部分 iframe 需要按框自身来源授权读取，详见 iframe 条目');
    }
    return {
      url: contents.getURL(), title: contents.getTitle(), mode: 'ax', viewportOnly: options.viewportOnly,
      tree, refs, truncated, warnings,
    };
  });
}

function boundaryFor(cdp, childSession) {
  const owner = cdp.sessions.get(childSession);
  const parent = owner && cdp.frames.get(owner.frameId);
  if (!parent) throw staleReference();
  return { parent, frameId: owner.targetId };
}

async function frameBoundaries(cdp, session) {
  const boundaries = [];
  while (session !== cdp.rootSession) {
    const { parent, frameId } = boundaryFor(cdp, session);
    const owner = await cdp.send(parent.session, 'DOM.getFrameOwner', { frameId });
    const { model } = await cdp.send(parent.session, 'DOM.getBoxModel', { backendNodeId: owner.backendNodeId });
    // Page.getLayoutMetrics in an OOPIF may report the outer page dimensions.
    const viewport = await sessionViewport(cdp, session);
    boundaries.push({ parent, nodeId: owner.backendNodeId, quad: model.content, viewport });
    session = parent.session;
  }
  return boundaries;
}

function pointInParent(point, { quad, viewport }) {
  const u = point.x / viewport.clientWidth;
  const v = point.y / viewport.clientHeight;
  const [x1, y1, x2, y2, x3, y3, x4, y4] = quad;
  const dx1 = x2 - x3;
  const dx2 = x4 - x3;
  const dy1 = y2 - y3;
  const dy2 = y4 - y3;
  const dx3 = x1 - x2 + x3 - x4;
  const dy3 = y1 - y2 + y3 - y4;
  const det = dx1 * dy2 - dx2 * dy1;
  if (!det || !Number.isFinite(u) || !Number.isFinite(v)) return null;
  // Map the frame viewport into its potentially transformed content quad.
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  const divisor = 1 + g * u + h * v;
  if (!divisor) return null;
  return {
    x: (x1 + (x2 - x1 + g * x2) * u + (x4 - x1 + h * x4) * v) / divisor,
    y: (y1 + (y2 - y1 + g * y2) * u + (y4 - y1 + h * y4) * v) / divisor,
  };
}

async function nodeForPoint(cdp, session, point) {
  return cdp.send(session, 'DOM.getNodeForLocation', { x: Math.round(point.x), y: Math.round(point.y) }).catch(() => null);
}

async function routePoint(cdp, boundaries, point) {
  for (const boundary of boundaries) {
    point = pointInParent(point, boundary);
    if (!point) return null;
    const hit = await nodeForPoint(cdp, boundary.parent.session, point);
    if (hit?.frameId !== boundary.parent.id || hit.backendNodeId !== boundary.nodeId) return null;
  }
  return { x: Math.round(point.x), y: Math.round(point.y) };
}

async function openPointerTarget(cdp, frame, nodeId, selector, loadMore) {
  const { executionContextId } = await cdp.send(frame.session, 'Page.createIsolatedWorld', {
    frameId: frame.id, worldName: 'pi-studio-accessibility',
  });
  const objectGroup = 'pi-studio-frame-click';
  async function resolveNode(backendNodeId) {
    const { object } = await cdp.send(frame.session, 'DOM.resolveNode', { backendNodeId, executionContextId, objectGroup });
    return object.objectId;
  }
  const target = await resolveNode(nodeId);
  return {
    async check(hitNodeId) {
      const hit = hitNodeId === nodeId ? target : await resolveNode(hitNodeId);
      const { result } = await cdp.send(frame.session, 'Runtime.callFunctionOn', {
        objectId: target,
        arguments: [{ objectId: hit }],
        returnByValue: true,
        functionDeclaration: `function (hit) {
          if (!this.isConnected) return { stale: true };
          const pager = ${selector ? `(${paginationControl.toString()})(${JSON.stringify(selector)}, ${Boolean(frame.parentId)}, ${Boolean(loadMore)})` : 'null'};
          if (pager && pager.node !== this) return { changed: true };
          const tag = this.localName;
          const parent = (node) => node.parentElement || node.getRootNode().host;
          for (let node = this; node; node = parent(node)) {
            if (node.matches(':disabled, [aria-disabled="true"], [inert]')) return { disabled: true };
          }
          if (hit.nodeType !== Node.ELEMENT_NODE) hit = hit.parentElement;
          if (hit?.localName === 'iframe' || hit?.localName === 'frame') return { tag, clickable: false };
          for (let node = hit; node; node = parent(node)) {
            if (node === this || node.control === this) return { tag, clickable: true, destinationOrigin: pager?.destinationOrigin };
          }
          return { tag, clickable: false };
        }`,
      });
      if (result.value?.stale) throw staleReference();
      if (result.value?.changed) throw new Error('下一页控件已变化或不再唯一');
      if (result.value?.disabled) throw new Error('目标处于禁用或不可交互状态');
      if (result.value?.destinationOrigin) {
        assertFrameSiteActionAllowed(cdp.root.securityOrigin, result.value.destinationOrigin, 'read');
        assertFrameSiteActionAllowed(cdp.root.securityOrigin, result.value.destinationOrigin, 'act');
      }
      return result.value;
    },
  };
}

async function clickFramePointer(cdp, state, frame, record, { button, doubleClick, beforeInput, beforePress, onInput, selector, loadMore }) {
  const assertTrustedTarget = () => {
    resolveReference(state, cdp.frames, record);
    assertFrameAccess(cdp, cdp.root, 'act');
    if (record.isChild || selector) assertFrameAccess(cdp, cdp.root, 'read');
    if (selector && record.isChild) assertFrameAccess(cdp, frame, 'read');
    assertFrameAccess(cdp, frame, 'act');
  };
  assertTrustedTarget();
  const target = await openPointerTarget(cdp, frame, record.nodeId, selector, loadMore);
  // Detaching the scoped CDP session releases handles even when the click replaces its renderer.
  const targetState = await target.check(record.nodeId);
  if (targetState?.tag === 'select') throw new Error('原生下拉框请使用普通 DOM 快照和选择工具');
  // Bring frame owners into view from outside to inside before computing the pointer path.
  const owners = [];
  for (let node = frame; node.parentId;) {
    const parent = cdp.frames.get(node.parentId);
    if (!parent) throw staleReference();
    owners.unshift({ parent, frameId: node.id });
    node = parent;
  }
  for (const { parent, frameId } of owners) {
    const owner = await cdp.send(parent.session, 'DOM.getFrameOwner', { frameId });
    await cdp.send(parent.session, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: owner.backendNodeId });
  }
  await cdp.send(frame.session, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: record.nodeId });
  const { quads } = await cdp.send(frame.session, 'DOM.getContentQuads', { backendNodeId: record.nodeId });
  for (const [x1, y1, x2, y2, x3, y3, x4, y4] of quads) {
    const point = { x: (x1 + x2 + x3 + x4) / 4, y: (y1 + y2 + y3 + y4) / 4 };
    const belongsToTarget = async () => {
      const hit = await nodeForPoint(cdp, frame.session, point);
      return hit?.frameId === frame.id && (await target.check(hit.backendNodeId))?.clickable;
    };
    if (!await belongsToTarget()) continue;
    const topPoint = await routePoint(cdp, await frameBoundaries(cdp, frame.session), point);
    if (!topPoint) continue;
    assertTrustedTarget();
    beforeInput();
    await cdp.send(cdp.rootSession, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...topPoint });
    if (beforePress) await beforePress();
    const afterMove = await routePoint(cdp, await frameBoundaries(cdp, frame.session), point);
    if (!afterMove || Math.hypot(topPoint.x - afterMove.x, topPoint.y - afterMove.y) > 1 || !await belongsToTarget()) {
      throw Object.assign(new Error('目标在指针移动后被遮挡或移动，请重新确认页面'), { code: 'browser_target_blocked' });
    }
    for (let clickCount = 1; clickCount <= (doubleClick ? 2 : 1); clickCount += 1) {
      assertTrustedTarget();
      beforeInput();
      const event = { button, clickCount, ...afterMove };
      if (clickCount === 1) onInput?.('unknown');
      await cdp.send(cdp.rootSession, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...event });
      await cdp.send(cdp.rootSession, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...event });
      onInput?.('dispatched');
    }
    return { ok: true, ...afterMove, tag: targetState.tag, name: record.name, frameOrigin: frameOrigin(frame.securityOrigin) };
  }
  throw Object.assign(new Error('目标元素被页面或 iframe 上的浮层遮挡，或者无法接收点击'), { code: 'browser_target_blocked' });
}

async function clickNativeReference(contents, tabId, record, options) {
  const state = referenceState(contents);
  if (record.nodeId === null) throw new Error('iframe 编号用于框内快照，请使用框内控件的编号点击');
  return withFrameCdp(contents, tabId, { includeIframes: record.isChild }, cdp => {
    const frame = resolveReference(state, cdp.frames, record);
    return clickFramePointer(cdp, state, frame, record, options);
  });
}

async function clickNativePagination(contents, tabId, frameReference, selector, options) {
  const state = referenceState(contents);
  const revision = frameReference ? state.frameRevision : state.mainRevision;
  return withFrameCdp(contents, tabId, { includeIframes: Boolean(frameReference), frameTreeTimeoutMs: PAGINATION_FRAME_TREE_MS }, async cdp => {
    const frame = frameReference ? resolveReference(state, cdp.frames, frameReference) : cdp.root;
    assertFrameAccess(cdp, cdp.root, 'read');
    assertFrameAccess(cdp, cdp.root, 'act');
    assertFrameAccess(cdp, frame, 'act');
    const anchor = frameReference && !options.loadMore && await paginationFrameAnchor(cdp, frame);
    const nodeId = await readSelector(cdp, frame, selector, options.loadMore ? 'load_more' : 'next');
    const record = {
      frameId: frame.id, loaderId: frame.loaderId, origin: frame.securityOrigin, isChild: Boolean(frame.parentId),
      nodeId, revision, name: '下一页',
    };
    await clickFramePointer(cdp, state, frame, record, { ...options, button: 'left', doubleClick: false, selector });
    return anchor;
  });
}

// Frame IDs survive document and renderer swaps. Bind the owner in each
// ancestor document as well so a sibling or a replacement iframe cannot qualify.
async function paginationFrameAnchor(cdp, frame) {
  const owners = [];
  for (let node = frame; node.parentId;) {
    const parent = cdp.frames.get(node.parentId);
    if (!parent) throw staleReference();
    const { backendNodeId } = await cdp.send(parent.session, 'DOM.getFrameOwner', { frameId: node.id });
    owners.push([parent.id, parent.loaderId, backendNodeId]);
    node = parent;
  }
  return { frameId: frame.id, owners: JSON.stringify(owners) };
}

async function refreshPaginationFrame(contents, tabId, anchor, allocateRef) {
  const state = referenceState(contents);
  const revision = state.frameRevision;
  return withFrameCdp(contents, tabId, { frameTreeTimeoutMs: PAGINATION_FRAME_TREE_MS }, async cdp => {
    const frame = cdp.frames.get(anchor.frameId);
    if (!frame) throw new Error('正在等待原 iframe 重新就绪');
    if (!frame.parentId || (await paginationFrameAnchor(cdp, frame)).owners !== anchor.owners) {
      throw Object.assign(new Error('原 iframe 的嵌入路径已变化'), { code: 'pagination_scope_changed' });
    }
    if (state.frameRevision !== revision) throw new Error('iframe 正在切换文档');
    assertFrameAccess(cdp, cdp.root, 'read');
    assertFrameAccess(cdp, cdp.root, 'act');
    assertFrameAccess(cdp, frame, 'act');
    const ref = rememberReference(state, frame, null, allocateRef, frameOrigin(frame.securityOrigin));
    return { ref, record: state.byRef.get(ref) };
  });
}

module.exports = {
  assertFocusedFrameAct, captureAccessibilitySnapshot, clickNativePagination, clickNativeReference, readNativeRef, refreshPaginationFrame, sameNativeDocument,
  withNativeFrame, withScreenshotFrameAccess,
};
