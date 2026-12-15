'use strict';

const { createHash } = require('node:crypto');
const { jsonToOpenUI } = require('@openuidev/lang-core');
const { catalog, parseOpenUI } = require('./board-openui.cjs');

// Compile only literal, schema-checked data. No model text is interpolated into
// the program. Statement ids are also the whiteboard's pin/annotation keys.
function snapshotScene(snapshot, hidden = new Set(), protectedIds = new Set()) {
  const items = [];
  const revisions = {};
  const highlighted = [];
  for (const id of snapshot.order) {
    const block = snapshot.blocks[id];
    if (hidden.has(id) || block?.placement !== 'main') continue;
    // Keep raw evidence addressable for undo, editing and citations. It is not
    // a visual. Previously pinned or explicitly restored material is opt-in.
    if (block.sourceOnly && !protectedIds.has(id)) continue;
    const definition = catalog.names.get(block.kind);
    const props = definition?.props.safeParse(block.props);
    if (!props?.success || !/^[a-zA-Z]\w{0,63}$/.test(id) || id === 'root') return null;
    items.push({ type: 'element', partial: false, hasDynamicProps: false, typeName: block.kind, props: props.data, statementId: id, componentId: id });
    revisions[id] = block.revision;
    if (block.highlighted) highlighted.push(id);
  }
  if (!items.length) return null;
  const flow = items.find(item => item.typeName === 'Flow')?.props.edges;
  const subject = flow?.every(([from], i) => !i || from === flow[i - 1][2])
    ? [flow[0][0], ...flow.map(edge => edge[2])].join(' → ') : '';
  const title = snapshot.heading || snapshot.title || subject || items[0].props.title || '本轮回答';
  const summary = snapshot.summary || '';
  const root = { type: 'element', partial: false, hasDynamicProps: false, typeName: 'Board', statementId: 'root', componentId: 'root',
    props: { title, summary, items } };
  return { version: 1, kind: 'openui', alt: title, response: jsonToOpenUI(root, catalog.library),
    revisions, highlighted, implicitTitle: !snapshot.heading && !snapshot.summary, hasTodos: items.some(item => snapshot.blocks[item.statementId].sourceAnchor === 'artifact:todos') };
}

// Existing complete OpenUI programs (including explicit redraws) use the same
// snapshot ledger as editor plans. Keep all protected blocks and their ids.
function importProgram(base, scene, protectedIds) {
  const root = catalog.parser.parse(scene.response).root;
  if (!root?.props.items.length) return null;
  const blocks = {};
  const order = [];
  const previousBlocks = {};
  const addedIds = [];
  for (const old of Object.values(base.blocks)) {
    if (protectedIds.has(old.id) || old.role === 'constraint' || old.placement !== 'main') {
      blocks[old.id] = old;
    } else previousBlocks[old.id] = old;
  }
  for (const node of root.props.items) {
    const id = node.statementId;
    if (blocks[id]) continue;
    const old = base.blocks[id];
    const content = { kind: node.typeName, props: node.props };
    const contentHash = createHash('sha256').update(JSON.stringify(content)).digest('hex');
    if (!old) addedIds.push(id);
    blocks[id] = { ...content, id, contentHash, revision: old ? old.revision + Number(old.contentHash !== contentHash) : 1,
      placement: 'main', role: old?.role || 'main', status: 'verified', sourceRefs: old?.sourceRefs || [] };
    order.push(id);
  }
  for (const [index, id] of base.order.entries()) {
    if (blocks[id]?.placement === 'main' && !order.includes(id)) order.splice(index, 0, id);
  }
  const keepIntro = protectedIds.has('sys-intro');
  return {
    nextSnapshot: { ...base, blocks, order, heading: keepIntro ? base.heading : root.props.title,
      summary: keepIntro ? base.summary : root.props.summary, revision: base.revision + 1 },
    inverse: { targetRevision: base.revision, previousBlocks, addedIds, previousOrder: base.order,
      heading: base.heading || '', summary: base.summary || '' },
    summary: { replaced: Object.keys(previousBlocks).length, added: addedIds.length },
  };
}

function importHistory(base, log) {
  const last = log?.findLast(r => r.outcome === 'applied' && r.openui && !r.snapshotRevision);
  const scene = last && parseOpenUI(last.openui);
  return scene ? importProgram(base, scene, new Set())?.nextSnapshot || base : base;
}

module.exports = { snapshotScene, importProgram, importHistory };
