'use strict';

const canvasSchema = require('./board-scene.v2.schema.json');
const { redactString } = require('../logs/index.cjs');
const { getCachedSecretValues } = require('../secrets/index.cjs');
const { cleanStr, decimal, parseJsonTolerant, schemaIssue } = require('./board-input.cjs');
const MAX_PATH_POINTS = 512;
const MAX_SCENE_BYTES = 24 * 1024;
// The widget body has a separate 24 KiB UTF-8 cap. JSON escaping can enlarge it.
const MAX_RESPONSE_BYTES = 48 * 1024;
const TEX_COMMANDS = new Set((
  'cos sin tan cot sec csc arcsin arccos arctan sinh cosh tanh log ln exp lim min max frac dfrac tfrac sqrt text ' +
  'mathrm mathbf mathit mathbb operatorname left right big Big alpha beta gamma delta epsilon varepsilon zeta eta ' +
  'theta vartheta iota kappa lambda mu nu xi pi rho sigma tau phi varphi chi psi omega Gamma Delta Theta Lambda ' +
  'Xi Pi Sigma Phi Psi Omega times cdot div pm mp leq geq neq le ge ne approx equiv propto cong sim infty partial ' +
  'nabla int sum prod vec hat bar overline angle circ degree percent cdots ldots to rightarrow leftarrow leftrightarrow ' +
  'Rightarrow Leftarrow Leftrightarrow implies in notin subset subseteq cup cap forall exists emptyset lvert rvert ' +
  'vert lVert rVert Vert quad qquad lbrace rbrace'
).split(' '));

function validFormula(tex) {
  let depth = 0;
  for (const [, command, brace] of tex.matchAll(/\\([A-Za-z]+|.?)|([{}])/g)) {
    if (command !== undefined && !TEX_COMMANDS.has(command) && !/^[ ,;!%{}_|]$/.test(command)) return false;
    if (brace === '{' && ++depth > 8) return false;
    if (brace === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

const ICON_NAMES = new Set(canvasSchema.$defs.iconName.enum);

function safeText(text) {
  return !/(?:[\x00-\x1f\x7f]|<\/?(?:script|svg|iframe|object|embed|style|link|meta|base|form|input|img|video|audio|body|html|head|math|a|div|span|p|button|textarea|select|details|dialog|template|noscript|frame|frameset|applet|marquee)\b[^>]*>|<[a-z][a-z0-9-]*\s+[^<>]*=[^<>]*>|(?:\w+:\/\/|javascript:|vbscript:|data:|file:)|(?:^|[\s"'(（：])(?:\/(?:Users|home|tmp|var|etc|opt|usr|System|Library|Applications|private|Volumes|root|proc|dev|mnt|bin|sbin)\/|[A-Za-z]:\\|~\/|\.\.\/)|\{\{secret:|(?:api[_-]?key|password|token)\s*[:=]\s*\S|bearer\s+\S+|\bsk-[a-z0-9_-]{8,})/i.test(text);
}

const DISPLAY_FIELDS = new Set(['title', 'alt', 'label', 'name', 'detail', 'subtitle', 'description', 'text', 'takeaway', 'caption', 'prompt']);
function safeTree(value, fresh, depth = 0) {
  if (depth > 10) return false;
  if (typeof value === 'string') return safeText(value);
  if (typeof value === 'number') return Number.isFinite(value);
  if (!value || typeof value !== 'object') return true;
  for (const [key, child] of Object.entries(value)) {
    // Only fold presentation whitespace in fresh captions. Never rewrite
    // formulas, identifiers, script or stored scenes.
    if (fresh && DISPLAY_FIELDS.has(key) && typeof child === 'string') value[key] = child.replace(/[\r\n\t]+/g, ' ');
    if (!safeTree(value[key], fresh, depth + 1)) return false;
  }
  return true;
}

const MINOR_OVERSHOOT = 0.05;
function clampMinorCoord(value) {
  value = decimal(value);
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  if (value < 0 && value >= -MINOR_OVERSHOOT) return 0;
  if (value > 1 && value <= 1 + MINOR_OVERSHOOT) return 1;
  return value;
}

function repairPoint(value) {
  if (value && !Array.isArray(value) && Object.hasOwn(value, 'x') && Object.hasOwn(value, 'y')) {
    value = [value.x, value.y];
  }
  return Array.isArray(value) && value.length === 2 ? value.map(clampMinorCoord) : value;
}

// Normalize harmless provider quirks (extra properties, tone aliases, missing version,
// invalid/duplicate element IDs, minor edge overshoots <= 5%, unknown icon names) on
// fresh LLM canvas scenes. Security checks (`safeTree`) and gross invalid coords stay strict.
const ELEMENT_ALLOWED_KEYS = Object.freeze(
  Object.fromEntries(
    canvasSchema.$defs.element.oneOf.map(ref => {
      const kind = ref.$ref.split('/').pop();
      return [kind, new Set(Object.keys(canvasSchema.$defs[kind].properties))];
    }),
  ),
);
const CALLOUT_STYLES = new Set(canvasSchema.$defs.callout.properties.style.enum);
const TEXT_SIZES = new Set(canvasSchema.$defs.text.properties.size.enum);
const TEXT_ALIGNS = new Set(canvasSchema.$defs.text.properties.align.enum);
const PATH_CURVES = new Set(canvasSchema.$defs.path.properties.curve.enum);
const PATH_FILLS = new Set(canvasSchema.$defs.path.properties.fill.enum);

function clipField(obj, key, maxLen, required = false) {
  if (!Object.hasOwn(obj, key)) return;
  const cleaned = cleanStr(obj[key], maxLen);
  if (cleaned) obj[key] = cleaned;
  else if (!required) delete obj[key];
}

function repairMinorCanvas(scene) {
  if (!Array.isArray(scene.elements)) return;
  if (scene.version === undefined) scene.version = 2;
  for (const key of Object.keys(scene)) {
    if (!['version', 'kind', 'alt', 'canvasSize', 'elements', 'imageSlot'].includes(key)) delete scene[key];
  }
  if (scene.canvasSize !== undefined) {
    if (Array.isArray(scene.canvasSize) && scene.canvasSize.length === 2) {
      const w = decimal(scene.canvasSize[0]);
      const h = decimal(scene.canvasSize[1]);
      if (typeof w === 'number' && typeof h === 'number' && Number.isFinite(w) && Number.isFinite(h)) {
        scene.canvasSize = [Math.round(Math.min(2400, Math.max(480, w))), Math.round(Math.min(2400, Math.max(480, h)))];
      } else {
        delete scene.canvasSize;
      }
    } else {
      delete scene.canvasSize;
    }
  }
  if (typeof scene.alt !== 'string' || !scene.alt.trim()) {
    const firstText = scene.elements.find(e => typeof e?.label === 'string' || typeof e?.text === 'string');
    scene.alt = cleanStr(firstText?.label, 240) || cleanStr(firstText?.text, 240) || '画板图解';
  }
  clipField(scene, 'alt', 240, true);

  repairItems(scene.elements, scene.imageSlot);
  sanitizeFreeformGeometry(scene.elements, scene.canvasSize);
}

function repairItems(elements, slot) {
  const { normalizeTone, normalizeShape } = require('./board-composition.cjs');
  const usedIds = new Set();
  const makeUniqueId = (rawId, prefix, idx) => {
    let base = typeof rawId === 'string' ? rawId.trim().replace(/[^a-zA-Z0-9_-]/g, '_') : '';
    if (!/^[a-z]/.test(base)) base = `${prefix}_${base || idx}`;
    base = base.slice(0, 32);
    let candidate = base;
    let n = 2;
    while (usedIds.has(candidate)) candidate = `${base.slice(0, 30)}_${n++}`;
    usedIds.add(candidate);
    return candidate;
  };

  const repairList = (list, prefix = '') => {
    if (!Array.isArray(list)) return [];
    const cleaned = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item !== 'object' || typeof item.kind !== 'string') continue;
      const allowedKeys = ELEMENT_ALLOWED_KEYS[item.kind];
      if (!Object.hasOwn(ELEMENT_ALLOWED_KEYS, item.kind)) continue;
      for (const key of Object.keys(item)) {
        if (!allowedKeys.has(key)) delete item[key];
      }
      item.id = makeUniqueId(prefix ? prefix + (item.id || i + 1) : item.id, item.kind, i + 1);
      if ('tone' in item) {
        const tone = normalizeTone(item.tone);
        if (tone) item.tone = tone;
        else delete item.tone;
      }
      for (const key of ['x', 'y', 'w', 'h', 'cx', 'cy', 'rx', 'ry']) {
        if (Object.hasOwn(item, key)) item[key] = decimal(item[key]);
      }
      if (item.kind === 'table' && Array.isArray(item.rows)) {
        item.rows = item.rows.map(row => Array.isArray(row)
          ? row.map(cell => Number.isFinite(cell) ? String(cell) : cell) : row);
      } else if (item.kind === 'box') {
        const shape = normalizeShape(item.shape);
        item.shape = shape || 'rounded';
        if (item.icon !== undefined && !ICON_NAMES.has(item.icon)) {
          delete item.icon;
          if (item.shape === 'symbol') item.shape = 'rounded';
        }
        if (item.shape === 'symbol' && !item.icon) item.shape = 'rounded';
        clipField(item, 'label', 36, true);
        clipField(item, 'detail', 64, false);
      } else if (item.kind === 'zone') {
        if (item.sideLabelWidth !== undefined) {
          const width = decimal(item.sideLabelWidth);
          const { minimum, maximum } = canvasSchema.$defs.zone.properties.sideLabelWidth;
          if (Number.isFinite(width) && width >= minimum && width <= maximum) item.sideLabelWidth = width;
          else delete item.sideLabelWidth;
        }
        clipField(item, 'label', 36, true);
      } else if (item.kind === 'text') {
        clipField(item, 'text', 144, true);
        if (item.size !== undefined && !TEXT_SIZES.has(item.size)) delete item.size;
        if (item.align !== undefined && !TEXT_ALIGNS.has(item.align)) delete item.align;
      } else if (item.kind === 'callout') {
        clipField(item, 'text', 78, true);
        if (!CALLOUT_STYLES.has(item.style)) item.style = 'highlight';
      } else if (item.kind === 'ellipse') {
        clipField(item, 'label', 36, false);
        clipField(item, 'caption', 96, false);
      } else if (item.kind === 'icon') {
        if (!ICON_NAMES.has(item.name)) item.name = 'lightbulb';
        clipField(item, 'label', 36, false);
      } else if (item.kind === 'path') {
        if (item.curve !== undefined && !PATH_CURVES.has(item.curve)) delete item.curve;
        if (item.fill !== undefined && (!PATH_FILLS.has(item.fill) || !item.closed)) delete item.fill;
        clipField(item, 'caption', 96, false);
      } else if (item.kind === 'arrow') {
        clipField(item, 'label', 26, false);
        if (item.via && item.route) delete item.via;
      }
      if ('x' in item && 'w' in item && typeof item.x === 'number' && typeof item.w === 'number') {
        item.x = clampMinorCoord(item.x);
        item.y = clampMinorCoord(item.y);
        if (item.x >= 0 && item.x < 1 && item.w > 0 && item.x + item.w > 1 && item.x + item.w <= 1 + MINOR_OVERSHOOT) {
          item.w = Number(Math.max(0.01, 1 - item.x).toFixed(5));
        }
        if (item.y >= 0 && item.y < 1 && item.h > 0 && item.y + item.h > 1 && item.y + item.h <= 1 + MINOR_OVERSHOOT) {
          item.h = Number(Math.max(0.01, 1 - item.y).toFixed(5));
        }
      }
      if (item.kind === 'ellipse' && typeof item.cx === 'number' && typeof item.rx === 'number') {
        item.cx = clampMinorCoord(item.cx);
        item.cy = clampMinorCoord(item.cy);
        if (item.cx - item.rx < 0 && item.cx - item.rx >= -MINOR_OVERSHOOT) item.rx = Number(Math.max(0.01, item.cx).toFixed(5));
        if (item.cx + item.rx > 1 && item.cx + item.rx <= 1 + MINOR_OVERSHOOT) item.rx = Number(Math.max(0.01, 1 - item.cx).toFixed(5));
        if (item.cy - item.ry < 0 && item.cy - item.ry >= -MINOR_OVERSHOOT) item.ry = Number(Math.max(0.01, item.cy).toFixed(5));
        if (item.cy + item.ry > 1 && item.cy + item.ry <= 1 + MINOR_OVERSHOOT) item.ry = Number(Math.max(0.01, 1 - item.cy).toFixed(5));
      }
      if (item.kind === 'arrow') {
        for (const key of ['from', 'to', 'via', 'labelAt']) {
          if (Object.hasOwn(item, key)) item[key] = repairPoint(item[key]);
        }
        if (Array.isArray(item.route)) item.route = item.route.map(repairPoint);
        if (Array.isArray(item.from) && Array.isArray(item.to) && item.from[0] === item.to[0] && item.from[1] === item.to[1]) {
          continue;
        }
      }
      if (item.kind === 'path' && Array.isArray(item.points)) {
        item.points = item.points.map(repairPoint);
      }
      cleaned.push(item);
    }
    return cleaned;
  };
  if (elements) elements.splice(0, elements.length, ...repairList(elements));
  if (!slot || typeof slot !== 'object' || Array.isArray(slot)) return;
  for (const key of Object.keys(slot)) {
    if (!Object.hasOwn(canvasSchema.$defs.imageSlot.properties, key)) delete slot[key];
  }
  clipField(slot, 'caption', 80, true);
  if (Array.isArray(slot.annotations)) {
    // Diagram element IDs are assigned later by the layout engine.
    slot.annotations = repairList(slot.annotations, elements ? '' : 'annotation_');
  }
}

const textSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function textUnitWidth(text) {
  let total = 0;
  for (const { segment } of textSegmenter.segment(text || '')) {
    total += /^[\x20-\x7e]$/.test(segment) ? 0.6 : 1;
  }
  return total;
}

const FREEFORM_ZONE_PALETTE = ['accent', 'teal', 'warning', 'violet', 'positive'];

// Host-side geometric polish for raw LLM freeform canvas scenes (inspired by Excalidraw region_boxes):
// 1. Respect actual canvasSize instead of assuming 960x540.
// 2. Give multi-zone scenes distinct airy pastel tones when left monochrome.
// 3. Enforce zone header clearance & horizontal containment so cards never cover zone titles or spill outside borders.
// 4. Separate colliding boxes cleanly inside each zone and across peer ungrouped boxes.
// 5. Snap arrow endpoints that stab inside a box cleanly to its outer contour.
function sanitizeFreeformGeometry(elements, canvasSize) {
  const worldW = Array.isArray(canvasSize) && Number.isFinite(canvasSize[0]) ? Math.max(480, canvasSize[0]) : 960;
  const worldH = Array.isArray(canvasSize) && Number.isFinite(canvasSize[1]) ? Math.max(320, canvasSize[1]) : 540;
  const validRect = el => el && typeof el.x === 'number' && typeof el.y === 'number'
    && typeof el.w === 'number' && typeof el.h === 'number'
    && el.x >= 0 && el.y >= 0 && el.w > 0 && el.h > 0 && el.x + el.w <= 1 && el.y + el.h <= 1;

  const zones = elements.filter(el => el?.kind === 'zone' && validRect(el));
  const boxes = elements.filter(el => el?.kind === 'box' && validRect(el));
  if (!boxes.length && !zones.length) return;

  // Give untoned/monochrome multi-zone layouts distinguishable airy pastel tones.
  if (zones.length >= 2) {
    const coloredZones = zones.filter(z => z.tone && z.tone !== 'muted' && z.tone !== 'ink');
    if (coloredZones.length <= 1) {
      zones.forEach((zone, idx) => {
        if (!zone.tone || zone.tone === 'muted' || zone.tone === 'ink') {
          zone.tone = FREEFORM_ZONE_PALETTE[idx % FREEFORM_ZONE_PALETTE.length];
        }
      });
    }
  }

  // Map boxes to their enclosing zone (Excalidraw region_boxes membership).
  const zoneMembers = new Map(zones.map(z => [z, []]));
  const boxZone = new Map();
  for (const box of boxes) {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    let owner = null;
    let bestArea = Infinity;
    for (const zone of zones) {
      const centerInside = cx >= zone.x && cx <= zone.x + zone.w && cy >= zone.y && cy <= zone.y + zone.h;
      const ox = Math.max(0, Math.min(box.x + box.w, zone.x + zone.w) - Math.max(box.x, zone.x));
      const oy = Math.max(0, Math.min(box.y + box.h, zone.y + zone.h) - Math.max(box.y, zone.y));
      const overlapRatio = (box.w * box.h) > 0 ? (ox * oy) / (box.w * box.h) : 0;
      if ((centerInside || overlapRatio >= 0.45) && zone.w * zone.h < bestArea) {
        owner = zone;
        bestArea = zone.w * zone.h;
      }
    }
    if (owner) {
      boxZone.set(box, owner);
      zoneMembers.get(owner).push(box);
    }
  }

  const padX = Math.max(14 / worldW, 0.012);
  const padY = Math.max(12 / worldH, 0.015);
  const headerClearH = Math.max(44 / worldH, 0.068);
  const gapY = Math.max(12 / worldH, 0.014);

  // 1. Expand overly cramped boxes without ever breaking outside their parent zone.
  for (const box of boxes) {
    const parent = boxZone.get(box);
    const neededPx = Math.max(textUnitWidth(box.label) * 17 + 44, textUnitWidth(box.detail) * 12.5 + 40);
    const maxAllowedW = parent
      ? Math.max(0.08, parent.w - padX * 2)
      : 0.42;
    const neededW = Math.min(maxAllowedW, neededPx / worldW);
    if (parent) {
      const minX = parent.x + padX;
      const maxRight = parent.x + parent.w - padX;
      const nextW = Math.min(maxAllowedW, Math.max(box.w, neededW));
      const center = box.x + box.w / 2;
      const nextX = Math.max(minX, Math.min(maxRight - nextW, center - nextW / 2));
      box.x = Number(nextX.toFixed(5));
      box.w = Number(nextW.toFixed(5));
    } else if (box.w < neededW && neededW <= 0.42) {
      const center = box.x + box.w / 2;
      const nextW = Math.min(neededW, 0.96);
      const nextX = Math.max(0.02, Math.min(0.98 - nextW, center - nextW / 2));
      box.x = Number(nextX.toFixed(5));
      box.w = Number(nextW.toFixed(5));
    }
  }

  // 2. Enforce zone header clearance & non-overlapping vertical stacking inside each zone.
  for (const zone of zones) {
    const members = zoneMembers.get(zone) || [];
    if (!members.length) continue;
    const contentTop = zone.sideLabelWidth ? zone.y + padY : zone.y + Math.min(headerClearH, zone.h * 0.28);
    const contentBottom = zone.y + zone.h - padY;
    const availH = Math.max(0.04, contentBottom - contentTop);

    // Group members into horizontal rows when side-by-side, otherwise treat as a vertical stack.
    members.sort((a, b) => (a.y - b.y) || (a.x - b.x));
    const rows = [];
    for (const box of members) {
      const lastRow = rows.at(-1);
      const sameRow = lastRow && Math.abs((box.y + box.h / 2) - (lastRow[0].y + lastRow[0].h / 2)) < Math.min(box.h, lastRow[0].h) * 0.5
        && lastRow.every(peer => Math.min(box.x + box.w, peer.x + peer.w) - Math.max(box.x, peer.x) <= 0.005);
      if (sameRow) lastRow.push(box);
      else rows.push([box]);
    }

    // Ensure total row heights + gaps fit cleanly between contentTop and contentBottom.
    const rowHeights = rows.map(row => Math.max(...row.map(b => b.h)));
    const totalNeeded = rowHeights.reduce((sum, h) => sum + h, 0) + Math.max(0, rows.length - 1) * gapY;
    const minRowH = Math.max(46 / worldH, 0.068);
    let scale = 1;
    let effectiveGap = gapY;
    if (totalNeeded > availH) {
      const tightGap = Math.max(8 / worldH, 0.01);
      const maxHeightsSum = availH - Math.max(0, rows.length - 1) * tightGap;
      const rawSum = rowHeights.reduce((sum, h) => sum + h, 0);
      if (rawSum > 0 && maxHeightsSum > rows.length * minRowH * 0.72) {
        scale = Math.min(1, maxHeightsSum / rawSum);
        effectiveGap = tightGap;
      } else {
        // Grow the zone downward only into unobstructed space below it.
        let floorLimit = 0.98;
        for (const other of elements) {
          if (!other || other === zone || members.includes(other) || !validRect(other)) continue;
          const horizOverlap = Math.min(zone.x + zone.w, other.x + other.w) - Math.max(zone.x, other.x) > 0.01;
          if (horizOverlap && other.y >= zone.y + zone.h - 0.01) {
            floorLimit = Math.min(floorLimit, other.y - 0.012);
          }
        }
        const grownAvail = Math.max(availH, floorLimit - padY - contentTop);
        if (grownAvail > availH) {
          const targetH = Math.min(floorLimit - zone.y, (contentTop - zone.y) + totalNeeded + padY);
          zone.h = Number(Math.max(zone.h, targetH).toFixed(5));
        }
        const finalAvail = Math.max(0.04, zone.y + zone.h - padY - contentTop);
        const finalTightGap = Math.max(6 / worldH, 0.008);
        effectiveGap = finalTightGap;
        scale = rawSum > 0 ? Math.min(1, (finalAvail - Math.max(0, rows.length - 1) * finalTightGap) / rawSum) : 1;
      }
    }

    let cursorY = contentTop;
    const scaledTotal = rowHeights.reduce((sum, h) => sum + h * scale, 0) + Math.max(0, rows.length - 1) * effectiveGap;
    const finalAvail = Math.max(0.04, zone.y + zone.h - padY - contentTop);
    if (scaledTotal < finalAvail - 0.005) {
      // Preserve natural placement when already clear of header; otherwise gently center inside zone body.
      const firstNaturalY = rows[0][0].y;
      cursorY = firstNaturalY >= contentTop && firstNaturalY + scaledTotal <= zone.y + zone.h - padY
        ? firstNaturalY
        : contentTop + (finalAvail - scaledTotal) / 2;
    }
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const rh = rowHeights[r] * scale;
      for (const box of row) {
        const nextH = Math.max(0.02, box.h * scale);
        box.y = Number(Math.min(0.98 - nextH, cursorY + (rh - nextH) / 2).toFixed(5));
        box.h = Number(nextH.toFixed(5));
      }
      cursorY += rh + effectiveGap;
    }
  }

  // 3. Up to 2 gentle separation passes for peer ungrouped boxes that slightly collide.
  const freeBoxes = boxes.filter(b => !boxZone.has(b));
  const pad = 0.012;
  for (let pass = 0; pass < 2; pass++) {
    let moved = false;
    for (let i = 0; i < freeBoxes.length; i++) {
      for (let j = i + 1; j < freeBoxes.length; j++) {
        const a = freeBoxes[i], b = freeBoxes[j];
        const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (ox <= 0 || oy <= 0) continue;
        // Skip intentional nesting (one box covers >70% of the other).
        const interArea = ox * oy;
        const minArea = Math.min(a.w * a.h, b.w * b.h);
        if (minArea > 0 && interArea / minArea > 0.7) continue;
        moved = true;
        if (ox < oy) {
          const push = (ox + pad) / 2;
          const dir = (a.x + a.w / 2) <= (b.x + b.w / 2) ? -1 : 1;
          a.x = Number(Math.max(0.02, Math.min(0.98 - a.w, a.x + dir * push)).toFixed(5));
          b.x = Number(Math.max(0.02, Math.min(0.98 - b.w, b.x - dir * push)).toFixed(5));
        } else {
          const push = (oy + pad) / 2;
          const dir = (a.y + a.h / 2) <= (b.y + b.h / 2) ? -1 : 1;
          a.y = Number(Math.max(0.02, Math.min(0.98 - a.h, a.y + dir * push)).toFixed(5));
          b.y = Number(Math.max(0.02, Math.min(0.98 - b.h, b.y - dir * push)).toFixed(5));
        }
      }
    }
    if (!moved) break;
  }

  // Snap arrow endpoints that terminate inside a box to that box's outer edge.
  const clipToBoxEdge = (pt, target) => {
    for (const box of boxes) {
      if (pt[0] > box.x + 0.008 && pt[0] < box.x + box.w - 0.008 &&
          pt[1] > box.y + 0.008 && pt[1] < box.y + box.h - 0.008) {
        const cx = box.x + box.w / 2;
        const cy = box.y + box.h / 2;
        const dx = target[0] - cx;
        const dy = target[1] - cy;
        if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return pt;
        const tx = Math.abs(dx) > 1e-6 ? (box.w / 2 + 0.006) / Math.abs(dx) : Infinity;
        const ty = Math.abs(dy) > 1e-6 ? (box.h / 2 + 0.006) / Math.abs(dy) : Infinity;
        const t = Math.min(tx, ty);
        const nx = Math.max(0, Math.min(1, cx + dx * t));
        const ny = Math.max(0, Math.min(1, cy + dy * t));
        return [Number(nx.toFixed(5)), Number(ny.toFixed(5))];
      }
    }
    return pt;
  };
  for (const el of elements) {
    if (!el || el.kind !== 'arrow' || !Array.isArray(el.from) || !Array.isArray(el.to)) continue;
    if (el.route != null && !Array.isArray(el.route)) continue;
    const nextFrom = clipToBoxEdge(el.from, el.route?.[0] || el.via || el.to);
    const nextTo = clipToBoxEdge(el.to, el.route?.at(-1) || el.via || el.from);
    if (nextFrom[0] !== nextTo[0] || nextFrom[1] !== nextTo[1]) {
      el.from = nextFrom;
      el.to = nextTo;
    }
  }
}

function canvasIssue({ elements, imageSlot }, assets, cached) {
  const boxes = new Set(elements.filter(item => item.kind === 'box').map(item => item.id));
  const allowed = new Set(assets.map(asset => asset.assetId));
  const ids = new Set();
  let pointCount = 0;
  const within = (start, size) => start + size <= 1 + 1e-9;
  for (const [i, item] of [...elements, ...(imageSlot?.annotations || [])].entries()) {
    const path = i < elements.length ? '/elements/' + i : '/imageSlot/annotations/' + (i - elements.length);
    if (i >= elements.length && item.kind === 'arrow' && !item.label) return path + '/label:required';
    if (ids.has(item.id)) return path + '/id:duplicate';
    ids.add(item.id);
    if (item.w && (!within(item.x, item.w) || !within(item.y, item.h))) return path + ':bounds';
    switch (item.kind) {
      case 'ellipse':
        if (item.cx < item.rx || item.cy < item.ry || !within(item.cx, item.rx) || !within(item.cy, item.ry)) return path + ':bounds';
        break;
      case 'path':
        if (item.fill && !item.closed) return path + '/fill:open_path';
        if (item.curve === 'bezier' && (item.points.length - 1) % 3 !== 0) return path + '/points:bezier';
        pointCount += item.points.length;
        if (pointCount > MAX_PATH_POINTS) return path + '/points:budget';
        break;
      case 'box':
        if (item.shape === 'symbol' && !item.icon) return path + '/icon:required';
        break;
      case 'arrow':
        if ((item.fromId || item.toId) && (i >= elements.length || item.fromId === item.toId
          || !boxes.has(item.fromId) || !boxes.has(item.toId))) return path + ':box_reference';
        if (item.via && item.route) return path + '/route:conflict';
        pointCount += item.route?.length || 0;
        if (pointCount > MAX_PATH_POINTS) return path + '/route:budget';
        if (item.from[0] === item.to[0] && item.from[1] === item.to[1]) return path + ':zero_length';
        break;
      case 'table':
        if (item.rows.some(row => row.length !== item.columns.length)) return path + '/rows:columns';
        break;
      case 'formula':
        if (!validFormula(item.tex)) return path + '/tex:formula';
        break;
      case 'image':
        if (!allowed.has(item.assetId) && !cached) return path + '/assetId:unbound';
        // The renderer only receives pixel data for assets owned by the answer.
        if (!allowed.has(item.assetId)) item.assetId = 'asset_missing';
        break;
    }
  }
  // The model can describe a slot, but only a host generation can bind one.
  if (imageSlot?.assetId) {
    if (!cached) return '/imageSlot/assetId:host_only';
    if (!allowed.has(imageSlot.assetId)) delete imageSlot.assetId;
  }
  return null;
}

// Applied both to provider output and to untrusted cached JSON before IPC.
function parseBoardSceneWithDiagnostic(input, {
  assets = [], allowMissingImages = false, tolerateMinorOvershoot = false, allowSkip = false, requireSlot = false,
} = {}) {
  let parsedKind = '';
  const reject = rejectReason => ({ scene: null, rejectReason, parsedKind });
  try {
    const raw = typeof input === 'string' ? input : JSON.stringify(input);
    if (!raw) return reject('json_parse');
    const bytes = Buffer.byteLength(raw);
    if (bytes > MAX_RESPONSE_BYTES) return reject('size_limit');
    const redaction = { secretValues: getCachedSecretValues() };
    if (redactString(raw, redaction) !== raw) return reject('secret_redacted');
    const fresh = tolerateMinorOvershoot && !allowMissingImages;
    const scene = typeof input === 'string' && !allowMissingImages ? parseJsonTolerant(raw) : JSON.parse(raw);
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return reject('json_parse');
    if (fresh && allowSkip && scene.kind === 'skip' && Object.keys(scene).length === 1) return { skipped: true };
    if (!['canvas', 'series', 'diagram', 'widget', 'html'].includes(scene.kind)) return reject('unknown_kind');
    parsedKind = scene.kind;
    // Check the decoded form too, before removing optional or unrecognized fields.
    if (typeof input === 'string' && raw.includes('\\u')) {
      const decoded = JSON.stringify(scene);
      if (redactString(decoded, redaction) !== decoded) return reject('secret_redacted');
    }
    if (scene.kind === 'widget') {
      if (typeof scene.alt !== 'string' || !safeText(scene.alt)) return reject('widget_alt');
      const candidate = fresh ? { version: 1, kind: 'widget', alt: cleanStr(scene.alt, 240), html: scene.html } : scene;
      let issue = 'compile';
      const widget = require('./board-widget.cjs').parseBoardWidget(candidate, code => { issue = code; });
      return widget ? { scene: widget } : reject('widget_' + issue);
    }
    if (scene.kind === 'html') {
      if (typeof scene.alt !== 'string' || !safeText(scene.alt)) return reject('html_alt');
      const candidate = fresh ? { version: 1, kind: 'html', alt: cleanStr(scene.alt, 240), html: scene.html } : scene;
      let issue = 'compile';
      const htmlCard = require('./board-html-card.cjs').parseBoardHtmlCard(candidate, code => { issue = code; });
      return htmlCard ? { scene: htmlCard } : reject('html_' + issue);
    }
    if (bytes > MAX_SCENE_BYTES) return reject('scene_size_limit');
    if (!safeTree(scene, fresh)) return reject(parsedKind + '_safe_text');
    if (scene.kind === 'diagram' || scene.kind === 'series') {
      if (allowMissingImages) return reject('cached_shorthand');
      if (fresh && scene.kind === 'diagram' && scene.imageSlot) repairItems(null, scene.imageSlot);
      let issue = 'layout';
      const canvas = require('./board-composition.cjs').composeScene(scene, {
        tolerateQuirks: fresh, requireSlot, onReject: code => { issue = code; },
      });
      if (!canvas) return reject(parsedKind + '_compose(' + issue + ')');
      return parseBoardSceneWithDiagnostic(canvas, { assets });
    }
    if (fresh && Array.isArray(scene.elements) && scene.elements.length > canvasSchema.properties.elements.maxItems) {
      return reject('canvas_schema(/elements:maxItems)');
    }
    if (fresh) repairMinorCanvas(scene);
    const issue = schemaIssue(canvasSchema, scene);
    if (issue) return reject('canvas_schema(' + issue + ')');
    const invalid = canvasIssue(scene, assets, allowMissingImages);
    if (invalid) return reject('canvas_geometry(' + invalid + ')');
    return { scene };
  } catch {
    return reject('exception');
  }
}

function parseBoardScene(input, options = {}) {
  return parseBoardSceneWithDiagnostic(input, options).scene;
}

module.exports = {
  parseBoardScene, parseBoardSceneWithDiagnostic, parseJsonTolerant, safeText,
  MAX_PATH_POINTS, MAX_SCENE_BYTES, MAX_RESPONSE_BYTES,
};
