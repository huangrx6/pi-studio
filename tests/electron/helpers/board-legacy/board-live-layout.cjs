'use strict';

// Pure, deterministic incremental layout engine for live-streaming board scenes.
// Stage 1 (streaming): locks group regions and appends nodes into fixed slots so
// already-rendered elements never jump as new :::board ops arrive.
// Stage 2 (settled): refines the completed semantic graph via board-composition.cjs
// and validates against BoardScene v2 before persistence.

const { $defs } = require('../../../../electron/main/domains/team/board-scene.v2.schema.json');
const { cleanStr } = require('../../../../electron/main/domains/team/board-input.cjs');
const { composeScene, normalizeTone, normalizeShape } = require('../../../../electron/main/domains/team/board-composition.cjs');
const { parseBoardScene } = require('../../../../electron/main/domains/team/board-scene.cjs');

const ICON_SET = new Set($defs.iconName.enum);
const AUTO_GROUP_TONES = ['accent', 'teal', 'violet', 'warning', 'positive'];
const MAX_GROUPS = 6;
const MAX_NODES = 18;
const MAX_LINKS = 32;

const bounds = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const norm = (value, size) => Number(bounds(value / size, 0, 1).toFixed(5));

function safeElementId(prefix, raw, fallbackIndex) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^[^a-zA-Z]+/, '');
  const body = cleaned ? cleaned.slice(0, 26) + '_' + fallbackIndex : String(fallbackIndex);
  return `${prefix}_${body}`.slice(0, 36);
}

function createLiveBoardState() {
  return {
    initialized: false,
    skipped: false,
    title: '',
    alt: '',
    layout: 'columns', // 'columns' | 'rows' | 'flow'
    groups: [],        // [{ id, label, tone, elementId }]
    groupIndex: new Map(), // raw id or label -> group object
    nodes: [],         // [{ id, label, detail?, group?, tone?, icon?, shape, emphasis, elementId }]
    nodeIndex: new Map(),  // raw id or label -> node object
    links: [],         // [{ id, from, to, label?, dashed?, tone? }]
    takeaway: '',
    opCount: 0,
    version: 0,
  };
}

function resolveGroup(state, rawGroup) {
  const key = cleanStr(rawGroup, 36);
  if (!key) return null;
  const hit = state.groupIndex.get(key);
  if (hit) return hit;
  if (state.groups.length >= MAX_GROUPS) return null;
  const idx = state.groups.length;
  const tone = AUTO_GROUP_TONES[idx % AUTO_GROUP_TONES.length];
  const group = {
    id: key,
    label: key,
    tone,
    elementId: safeElementId('g', key, idx + 1),
  };
  state.groups.push(group);
  state.groupIndex.set(key, group);
  return group;
}

function addGroup(state, raw) {
  if (!raw || typeof raw !== 'object' || state.groups.length >= MAX_GROUPS) return false;
  const label = cleanStr(raw.label || raw.title || raw.name, 36);
  const id = cleanStr(raw.id, 36) || label;
  if (!id || !label) return false;
  const existing = state.groupIndex.get(id) || state.groupIndex.get(label);
  if (existing) {
    existing.label = label;
    const tone = normalizeTone(raw.tone);
    if (tone) existing.tone = tone;
    return true;
  }
  const idx = state.groups.length;
  const tone = normalizeTone(raw.tone) || AUTO_GROUP_TONES[idx % AUTO_GROUP_TONES.length];
  const group = {
    id,
    label,
    tone,
    elementId: safeElementId('g', id, idx + 1),
  };
  state.groups.push(group);
  state.groupIndex.set(id, group);
  state.groupIndex.set(label, group);
  return true;
}

function applyLiveBoardOp(state, op) {
  if (!op || typeof op !== 'object') return false;
  const kind = typeof op.op === 'string' ? op.op.trim().toLowerCase() : '';
  if (!kind) return false;

  if (kind === 'skip') {
    state.skipped = true;
    state.opCount += 1;
    state.version += 1;
    return true;
  }

  if (kind === 'init') {
    const title = cleanStr(op.title || op.alt, 144);
    if (title) state.title = title;
    const alt = cleanStr(op.alt, 240);
    if (alt) state.alt = alt;
    const layout = typeof op.layout === 'string' ? op.layout.trim().toLowerCase() : '';
    if (layout === 'columns' || layout === 'rows' || layout === 'flow') {
      state.layout = layout;
    }
    if (Array.isArray(op.groups)) {
      for (const g of op.groups) addGroup(state, g);
    }
    if (!state.groups.length && !layout) {
      state.layout = 'flow';
    }
    state.initialized = true;
    state.skipped = false;
    state.opCount += 1;
    state.version += 1;
    return true;
  }

  if (kind === 'group') {
    if (!addGroup(state, op)) return false;
    state.initialized = true;
    state.skipped = false;
    state.opCount += 1;
    state.version += 1;
    return true;
  }

  if (kind === 'node') {
    const label = cleanStr(op.label || op.title || op.name, 36);
    if (!label) return false;
    const rawId = cleanStr(op.id, 36) || label;
    const existing = state.nodeIndex.get(rawId);
    const groupObj = op.group ? resolveGroup(state, op.group) : null;
    const detail = cleanStr(op.detail || op.subtitle || op.description, 64);
    const tone = normalizeTone(op.tone);
    const rawIcon = cleanStr(op.icon, 36);
    const icon = rawIcon && ICON_SET.has(rawIcon) ? rawIcon : undefined;
    const shape = normalizeShape(op.shape) || 'rounded';
    const emphasis = op.emphasis === true;

    if (existing) {
      existing.label = label;
      if (detail) existing.detail = detail;
      if (tone) existing.tone = tone;
      if (icon) existing.icon = icon;
      if (op.shape) existing.shape = shape;
      if (op.emphasis !== undefined) existing.emphasis = emphasis;
      if (groupObj) existing.group = groupObj.id;
    } else {
      if (state.nodes.length >= MAX_NODES) return false;
      const idx = state.nodes.length + 1;
      const node = {
        id: rawId,
        label,
        ...(detail ? { detail } : {}),
        ...(groupObj ? { group: groupObj.id } : {}),
        ...(tone ? { tone } : {}),
        ...(icon ? { icon } : {}),
        shape,
        emphasis,
        elementId: safeElementId('n', rawId, idx),
      };
      state.nodes.push(node);
      state.nodeIndex.set(rawId, node);
      if (!state.nodeIndex.has(label)) state.nodeIndex.set(label, node);
    }

    if (!state.title) state.title = label;
    state.initialized = true;
    state.skipped = false;
    state.opCount += 1;
    state.version += 1;
    return true;
  }

  if (kind === 'link' || kind === 'edge') {
    if (state.links.length >= MAX_LINKS) return false;
    const from = cleanStr(op.from ?? op.source, 36);
    const to = cleanStr(op.to ?? op.target, 36);
    if (!from || !to || from === to) return false;
    const label = cleanStr(op.label, 26);
    const tone = normalizeTone(op.tone);
    const dashed = op.dashed === true;
    const dup = state.links.some(l => l.from === from && l.to === to && (l.label || '') === (label || ''));
    if (dup) return false;
    const idx = state.links.length + 1;
    state.links.push({
      id: safeElementId('a', `${from}_${to}`, idx),
      from,
      to,
      ...(label ? { label } : {}),
      ...(dashed ? { dashed: true } : {}),
      ...(tone ? { tone } : {}),
    });
    state.opCount += 1;
    state.version += 1;
    return true;
  }

  if (kind === 'takeaway') {
    const text = cleanStr(op.text || op.label, 78);
    if (!text) return false;
    state.takeaway = text;
    state.initialized = true;
    state.skipped = false;
    state.opCount += 1;
    state.version += 1;
    return true;
  }

  return false;
}

function makeRect(x, y, w, h, W, H) {
  const rx = bounds(x, 0, W - 2);
  const ry = bounds(y, 0, H - 2);
  const rw = bounds(w, 2, W - rx);
  const rh = bounds(h, 2, H - ry);
  return {
    x: norm(rx, W),
    y: norm(ry, H),
    w: norm(rw, W),
    h: norm(rh, H),
  };
}

function makePoint(x, y, W, H) {
  return [norm(x, W), norm(y, H)];
}

function routeEdge(fromBox, toBox, W, H) {
  const fcX = fromBox.x + fromBox.w / 2;
  const fcY = fromBox.y + fromBox.h / 2;
  const tcX = toBox.x + toBox.w / 2;
  const tcY = toBox.y + toBox.h / 2;
  const dx = tcX - fcX;
  const dy = tcY - fcY;
  const pad = 6;

  // Same-column vertical connection
  if (Math.abs(dx) < Math.max(fromBox.w, toBox.w) * 0.45) {
    const down = dy >= 0;
    const fy = down ? fromBox.y + fromBox.h + pad : fromBox.y - pad;
    const ty = down ? toBox.y - pad : toBox.y + toBox.h + pad;
    return {
      from: makePoint(fcX, fy, W, H),
      to: makePoint(tcX, ty, W, H),
    };
  }

  // Horizontal / cross-column connection
  const right = dx >= 0;
  const fx = right ? fromBox.x + fromBox.w + pad : fromBox.x - pad;
  const tx = right ? toBox.x - pad : toBox.x + toBox.w + pad;
  const midX = (fx + tx) / 2;

  if (Math.abs(dy) < 28) {
    return {
      from: makePoint(fx, fcY, W, H),
      to: makePoint(tx, tcY, W, H),
    };
  }

  return {
    from: makePoint(fx, fcY, W, H),
    to: makePoint(tx, tcY, W, H),
    route: [
      makePoint(midX, fcY, W, H),
      makePoint(midX, tcY, W, H),
    ],
  };
}

// Stage 1: Zero-jank streaming layout.
// Group regions and canvas dimensions stay locked from `init` so existing cards
// never jump when new nodes stream in.
function buildStreamingScene(state) {
  if (!state || state.skipped) return null;
  if (!state.initialized && state.nodes.length === 0) return null;

  const hasGroups = state.groups.length > 0;
  const isRows = hasGroups && state.layout === 'rows';
  // These bounds encode the topology for the renderer. Reserve new rows
  // before normalizing so elements past the fifth row are never discarded.
  const widest = Math.max(1, ...state.groups.map(g => state.nodes.filter(node =>
    (node.group || (isRows ? state.groups[0] : state.groups.at(-1)).id) === g.id).length));
  const W = !hasGroups ? 1120 : isRows ? Math.max(1280, 64 + widest * 300) : Math.max(1280, state.groups.length * 416);
  const H = !hasGroups ? Math.max(700, 190 + Math.ceil(state.nodes.length / 3) * 126)
    : isRows ? Math.max(820, 180 + state.groups.length * 186) : Math.max(780, 250 + widest * 100);

  const marginX = 32;
  const headerTop = 10;
  const headerH = 62;
  const footerH = 74;
  const contentTop = headerTop + headerH + 14;
  const contentBottom = H - footerH - 14;
  const contentW = W - marginX * 2;
  const contentH = contentBottom - contentTop;

  const elements = [];

  if (state.title) {
    elements.push({
      kind: 'text',
      id: 'heading',
      text: state.title,
      size: 'lg',
      align: 'left',
      ...makeRect(marginX + 2, headerTop, contentW - 4, headerH, W, H),
    });
  }

  const boxRects = new Map(); // node.id -> { x, y, w, h } in logical pixels

  if (hasGroups && !isRows) {
    // Locked vertical columns (Excalidraw region_boxes style).
    const colCount = Math.max(1, Math.min(state.groups.length, MAX_GROUPS));
    const colGap = 20;
    const colW = (contentW - colGap * (colCount - 1)) / colCount;
    const headerClearance = 48;
    const padX = 14;
    const padBottom = 14;
    const cardGapY = 12;

    const buckets = new Map(state.groups.map(g => [g.id, []]));
    for (const node of state.nodes) {
      (buckets.get(node.group) || buckets.get(state.groups.at(-1).id)).push(node);
    }

    state.groups.forEach((group, colIdx) => {
      const gx = marginX + colIdx * (colW + colGap);
      const gy = contentTop;
      const gh = contentH;
      elements.push({
        kind: 'zone',
        id: group.elementId,
        label: group.label,
        tone: group.tone,
        ...makeRect(gx, gy, colW, gh, W, H),
      });

      const members = buckets.get(group.id) || [];
      const innerW = Math.max(80, colW - padX * 2);
      const availH = Math.max(80, gh - headerClearance - padBottom);
      // Lock slot height to 86px for 1..5 cards so early cards never shift;
      // gently compress only if a single column overflows 5 cards.
      const slotCap = Math.max(5, members.length);
      const cardH = members.length <= 5
        ? Math.min(88, (availH - cardGapY * 4) / 5)
        : Math.max(54, (availH - cardGapY * (slotCap - 1)) / slotCap);

      members.forEach((node, rowIdx) => {
        const nx = gx + padX;
        const ny = gy + headerClearance + rowIdx * (cardH + cardGapY);
        const clampedH = Math.max(44, Math.min(cardH, gy + gh - padBottom - ny));
        if (clampedH < 36) return;
        boxRects.set(node.id, { x: nx, y: ny, w: innerW, h: clampedH });
        elements.push({
          kind: 'box',
          id: node.elementId,
          label: node.label,
          ...(node.detail ? { detail: node.detail } : {}),
          shape: node.shape === 'symbol' && !node.icon ? 'rounded' : node.shape,
          ...(node.icon ? { icon: node.icon } : {}),
          ...(node.tone ? { tone: node.tone } : {}),
          ...(node.emphasis ? { emphasis: true } : {}),
          ...makeRect(nx, ny, innerW, clampedH, W, H),
        });
      });
    });

  } else if (hasGroups && isRows) {
    // Locked horizontal swimlane bands.
    const rowCount = Math.max(1, Math.min(state.groups.length, MAX_GROUPS));
    const rowGap = 16;
    const bandH = (contentH - rowGap * (rowCount - 1)) / rowCount;
    const headerClearance = 44;
    const padX = 16;
    const cardGapX = 16;

    const buckets = new Map(state.groups.map(g => [g.id, []]));
    for (const node of state.nodes) {
      const bucket = (node.group && buckets.get(node.group)) || buckets.get(state.groups[0].id);
      if (bucket) bucket.push(node);
    }

    state.groups.forEach((group, rowIdx) => {
      const gx = marginX;
      const gy = contentTop + rowIdx * (bandH + rowGap);
      elements.push({
        kind: 'zone',
        id: group.elementId,
        label: group.label,
        tone: group.tone,
        ...makeRect(gx, gy, contentW, bandH, W, H),
      });

      const members = buckets.get(group.id) || [];
      const slots = Math.max(4, members.length);
      const innerW = contentW - padX * 2;
      const cardW = Math.min(280, (innerW - cardGapX * (slots - 1)) / slots);
      const cardH = Math.max(58, Math.min(96, bandH - headerClearance - 14));
      const ny = gy + headerClearance + Math.max(0, (bandH - headerClearance - 14 - cardH) / 2);

      members.forEach((node, colIdx) => {
        const nx = gx + padX + colIdx * (cardW + cardGapX);
        boxRects.set(node.id, { x: nx, y: ny, w: cardW, h: cardH });
        elements.push({
          kind: 'box',
          id: node.elementId,
          label: node.label,
          ...(node.detail ? { detail: node.detail } : {}),
          shape: node.shape === 'symbol' && !node.icon ? 'rounded' : node.shape,
          ...(node.icon ? { icon: node.icon } : {}),
          ...(node.tone ? { tone: node.tone } : {}),
          ...(node.emphasis ? { emphasis: true } : {}),
          ...makeRect(nx, ny, cardW, cardH, W, H),
        });
      });
    });
  } else {
    // Locked 3-column serpentine flow grid for ungrouped diagrams (0 jank as cards append).
    const cols = 3;
    const gapX = 36;
    const gapY = 30;
    const cardW = (contentW - gapX * (cols - 1)) / cols;
    const cardH = 96;

    state.nodes.forEach((node, i) => {
      const row = Math.floor(i / cols);
      const rawCol = i % cols;
      const col = row % 2 === 1 ? cols - 1 - rawCol : rawCol;
      const nx = marginX + col * (cardW + gapX);
      const ny = contentTop + 12 + row * (cardH + gapY);
      if (ny + cardH > contentBottom + 12) return;
      boxRects.set(node.id, { x: nx, y: ny, w: cardW, h: cardH });
      elements.push({
        kind: 'box',
        id: node.elementId,
        label: node.label,
        ...(node.detail ? { detail: node.detail } : {}),
        shape: node.shape === 'symbol' && !node.icon ? 'rounded' : node.shape,
        ...(node.icon ? { icon: node.icon } : {}),
        ...(node.tone ? { tone: node.tone } : {}),
        ...(node.emphasis ? { emphasis: true } : {}),
        ...makeRect(nx, ny, cardW, cardH, W, H),
      });
    });
  }

  // Materialize only links whose endpoints have BOTH arrived.
  for (const link of state.links) {
    const fromNode = state.nodeIndex.get(link.from);
    const toNode = state.nodeIndex.get(link.to);
    if (!fromNode || !toNode) continue;
    const fromRect = boxRects.get(fromNode.id);
    const toRect = boxRects.get(toNode.id);
    if (!fromRect || !toRect) continue;
    const routed = routeEdge(fromRect, toRect, W, H);
    elements.push({
      kind: 'arrow',
      id: link.id,
      fromId: fromNode.elementId,
      toId: toNode.elementId,
      ...routed,
      ...(link.label ? { label: link.label } : {}),
      ...(link.dashed ? { dashed: true } : {}),
      ...(link.tone ? { tone: link.tone } : {}),
    });
  }

  if (state.takeaway) {
    elements.push({
      kind: 'callout',
      id: 'takeaway',
      text: state.takeaway,
      style: 'highlight',
      tone: 'warning',
      ...makeRect(marginX + 12, H - footerH, contentW - 24, footerH - 14, W, H),
    });
  }

  if (!elements.length) return null;

  return {
    version: 2,
    kind: 'canvas',
    alt: state.alt || state.title || '实时画板图解',
    canvasSize: [Math.min(2400, W), Math.min(2400, H)],
    elements,
  };
}

function toDiagramInput(state) {
  if (!state || state.nodes.length === 0) return null;
  const focusNode = state.nodes.find(n => n.emphasis);
  return {
    kind: 'diagram',
    title: state.title || state.nodes[0].label,
    ...(state.alt ? { alt: state.alt } : {}),
    ...(state.takeaway ? { takeaway: state.takeaway } : {}),
    ...(focusNode ? { focus: focusNode.id } : {}),
    direction: state.layout === 'rows' ? 'TB' : state.layout === 'columns' ? 'LR' : 'auto',
    ...(state.groups.length ? {
      groups: state.groups.map(g => ({
        id: g.id,
        label: g.label,
        ...(g.tone ? { tone: g.tone } : {}),
      })),
    } : {}),
    nodes: state.nodes.map(n => ({
      id: n.id,
      label: n.label,
      ...(n.detail ? { detail: n.detail } : {}),
      ...(n.group ? { group: n.group } : {}),
      ...(n.tone ? { tone: n.tone } : {}),
      ...(n.icon ? { icon: n.icon } : {}),
      ...(n.shape ? { shape: n.shape } : {}),
    })),
    ...(state.links.length ? {
      links: state.links
        .filter(l => state.nodeIndex.has(l.from) && state.nodeIndex.has(l.to))
        .map(l => ({
          from: state.nodeIndex.get(l.from).id,
          to: state.nodeIndex.get(l.to).id,
          ...(l.label ? { label: l.label } : {}),
          ...(l.dashed ? { dashed: true } : {}),
          ...(l.tone ? { tone: l.tone } : {}),
        })),
    } : {}),
  };
}

// Stage 2: Final settle pass at turn completion.
// Uses board-composition.cjs for optimal de-crossed group ordering & obstacle-avoiding
// channel routing, falling back to the validated streaming scene if needed.
function buildSettledScene(state) {
  if (!state || state.skipped || state.nodes.length === 0) return null;
  const input = toDiagramInput(state);
  if (input) {
    const composed = composeScene(input, { tolerateQuirks: true });
    if (composed) {
      const validated = parseBoardScene(composed, { fresh: true });
      if (validated) return validated;
    }
  }
  const streamed = buildStreamingScene(state);
  if (!streamed) return null;
  return parseBoardScene(streamed, { fresh: true });
}

module.exports = {
  createLiveBoardState,
  applyLiveBoardOp,
  buildStreamingScene,
  buildSettledScene,
  toDiagramInput,
};
