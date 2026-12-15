'use strict';

// Local views use only relationships and values explicitly present in public
// Markdown. Unstructured text stays available to the editor and source viewer.
function label(raw) {
  const value = raw.replace(/\$\\?([a-zA-Z0-9]+)\$/g, '$1').replace(/\*\*|__|^\s*#+\s+|^§/g, '').trim();
  return value && !/[。！？；\n]|[.!?]\s|[|$]/.test(value) ? value : '';
}

// Keep pipes inside code, math and escaped literals in the same cell.
function tableCells(line) {
  const cells = [];
  let cell = '';
  let delimiter = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      const escaped = line[++i];
      cell += escaped === '|' && !delimiter ? '|' : '\\' + escaped;
      continue;
    }
    if (ch === delimiter) delimiter = '';
    else if (!delimiter && (ch === '$' || ch === '\x60') && line.indexOf(ch, i + 1) !== -1) delimiter = ch;
    if (ch === '|' && !delimiter) {
      if (i) cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  if (cell || !line.endsWith('|')) cells.push(cell.trim());
  return cells;
}

function overview(segments) {
  const groups = [];
  const refs = [];
  let branch;
  let depth;
  for (const seg of segments) {
    if (/^(?:\x60{3}|~~~|\$\$|\|)/.test(seg.text)) continue;
    for (const line of seg.text.split('\n')) {
      const heading = line.match(/^(#{1,6})\s+(.+)/);
      if (heading) {
        if (seg.draft && seg.text.endsWith(line)) continue;
        const title = label(heading[2]);
        if (!title) continue;
        if (!branch || heading[1].length <= depth) {
          depth = heading[1].length;
          branch = [title];
          groups.push(branch);
        } else if (!branch.includes(title)) branch.push(title);
        refs.push('s' + (seg.index + 1));
      } else if (branch && !/^\s*(?:[-+*] |\d+[.)、] |\|)/.test(line)) {
        const terms = [...line.matchAll(/\*\*([^*\n]+)\*\*/g)].map(m => label(m[1])).filter(Boolean);
        if (terms.length < 2) continue;
        for (const term of terms) if (!branch.includes(term)) branch.push(term);
        refs.push('s' + (seg.index + 1));
      }
    }
  }
  if (groups.length < 2 && !(groups[0]?.length > 1)) return null;
  const [first, ...rest] = groups;
  const single = !rest.length;
  return { refs: [...new Set(refs)], props: {
    title: '知识脉络', center: single ? first[0] : '主题',
    branches: single ? first.slice(1).map(x => [x]) : groups, variant: 'tree',
  } };
}

// Extract literal function samples, including TeX fractions. No expression
// evaluation, interpolation, domain guesses or subject-specific functions.
function sampleChart(text) {
  const samples = new Map();
  const normalized = text.replace(/\\(?:,|;| |!)/g, ' ').replace(/\\pi\b/g, 'π')
    .replace(/\\frac\s*\{(-?\d*π|-?\d+)\}\s*\{(\d+)\}/g, '$1/$2')
    .replace(/\\frac(\d)(\d)/g, '$1/$2');
  for (const match of normalized.matchAll(/(?:^|[,\s，$;])\\?([a-zA-Z]+)\s*(?:\(\s*(-?(?:\d*π|\d+(?:\.\d+)?)(?:\/\d+)?)\s*\)|(-?(?:\d*π|\d+(?:\.\d+)?)(?:\/\d+)?))\s*=\s*(-?\d+(?:\.\d+)?)(?:\/(\d+))?(?=\s*(?:[,，;$]|$))/g)) {
    const [, name, arg, bare, n, d] = match;
    const value = Number(n) / Number(d ?? 1);
    if (!Number.isFinite(value)) continue;
    if (!samples.has(name)) samples.set(name, new Map());
    samples.get(name).set(arg || bare, value);
  }
  for (const [name, points] of samples) {
    if (points.size >= 2) return { title: name + ' · 已知取值', kind: 'bar', labels: [...points.keys()], series: [[name, ...points.values()]] };
  }
  return null;
}

function tableVisual({ columns, rows }, title) {
  const labels = rows.map(row => label(row[0]));
  if (rows.length < 2 || labels.some(x => !x) || new Set(labels).size !== labels.length) return null;
  if (columns.length === 2 && rows.every(row => /^-?\d+(?:\.\d+)?$/.test(row[1]) && Number.isFinite(Number(row[1])))) {
    return { kind: 'Chart', props: { title, kind: 'bar', labels, series: [[columns[1], ...rows.map(row => Number(row[1]))]] } };
  }
  const pairs = rows.map(row => [label(row[0]), label(row[1])]);
  if (columns.length >= 3 && pairs.every(([, to]) => to)) {
    return { kind: 'Flow', props: { title, variant: 'lr', edges: pairs.map(([from, to]) => [from, columns[1], to]) } };
  }
  return null;
}

module.exports = { overview, tableCells, tableVisual, sampleChart };
