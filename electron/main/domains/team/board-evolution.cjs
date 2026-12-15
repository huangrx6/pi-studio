'use strict';

// Pure, deterministic, zero-LLM local real-time board evolution & finalization
// arbitration engine (Pi Studio Board Design v1, Sections 4, 7, 8, 9).
//
// Responsibilities:
// 1. P2 Local Real-Time Structural Extractor (`buildLocalBoardSnapshot`):
//    Extracts verified local visual blocks (Table, Code, Formula, Steps, Flow,
//    Checklist, Note) from whitelisted public answer markdown + sanitized
//    execution artifacts with stable opaque IDs (`blk_*`).
// 2. Deterministic Gap Detector (`needsModelEnhancement`):
//    Decides without any extra LLM call whether the settled local board already
//    communicates the answer cleanly or has a clear visual gap.
// 3. P3 Editor Proposal Protocol (`validateBoardProposal`, `applyBoardProposal`,
//    `extractClosedProposalOperations`, `buildEditorRequestPayload`,
//    `undoBoardCommit`, `restoreArchivedBlock`, `adoptBlockCorrection`):
//    Validates candidate operations against `board-plan.v1.schema.json`,
//    arbitrates user pins/annotations/busy-editing/protected-roles/cycles/sources,
//    commits atomically, and produces reversible undo diffs.

const { createHash, randomBytes } = require('node:crypto');
const { redactDrawingText } = require('./board-records.cjs');
const { parseBoardJson } = require('./board-kit/normalizer.cjs');
const { extractProtectedBlocks } = require('./board-whiteboard.cjs');
const Ajv = require('ajv');
const planSchema = require('./board-kit/board-plan.v1.schema.json');

const { names } = require('./board-kit/catalog.cjs');
const { validateBlockData } = require('./board-kit/parser.cjs');
// Extend the published core shapes from the same catalog used by the renderer.
// Keep strict per-component validation without a second hand-maintained list.
const ajv = new Ajv({ allErrors: false, strict: false });
ajv.addKeyword({ keyword: 'catalogBlock', validate: (_, block) => {
  const definition = names.get(block?.kind);
  if (!definition || Object.keys(block).some(k => k !== 'kind' && k !== 'props')) return false;
  const parsed = definition.props.strict().safeParse(block.props);
  return parsed.success && validateBlockData(block.kind, parsed.data).ok;
} });
const runtimeSchema = structuredClone(planSchema);
runtimeSchema.definitions.block.oneOf.push({
  type: 'object', required: ['kind', 'props'], catalogBlock: true,
  properties: { kind: { enum: [...names.keys()].filter(k => !planSchema.definitions[k]) } },
});
const validateProposalSchema = ajv.compile(runtimeSchema);

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']);
const MAX_PROPOSAL_DEPTH = 12;

function sha256(text) {
  return createHash('sha256').update(String(text || '')).digest('hex');
}

function stableBlockId(seed) {
  return 'blk_' + createHash('sha256').update(String(seed)).digest('hex').slice(0, 12);
}

function newOpaqueBlockId() {
  return 'blk_' + randomBytes(6).toString('hex');
}

function hasDangerousKeyOrDepth(value, depth = 0) {
  if (depth > MAX_PROPOSAL_DEPTH) return true;
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some(item => hasDangerousKeyOrDepth(item, depth + 1));
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) return true;
    if (hasDangerousKeyOrDepth(value[key], depth + 1)) return true;
  }
  return false;
}

// ============================================================================
// P2: Deterministic Local Structural Extractor (0 LLM calls)
// ============================================================================

const { overview, tableCells, tableVisual, sampleChart } = require('./board-live-visuals.cjs');

function parseMarkdownTable(blockText) {
  const lines = blockText.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length < 3) return null;
  if (!lines[0].includes('|') || !/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[1])) {
    return null;
  }
  const columns = tableCells(lines[0]);
  if (columns.length < 2 || columns.some(c => !c)) return null;
  const rows = [];
  for (let i = 2; i < lines.length; i++) {
    if (!lines[i].includes('|')) return null;
    const cells = tableCells(lines[i]);
    if (cells.length !== columns.length) return null;
    rows.push(cells);
  }
  if (!rows.length) return null;
  return { columns, rows };
}

function labelOfItem(line) {
  return line.match(/^\s*[-*+]\s+\*\*([^*]+?)\*\*/)?.[1].replace(/[：:]$/, '').trim();
}

function parseExplicitSteps(blockText) {
  const lines = blockText.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const items = [];
  for (const line of lines) {
    const m = line.match(/^\d+[.)、]\s+(.+)$/);
    if (!m) return null;
    const body = m[1].trim();
    const split = body.match(/^\*{0,2}([^：:*]{2,36})\*{0,2}\s*[：:]\s*(.+)$/);
    if (split) items.push([split[1].trim(), split[2].trim()]);
    else items.push([`步骤 ${items.length + 1}`, body]);
  }
  return items.length >= 2 ? items : null;
}

function parseExplicitFlow(blockText) {
  const lines = blockText.split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const edges = [];
  for (const raw of lines) {
    const line = raw.replace(/^[-*•]\s+/, '').trim();
    const parts = line.split(/\s*(?:→|->|⇒)\s*/).map(p => p.trim()).filter(Boolean);
    if (parts.length < 2) return null;
    for (let i = 0; i < parts.length - 1; i++) {
      const from = parts[i];
      const to = parts[i + 1];
      if (!from || !to) return null;
      edges.push([from, '', to]);
    }
  }
  return edges.length ? edges : null;
}

function parseDisplayFormula(blockText) {
  const trimmed = blockText.trim();
  const m = trimmed.match(/^\$\$\s*\n?([\s\S]+?)\n?\s*\$\$$/);
  if (!m) return null;
  const latex = m[1].trim();
  return latex ? { latex } : null;
}

function parseClosedCodeFence(blockText) {
  const trimmed = blockText.trim();
  const m = trimmed.match(/^(`{3,}|~{3,})([a-zA-Z0-9_+-]*)\n([\s\S]*?)\n\1$/);
  if (!m) return null;
  const language = (m[2] || 'text').trim();
  if (/^pi-(?:dag|result|decision)$/i.test(language)) return null;
  const code = m[3];
  return code.trim() ? { language, code } : null;
}

function isConstraintParagraph(text) {
  return /^(?:\*{0,2})(?:注意|限制|代价|风险|警告|边界|前提|缺点|约束|Caveat|Note|Warning|Limit)/i.test(text.trim());
}

function splitStableParagraphs(rawText, isLive) {
  const text = String(rawText || '')
    .replace(/^ *```pi-(?:dag|result|decision)\b[\s\S]*?(?:^ *```|$)/gm, '')
    .replace(/^ *:::(?:card|board)\b[^\n]*\n[\s\S]*?(?:^ *:::|$)/gm, '')
    .replace(/\r\n?/g, '\n');
  if (!text.trim()) return [];
  const rawChunks = text.split(/\n\s*\n/);
  const merged = [];
  let i = 0;
  while (i < rawChunks.length) {
    let chunk = rawChunks[i++];
    let openFence = (chunk.match(/^ *(?:```|~~~)/gm) || []).length % 2;
    while (openFence && i < rawChunks.length) {
      const next = rawChunks[i++];
      openFence = (openFence + (next.match(/^ *(?:```|~~~)/gm) || []).length) % 2;
      chunk += '\n\n' + next;
    }
    if (chunk.trim()) merged.push(chunk.trim());
  }
  return merged.map((chunk, idx) => ({
    index: idx,
    text: chunk,
    draft: Boolean(isLive && idx === merged.length - 1 && !/\n\s*\n\s*$/.test(text)
      && !parseClosedCodeFence(chunk) && !parseDisplayFormula(chunk)),
  }));
}

/**
 * Build or reconcile a deterministic local BoardSnapshot from public answer text
 * and sanitized structured artifacts (todos, diffStats). Preserves opaque block IDs
 * from `previousSnapshot` whenever source anchors match.
 */
function boardSourceHash({ answerText, todos, diffStats }) {
  return sha256(JSON.stringify({ answerText, todos, diffStats }));
}

function buildLocalBoardSnapshot({
  threadId = '',
  userEventId = '',
  answerEventId = '',
  attemptId = '',
  title = '',
  answerText = '',
  todos = [],
  diffStats = null,
  phase = 'ready',
  lastSeq = 0,
  previousSnapshot = null,
  userLayer = null,
} = {}) {
  const isLive = phase === 'live';
  const segments = splitStableParagraphs(answerText, isLive);
  const headline = segments.find(seg => /^#{1,4}\s+[^\n]+$/.test(seg.text))?.text.replace(/^#{1,4}\s+/, '');
  const prevBlocks = previousSnapshot?.blocks || {};
  const prevByAnchor = new Map();
  for (const blk of Object.values(prevBlocks)) {
    if (blk?.sourceAnchor) prevByAnchor.set(blk.sourceAnchor, blk);
  }
  // Reserve unchanged paragraphs before matching edits by position. An insertion
  // must never steal a pin from the paragraph that moved down one position.
  const byText = new Map();
  for (const block of prevByAnchor.values()) {
    const raw = previousSnapshot.sources?.[block.sourceRefs?.[0]];
    if (!raw || !block.sourceAnchor.startsWith('seg:')) continue;
    if (!byText.has(raw)) byText.set(raw, []);
    byText.get(raw).push(block);
  }
  const matches = new Map();
  const claimed = new Set();
  for (const seg of segments) {
    const exact = byText.get(seg.text)?.shift();
    if (!exact) continue;
    matches.set('seg:' + seg.index, exact);
    claimed.add(exact.id);
  }
  const { allProtected } = extractProtectedBlocks(userLayer);

  const blocks = {};
  const order = [];
  const sources = {};
  let currentHeading = '';
  let hasConclusion = false;

  const upsertBlock = (anchor, kind, props, { role = 'main', sourceRef, status = 'verified', placement = 'main' } = {}) => {
    const prior = prevByAnchor.get(anchor);
    const existing = matches.get(anchor) || (prior && !claimed.has(prior.id) ? prior : null);
    let id = existing ? existing.id : stableBlockId(`${answerEventId}:${anchor}`);
    const contentHash = sha256(JSON.stringify({ kind, props }));
    const changed = existing && existing.contentHash !== contentHash;
    while (!existing && (prevBlocks[id] || blocks[id])) id = stableBlockId(id + contentHash);
    const isPinned = allProtected.has(id);

    // If a pinned block's underlying fact changed in later evidence, preserve pinned text
    // and attach a correction notice rather than silently overwriting user-protected content.
    if (existing && changed && isPinned) {
      blocks[id] = {
        ...existing,
        sourceAnchor: anchor,
        sourceRefs: sourceRef ? [sourceRef] : [],
        status: 'corrected',
        correction: {
          at: Date.now(),
          nextKind: kind,
          nextProps: props,
          summary: String(props.body || props.code || props.latex || props.title || '已更新'),
        },
      };
      order.push(id);
      return id;
    }

    const revision = existing ? (changed ? existing.revision + 1 : existing.revision) : 1;
    blocks[id] = {
      id,
      revision,
      kind,
      props,
      role,
      sourceAnchor: anchor,
      sourceRefs: sourceRef ? [sourceRef] : [],
      sourceOnly: anchor.startsWith('seg:') && ['Note', 'Code', 'Formula', 'Table', 'Steps'].includes(kind),
      placement,
      status,
      contentHash,
      ...(existing && changed ? { previousRevision: existing.revision } : {}),
    };
    order.push(id);
    return id;
  };

  const map = overview(segments);
  if (map) {
    const id = upsertBlock('visual:overview', 'MindMap', map.props);
    blocks[id].sourceRefs = map.refs;
  }

  for (const seg of segments) {
    const sourceId = `s${seg.index + 1}`;
    sources[sourceId] = seg.text;

    const headingMatch = seg.text.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch && !seg.text.includes('\n')) {
      currentHeading = headingMatch[1].trim();
      continue;
    }

    const anchor = `seg:${seg.index}`;
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(seg.text)) continue;
    // A completed row or equality is useful before the paragraph ends. Never
    // parse the open tail of a row as a measured value.
    const fragment = seg.draft && !seg.text.endsWith('|') ? seg.text.slice(0, seg.text.lastIndexOf('\n') + 1) : seg.text;
    const table = parseMarkdownTable(fragment) || (seg.draft && fragment === seg.text
      ? parseMarkdownTable(fragment.slice(0, fragment.lastIndexOf('\n') + 1)) : null);
    const samples = (table || /^\$\$/.test(seg.text)) && sampleChart(table ? table.rows.flat().join('\n') : seg.text);
    const visual = samples ? { kind: 'Chart', props: samples }
      : table && tableVisual(table, currentHeading || table.columns.join(' · '));
    if (visual && validateBlockData(visual.kind, visual.props).ok) {
      upsertBlock(anchor, visual.kind, visual.props, { sourceRef: sourceId });
      continue;
    }
    const terms = fragment.split('\n').map(line => labelOfItem(line));
    if (terms.length > 1 && terms.every(Boolean) && currentHeading) {
      upsertBlock(anchor, 'MindMap', {
        title: '概念分支', center: currentHeading, branches: terms.map(term => [term]), variant: 'radial',
      }, { sourceRef: sourceId });
      continue;
    }
    const flow = parseExplicitFlow(seg.text);
    if (seg.draft && !flow) {
      upsertBlock(anchor, 'Note', {
        title: currentHeading || '正在整理',
        body: seg.text,
        tone: 'neutral',
      }, { role: 'draft', sourceRef: sourceId, status: 'draft' });
      continue;
    }

    const code = parseClosedCodeFence(seg.text);
    if (code) {
      upsertBlock(anchor, 'Code', code, { role: 'evidence', sourceRef: sourceId });
      continue;
    }

    const formula = parseDisplayFormula(seg.text);
    if (formula) {
      upsertBlock(anchor, 'Formula', {
        title: currentHeading || '公式',
        latex: formula.latex,
        explanation: '',
      }, { role: 'main', sourceRef: sourceId });
      continue;
    }

    if (table) {
      upsertBlock(anchor, 'Table', {
        title: currentHeading || '数据对照',
        columns: table.columns,
        rows: table.rows,
      }, { role: 'main', sourceRef: sourceId });
      continue;
    }

    if (flow) {
      upsertBlock(anchor, 'Flow', {
        title: currentHeading || '流程关系',
        edges: flow,
        variant: 'lr',
      }, { role: 'main', sourceRef: sourceId });
      continue;
    }

    const steps = parseExplicitSteps(seg.text);
    if (steps) {
      upsertBlock(anchor, 'Steps', {
        title: currentHeading || '执行步骤',
        items: steps,
      }, { role: 'main', sourceRef: sourceId });
      continue;
    }

    const constraint = isConstraintParagraph(seg.text);
    const role = constraint ? 'constraint' : (!hasConclusion ? 'conclusion' : 'main');
    if (role === 'conclusion') hasConclusion = true;
    upsertBlock(anchor, 'Note', {
      title: currentHeading || (constraint ? '关键限制' : (role === 'conclusion' ? (title || '核心结论') : '说明')),
      body: seg.text,
      tone: constraint ? 'warning' : (role === 'conclusion' ? 'info' : 'neutral'),
    }, { role, sourceRef: sourceId });
  }

  if (Array.isArray(todos) && todos.length > 0) {
    const items = todos.map(t => [
      String(t.title || t.content || '').trim(),
      ['completed', 'done'].includes(t.status) ? 'done' : 'todo',
    ]).filter(([label]) => Boolean(label));
    if (items.length > 0) {
      upsertBlock('artifact:todos', 'Checklist', { title: '任务进度', items }, { role: 'evidence', status: 'verified' });
    }
  }

  if (diffStats && Number(diffStats.changedFiles) > 0) {
    upsertBlock('artifact:diff', 'Metrics', {
      items: [
        ['变更文件', `${diffStats.changedFiles} 个`],
        ['新增行', `+${Number(diffStats.totalAdded || 0)}`],
        ['删除行', `-${Number(diffStats.totalRemoved || 0)}`],
      ],
      variant: 'compact',
    }, { role: 'evidence', status: 'verified' });
  }

  // Keep manual work even if its source disappeared, without reusing stale evidence ids.
  for (const prev of Object.values(prevBlocks)) {
    if (!prev || blocks[prev.id]) continue;
    if (allProtected.has(prev.id)) {
      blocks[prev.id] = { ...prev, sourceRefs: [], sourceAnchor: undefined };
      if (prev.placement === 'main') order.push(prev.id);
    } else if (prev.placement !== 'main' && prev.parentId && blocks[prev.parentId]) {
      blocks[prev.id] = prev;
    }
  }

  const sourceHash = boardSourceHash({ answerText, todos, diffStats });
  return {
    version: 1,
    visualProjection: true,
    threadId,
    userEventId,
    answerEventId,
    attemptId,
    title: String(title || headline || '').trim(),
    revision: (previousSnapshot?.revision || 0) + 1,
    lastSeq,
    sourceHash,
    phase,
    sources,
    blocks,
    order,
  };
}

/**
 * Zero-cost deterministic check (Section 8.1): does this settled local board have
 * a visual gap that warrants spending the single automatic finalization request?
 */
function needsModelEnhancement(snapshot) {
  if (!snapshot || !snapshot.blocks) return false;
  const mainBlocks = (snapshot.order || [])
    .map(id => snapshot.blocks[id])
    .filter(b => b && b.placement === 'main' && b.status !== 'draft');
  if (mainBlocks.length === 0) return false;
  // Indexing headings or plotting one series does not explain the rest of
  // the answer. Only skip enhancement for material already covered locally.
  // Prose describing a relationship or a multi-part explanation can benefit.
  const prose = mainBlocks.filter(b => b.kind === 'Note' && b.role !== 'constraint');
  if (!prose.length) return mainBlocks.some(b => b.sourceOnly && b.kind !== 'Note');
  const covered = new Set(mainBlocks.filter(b => ['Flow', 'Sequence', 'Layers', 'Compare'].includes(b.kind)).map(b => b.props.title));
  if (covered.size && prose.every(b => covered.has(b.props.title) || b.role === 'conclusion')) return false;
  return prose.some(b => b.role === 'main' || /[。！？.!?]\s*\S|因为|因此|如果|相比|区别|导致|通过.+后|\b(?:because|versus|therefore|depends on)\b/i.test(b.props.body));
}

// ============================================================================
// P3: Editor Proposal Protocol, Validation, Streaming Extraction & Arbitration
// ============================================================================

function validateBoardProposal(proposal) {
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
    return { valid: false, reason: 'not_object', errors: [] };
  }
  if (hasDangerousKeyOrDepth(proposal)) {
    return { valid: false, reason: 'dangerous_key_or_depth', errors: [] };
  }
  const ok = validateProposalSchema(proposal);
  if (!ok) {
    return {
      valid: false,
      reason: 'schema',
      errors: (validateProposalSchema.errors || []).slice(0, 5).map(e => ({
        path: e.instancePath || '/',
        message: e.message || 'invalid',
      })),
    };
  }
  return { valid: true, reason: '', errors: [] };
}

/**
 * Quote/escape/depth-aware streaming JSON extractor (Section 8.4).
 * Extracts closed, independently valid non-destructive operations (`add`, `highlight`)
 * from an incomplete JSON stream while holding destructive operations until completion.
 */
function extractClosedProposalOperations(rawText) {
  const text = String(rawText || '');
  const opsKey = text.indexOf('"operations"');
  if (opsKey < 0) return [];
  const arrStart = text.indexOf('[', opsKey);
  if (arrStart < 0) return [];

  const results = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = arrStart + 1; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && objStart >= 0) {
        const slice = text.slice(objStart, i + 1);
        objStart = -1;
        try {
          const op = parseBoardJson(slice);
          if (op && (op.op === 'add' || op.op === 'highlight')) {
            const check = validateBoardProposal({ version: 1, operations: [op] });
            if (check.valid) results.push(op);
          }
        } catch {
          // Ignore malformed partial object.
        }
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }
  return results;
}

/**
 * Build the minimal, alias-mapped, isolated model request payload (Section 8.3).
 * Never exposes internal thread/event/block IDs or private user annotations.
 */
function buildEditorRequestPayload(snapshot, protectedSet = new Set()) {
  const aliasToBlockId = {};
  const blockIdToAlias = {};
  const blocksSummary = {};
  const clean = value => redactDrawingText(value, Infinity) || '';
  const sources = Object.fromEntries(Object.entries(snapshot.sources || {}).map(([key, value]) => [key, clean(value)]));
  const mainIds = (snapshot.order || []).filter(id => snapshot.blocks?.[id]?.placement === 'main');

  mainIds.forEach((id, idx) => {
    const alias = idx < 26 ? String.fromCharCode(97 + idx) : `b${idx}`;
    const blk = snapshot.blocks[id];
    aliasToBlockId[alias] = id;
    blockIdToAlias[id] = alias;
    blocksSummary[alias] = {
      kind: blk.kind,
      summary: clean(blk.props?.title === snapshot.title ? blk.kind : String(blk.props?.title || blk.kind)).slice(0, 120),
      sources: blk.sourceRefs || [],
      role: blk.role || 'main',
      ...(blk.sourceOnly ? { sourceOnly: true } : {}),
      ...(blk.status === 'corrected' ? { status: 'corrected' } : {}),
      ...(protectedSet.has(id) ? { locked: true } : {}),
    };
  });

  const allowedSources = Object.keys(snapshot.sources || {});
  return {
    payload: {
      sources,
      blocks: blocksSummary,
      allowEmpty: true,
    },
    aliasToBlockId,
    blockIdToAlias,
    baseSourceHash: snapshot.sourceHash,
    baseRevision: snapshot.revision,
    allowedSources: new Set(allowedSources),
  };
}

/**
 * Arbitrate and apply a validated Board Editor Proposal against a snapshot + user layer
 * (Section 9.1 steps 1-7 & all 20 cases in `board-plan.examples.json`).
 */
function applyBoardProposal({
  snapshot,
  proposal,
  allowedSources,
  aliasToBlockId = {},
  userLayer = {},
  jobId = null,
  sourceVersionAtRequest = null,
  sourceVersionNow = null,
}) {
  // Step 1: Schema, version, size, dangerous keys
  const schemaCheck = validateBoardProposal(proposal);
  if (!schemaCheck.valid) {
    return {
      ok: false,
      status: 'rejected',
      reason: schemaCheck.reason,
      errors: schemaCheck.errors,
      nextSnapshot: snapshot,
      appliedOps: [],
      rejectedOps: [{ reason: schemaCheck.reason }],
    };
  }

  // Step 3: Stale source version check (`old` case)
  if (sourceVersionAtRequest !== null && sourceVersionNow !== null && sourceVersionAtRequest !== sourceVersionNow) {
    return {
      ok: false,
      status: 'rejected',
      reason: 'stale_source',
      nextSnapshot: snapshot,
      appliedOps: [],
      rejectedOps: [{ reason: 'stale_source' }],
    };
  }

  // Empty proposal (`empty` case): valid no-op, zero writes
  if (!proposal.operations.length) {
    return {
      ok: true,
      status: 'noop',
      reason: 'empty_operations',
      nextSnapshot: snapshot,
      appliedOps: [],
      rejectedOps: [],
      summary: { added: 0, updated: 0, archived: 0, highlighted: 0, merged: 0, replaced: 0 },
    };
  }

  // Deferred application when user is actively editing (`busy` case)
  if (userLayer.editing) {
    return {
      ok: true,
      status: 'deferred',
      reason: 'user_editing',
      nextSnapshot: snapshot,
      pendingProposal: proposal,
      appliedOps: [],
      rejectedOps: [],
    };
  }

  const pinnedSet = new Set(Array.isArray(userLayer.pinned) ? userLayer.pinned : Object.keys(userLayer.pins || {}));
  const annotatedSet = new Set(Array.isArray(userLayer.annotated) ? userLayer.annotated : []);
  if (Array.isArray(userLayer.marks)) {
    for (const m of userLayer.marks) if (m?.anchor) annotatedSet.add(m.anchor);
  }
  const protectedSet = new Set([...pinnedSet, ...annotatedSet, ...extractProtectedBlocks(userLayer).allProtected]);

  const sourceWhitelist = allowedSources instanceof Set
    ? allowedSources
    : new Set(Array.isArray(allowedSources) ? allowedSources : Object.keys(snapshot.sources || {}));

  const hasAliases = Boolean(jobId) || Object.keys(aliasToBlockId).length > 0;
  const resolveTarget = alias => {
    if (Object.hasOwn(aliasToBlockId, alias)) return aliasToBlockId[alias];
    if (!hasAliases && Object.hasOwn(snapshot.blocks || {}, alias)) return alias;
    return null;
  };

  // Clone working snapshot in memory
  const blocks = {};
  for (const [id, blk] of Object.entries(snapshot.blocks || {})) {
    blocks[id] = { ...blk, props: blk.props ? JSON.parse(JSON.stringify(blk.props)) : {} };
  }
  const order = [...(snapshot.order || Object.keys(blocks))];

  const appliedOps = [];
  const rejectedOps = [];
  const structuralTouched = new Set();
  const failedTargets = new Set();
  const summary = { added: 0, updated: 0, archived: 0, highlighted: 0, merged: 0, replaced: 0 };
  const inverse = {
    targetRevision: snapshot.revision,
    previousBlocks: {},
    addedIds: [],
    previousOrder: [...order],
  };

  const recordBefore = id => {
    if (!Object.hasOwn(inverse.previousBlocks, id) && snapshot.blocks?.[id]) {
      inverse.previousBlocks[id] = JSON.parse(JSON.stringify(snapshot.blocks[id]));
    }
  };

  // Pre-detect cyclic archive pairs (Section 9.1 & `cyclic` case)
  const archiveGraph = new Map();
  for (const op of proposal.operations) {
    if (op.op === 'archive') {
      const t = resolveTarget(op.target);
      const u = resolveTarget(op.under);
      if (t && u) archiveGraph.set(t, u);
    }
  }
  const hasChildren = id => Object.values(blocks).some(b => b.parentId === id && b.placement !== 'main');
  const inArchiveCycle = startId => {
    const visited = new Set();
    let cur = startId;
    while (cur && archiveGraph.has(cur)) {
      if (visited.has(cur)) return true;
      visited.add(cur);
      cur = archiveGraph.get(cur);
    }
    return false;
  };

  const sourcesValid = sources => Array.isArray(sources) && sources.length > 0 && sources.every(s => sourceWhitelist.has(s) && Object.hasOwn(snapshot.sources || {}, s));

  const isSoleConclusion = targetId => {
    const blk = blocks[targetId];
    if (!blk || blk.role !== 'conclusion') return false;
    const conclusions = order.filter(id => blocks[id]?.placement === 'main' && blocks[id]?.role === 'conclusion');
    return conclusions.length <= 1;
  };

  const countVisibleMain = () => order.filter(id => blocks[id]?.placement === 'main').length;

  for (const op of proposal.operations) {
    if (op.op === 'keep') {
      const id = resolveTarget(op.target);
      if (!id || !blocks[id]) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'unknown_target' });
      } else {
        appliedOps.push(op);
      }
      continue;
    }

    if (op.op === 'highlight') {
      const id = resolveTarget(op.target);
      if (!id || !blocks[id]) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'unknown_target' });
        continue;
      }
      const blk = blocks[id];
      if (blk.role === 'superseded' || blk.status === 'corrected' || blk.placement !== 'main') {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'cannot_highlight_superseded' });
        continue;
      }
      if (blk.highlighted) continue;
      recordBefore(id);
      blocks[id] = { ...blk, highlighted: true };
      summary.highlighted += 1;
      appliedOps.push(op);
      continue;
    }

    if (op.op === 'add') {
      if (!sourcesValid(op.sources)) {
        rejectedOps.push({ op: op.op, reason: 'invalid_source' });
        continue;
      }
      const id = jobId ? stableBlockId(jobId + ':' + inverse.addedIds.length) : newOpaqueBlockId();
      blocks[id] = {
        id,
        revision: 1,
        kind: op.block.kind,
        props: op.block.props,
        role: 'main',
        sourceRefs: [...op.sources],
        placement: 'main',
        status: 'verified',
        contentHash: sha256(JSON.stringify(op.block)),
      };
      order.push(id);
      inverse.addedIds.push(id);
      summary.added += 1;
      appliedOps.push({ ...op, assignedId: id });
      continue;
    }

    if (op.op === 'update') {
      const id = resolveTarget(op.target);
      if (!id || !blocks[id]) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'unknown_target' });
        continue;
      }
      if (!sourcesValid(op.sources)) {
        failedTargets.add(id);
        rejectedOps.push({ op: op.op, target: op.target, reason: 'invalid_source' });
        continue;
      }
      if (structuralTouched.has(id)) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'duplicate_structural_op' });
        continue;
      }
      const blk = blocks[id];
      if (blk.kind !== op.block.kind) {
        failedTargets.add(id);
        rejectedOps.push({ op: op.op, target: op.target, reason: 'kind_mismatch' });
        continue;
      }
      if (protectedSet.has(id)) {
        failedTargets.add(id);
        rejectedOps.push({ op: op.op, target: op.target, reason: 'protected_block' });
        continue;
      }
      recordBefore(id);
      structuralTouched.add(id);
      blocks[id] = {
        ...blk,
        revision: (blk.revision || 1) + 1,
        previousRevision: blk.revision || 1,
        props: op.block.props,
        sourceOnly: false,
        sourceRefs: [...op.sources],
        status: 'verified',
        contentHash: sha256(JSON.stringify(op.block)),
      };
      summary.updated += 1;
      appliedOps.push(op);
      continue;
    }

    if (op.op === 'replace') {
      const id = resolveTarget(op.target);
      if (!id || !blocks[id]) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'unknown_target' });
        continue;
      }
      if (!sourcesValid(op.sources)) {
        failedTargets.add(id);
        rejectedOps.push({ op: op.op, target: op.target, reason: 'invalid_source' });
        continue;
      }
      if (structuralTouched.has(id)) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'duplicate_structural_op' });
        continue;
      }
      if (protectedSet.has(id)) {
        failedTargets.add(id);
        rejectedOps.push({ op: op.op, target: op.target, reason: 'protected_block' });
        continue;
      }
      const blk = blocks[id];
      recordBefore(id);
      structuralTouched.add(id);
      blocks[id] = {
        ...blk,
        revision: (blk.revision || 1) + 1,
        previousRevision: blk.revision || 1,
        kind: op.block.kind,
        props: op.block.props,
        sourceOnly: false,
        sourceRefs: [...op.sources],
        status: 'verified',
        contentHash: sha256(JSON.stringify(op.block)),
      };
      summary.replaced += 1;
      appliedOps.push(op);
      continue;
    }

    if (op.op === 'merge') {
      const targetId = resolveTarget(op.target);
      const fromIds = (op.from || []).map(resolveTarget);
      if (!targetId || !blocks[targetId] || fromIds.some(fid => !fid || !blocks[fid] || fid === targetId)) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'unknown_target' });
        continue;
      }
      if (!sourcesValid(op.sources)) {
        failedTargets.add(targetId);
        rejectedOps.push({ op: op.op, target: op.target, reason: 'invalid_source' });
        continue;
      }
      // Atomic dependency check (`dependency` case): if target OR ANY `from` block is protected, reject entire merge!
      if (protectedSet.has(targetId) || fromIds.some(fid => protectedSet.has(fid))) {
        failedTargets.add(targetId);
        rejectedOps.push({ op: op.op, target: op.target, reason: 'protected_dependency' });
        continue;
      }
      if (structuralTouched.has(targetId) || fromIds.some(fid => structuralTouched.has(fid))) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'duplicate_structural_op' });
        continue;
      }
      if (fromIds.some(id => hasChildren(id) || failedTargets.has(id)) || failedTargets.has(targetId)) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'unavailable_dependency' });
        continue;
      }
      const conclusions = order.filter(id => blocks[id]?.placement === 'main' && blocks[id].role === 'conclusion');
      if (fromIds.some(id => blocks[id].role === 'constraint') ||
          (conclusions.length && conclusions.every(id => fromIds.includes(id)))) {
        failedTargets.add(targetId);
        rejectedOps.push({ op: op.op, target: op.target, reason: 'protected_role' });
        continue;
      }
      recordBefore(targetId);
      fromIds.forEach(recordBefore);
      structuralTouched.add(targetId);
      fromIds.forEach(fid => structuralTouched.add(fid));

      const targetBlk = blocks[targetId];
      blocks[targetId] = {
        ...targetBlk,
        revision: (targetBlk.revision || 1) + 1,
        previousRevision: targetBlk.revision || 1,
        kind: op.block.kind,
        props: op.block.props,
        sourceOnly: false,
        sourceRefs: [...op.sources],
        status: 'verified',
        mergedFrom: fromIds,
        contentHash: sha256(JSON.stringify(op.block)),
      };
      for (const fid of fromIds) {
        blocks[fid] = {
          ...blocks[fid],
          placement: 'history',
          parentId: targetId,
          archiveReason: 'merged',
        };
      }
      summary.merged += 1;
      appliedOps.push(op);
      continue;
    }

    if (op.op === 'archive') {
      const targetId = resolveTarget(op.target);
      const underId = resolveTarget(op.under);
      if (!targetId || !blocks[targetId] || !underId || !blocks[underId] || targetId === underId) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'unknown_target' });
        continue;
      }
      if (inArchiveCycle(targetId)) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'cyclic_archive' });
        continue;
      }
      if (hasChildren(targetId) || failedTargets.has(underId) || blocks[underId].placement !== 'main') {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'archive_parent_unavailable' });
        continue;
      }
      if (protectedSet.has(targetId)) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'protected_block' });
        continue;
      }
      const blk = blocks[targetId];
      if (blk.role === 'constraint' || isSoleConclusion(targetId)) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'protected_role' });
        continue;
      }
      if (countVisibleMain() <= 1) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'main_board_cannot_be_empty' });
        continue;
      }
      if (structuralTouched.has(targetId)) {
        rejectedOps.push({ op: op.op, target: op.target, reason: 'duplicate_structural_op' });
        continue;
      }
      recordBefore(targetId);
      structuralTouched.add(targetId);
      blocks[targetId] = {
        ...blk,
        placement: 'detail',
        parentId: underId,
        archiveReason: op.reason,
      };
      summary.archived += 1;
      appliedOps.push(op);
    }
  }

  const changed = (summary.added + summary.updated + summary.archived + summary.highlighted + summary.merged + summary.replaced) > 0;
  if (!changed) {
    return {
      ok: rejectedOps.length === 0,
      status: rejectedOps.length > 0 ? 'rejected' : 'noop',
      reason: rejectedOps[0]?.reason || 'no_effective_changes',
      nextSnapshot: snapshot,
      appliedOps,
      rejectedOps,
      summary,
    };
  }

  const nextSnapshot = {
    ...snapshot,
    revision: (snapshot.revision || 0) + 1,
    blocks,
    order,
    lastCommitSummary: summary,
  };

  return {
    ok: true,
    status: 'applied',
    reason: '',
    nextSnapshot,
    inverse,
    summary,
    appliedOps,
    rejectedOps,
  };
}

/**
 * Undo a system finalization commit by producing a NEW revision that reverses ONLY
 * the system's changes in `inverse`, never touching user-added marks/notes/pins (A08).
 */
function undoBoardCommit(currentSnapshot, inverse, userLayer) {
  const { allProtected } = extractProtectedBlocks(userLayer);
  if (!currentSnapshot || !inverse || typeof inverse !== 'object') return null;
  const blocks = {};
  for (const [id, blk] of Object.entries(currentSnapshot.blocks || {})) {
    blocks[id] = { ...blk };
  }
  for (const addedId of inverse.addedIds || []) {
    if (!allProtected.has(addedId)) delete blocks[addedId];
  }
  for (const [id, prevBlk] of Object.entries(inverse.previousBlocks || {})) {
    if (!allProtected.has(id)) blocks[id] = JSON.parse(JSON.stringify(prevBlk));
  }
  const restoredOrder = Array.isArray(inverse.previousOrder)
    ? inverse.previousOrder.filter(id => Boolean(blocks[id]))
    : Object.keys(blocks);
  for (const id of currentSnapshot.order) {
    if (allProtected.has(id) && blocks[id] && !restoredOrder.includes(id)) restoredOrder.push(id);
  }
  return {
    ...currentSnapshot,
    ...(Object.hasOwn(inverse, 'heading') && !allProtected.has('sys-intro')
      ? { heading: inverse.heading, summary: inverse.summary } : {}),
    revision: (currentSnapshot.revision || 0) + 1,
    blocks,
    order: restoredOrder,
    lastCommitSummary: null,
  };
}

function restoreArchivedBlock(snapshot, blockId) {
  if (!Object.hasOwn(snapshot?.blocks || {}, blockId) || snapshot.blocks[blockId].placement === 'main') return null;
  const blk = snapshot.blocks[blockId];
  const blocks = {
    ...snapshot.blocks,
    [blockId]: {
      ...blk,
      sourceOnly: false,
      placement: 'main',
      parentId: undefined,
      archiveReason: undefined,
    },
  };
  const order = snapshot.order.includes(blockId) ? snapshot.order : [...snapshot.order, blockId];
  return {
    ...snapshot,
    revision: (snapshot.revision || 0) + 1,
    blocks,
    order,
  };
}

function adoptBlockCorrection(snapshot, blockId) {
  const blk = snapshot?.blocks?.[blockId];
  if (!blk?.correction) return null;
  const { nextKind, nextProps } = blk.correction;
  const nextBlk = {
    ...blk,
    revision: (blk.revision || 1) + 1,
    previousRevision: blk.revision || 1,
    kind: nextKind || blk.kind,
    props: nextProps || blk.props,
    status: 'verified',
    correction: undefined,
    contentHash: sha256(JSON.stringify({ kind: nextKind || blk.kind, props: nextProps || blk.props })),
  };
  return {
    ...snapshot,
    revision: (snapshot.revision || 0) + 1,
    blocks: { ...snapshot.blocks, [blockId]: nextBlk },
  };
}

module.exports = {
  boardSourceHash,
  buildLocalBoardSnapshot,
  needsModelEnhancement,
  validateBoardProposal,
  extractClosedProposalOperations,
  buildEditorRequestPayload,
  applyBoardProposal,
  undoBoardCommit,
  restoreArchivedBlock,
  adoptBlockCorrection,
};
