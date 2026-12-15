import { useId, useMemo } from 'react';
import dagre from '@dagrejs/dagre';
import rough from 'roughjs';
import { Panel } from '../primitives/Panel';
import { CAT_FILLS, CAT_INKS, roundedPath, type Rows } from '../context';
import { useBoardStyle } from '../../BoardStyle';
import { BoardMindMap as BaseMindMap } from '../../BoardVisuals';

function charAdvance(ch: string, fontSize: number): number {
  const code = ch.charCodeAt(0);
  if (code > 255) return fontSize * 1.04;
  if (ch === ' ') return fontSize * 0.34;
  if (/[ilI1.,:;|!']/.test(ch)) return fontSize * 0.38;
  if (/[MW@#%&]/.test(ch)) return fontSize * 0.86;
  if (/[A-Z]/.test(ch)) return fontSize * 0.68;
  return fontSize * 0.58;
}

function measureLineWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of Array.from(String(text || ''))) {
    width += charAdvance(ch, fontSize);
  }
  return width;
}

function measureText(raw: string, maxUnits: number) {
  const chars = Array.from(String(raw || ''));
  let units = 0;
  for (let i = 0; i < chars.length; i++) {
    units += chars[i].charCodeAt(0) > 255 ? 13.5 : 7.8;
    if (units > maxUnits) {
      const short = chars.slice(0, Math.max(1, i - 1)).join('') + '…';
      return { text: <><title>{raw}</title>{short}</>, width: maxUnits };
    }
  }
  return { text: raw, width: units };
}

function wrapLabelLines(raw: string, maxLineWidth: number, fontSize: number, maxLines = 2): { lines: string[]; width: number } {
  const text = String(raw || '').trim();
  if (!text) return { lines: [], width: 0 };
  const totalWidth = measureLineWidth(text, fontSize);
  if (totalWidth <= maxLineWidth || maxLines <= 1) {
    if (totalWidth <= maxLineWidth) return { lines: [text], width: Math.ceil(totalWidth) };
    const chars = Array.from(text);
    let acc = 0;
    const ellW = fontSize * 0.9;
    let cut = chars.length;
    for (let i = 0; i < chars.length; i++) {
      acc += charAdvance(chars[i], fontSize);
      if (acc + ellW > maxLineWidth) { cut = Math.max(1, i); break; }
    }
    const clipped = chars.slice(0, cut).join('').trimEnd() + '…';
    return { lines: [clipped], width: Math.ceil(measureLineWidth(clipped, fontSize)) };
  }

  const chars = Array.from(text);
  const lines: string[] = [];
  let start = 0;
  while (start < chars.length && lines.length < maxLines) {
    const isLast = lines.length === maxLines - 1;
    // On the first of 2 lines, target balanced half-width if the whole label fits in 2 lines.
    const budget = (!isLast && totalWidth <= maxLineWidth * 1.9)
      ? Math.min(maxLineWidth, totalWidth / 2 + fontSize * 1.2)
      : maxLineWidth;
    let acc = 0;
    let end = start;
    let lastBreak = -1;
    while (end < chars.length) {
      const w = charAdvance(chars[end], fontSize);
      if (acc + w > budget && end > start) break;
      acc += w;
      if (chars[end] === ' ' || chars[end] === '/' || chars[end] === '·' || chars[end] === '、') {
        lastBreak = end + 1;
      }
      end++;
    }
    if (end < chars.length && !isLast && lastBreak > start + 2) {
      end = lastBreak;
    }
    let slice = chars.slice(start, end).join('').trim();
    if (isLast && end < chars.length) {
      // Truncate cleanly with ellipsis so the last line never exceeds maxLineWidth.
      const sub = Array.from(slice);
      while (sub.length > 1 && measureLineWidth(sub.join('') + '…', fontSize) > maxLineWidth) {
        sub.pop();
      }
      slice = sub.join('').trimEnd() + '…';
    }
    if (slice) lines.push(slice);
    start = end;
    while (start < chars.length && chars[start] === ' ') start++;
  }

  const width = Math.ceil(Math.max(...lines.map(l => measureLineWidth(l, fontSize)), 0));
  return { lines, width };
}

function CycleFlow({ edges }: { edges: Rows }) {
  const poster = useBoardStyle()?.style === 'poster';
  const markerId = 'cyc-' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const nodes = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const [from, , to] of edges) {
      for (const n of [String(from).trim(), String(to).trim()]) {
        if (n && !seen.has(n)) { seen.add(n); ordered.push(n); }
      }
    }
    return ordered;
  }, [edges]);

  const size = 320;
  const cx = size / 2;
  const cy = size / 2;
  const r = 104;
  const pos = new Map<string, { x: number; y: number }>();
  nodes.forEach((n, i) => {
    const a = -Math.PI / 2 + (i / Math.max(1, nodes.length)) * Math.PI * 2;
    pos.set(n, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  });

  return (
    <div className="oui-flow">
      <svg width={size + 64} height={size + 24} viewBox={`-32 -12 ${size + 64} ${size + 24}`} role="img" aria-label="闭环流程图">
        <defs>
          <marker id={markerId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M1 1.5L9 5L1 8.5L3 5Z" fill="var(--muted)" />
          </marker>
        </defs>
        {edges.map((row, idx) => {
          const p1 = pos.get(String(row[0]).trim());
          const p2 = pos.get(String(row[2]).trim());
          if (!p1 || !p2) return null;
          const mx = (p1.x + p2.x) / 2;
          const my = (p1.y + p2.y) / 2;
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const dist = Math.hypot(dx, dy) || 1;
          const trim = 36;
          const sx = p1.x + (dx / dist) * trim;
          const sy = p1.y + (dy / dist) * trim;
          const ex = p2.x - (dx / dist) * trim;
          const ey = p2.y - (dy / dist) * trim;
          const qx = mx + (cx - mx) * -0.18;
          const qy = my + (cy - my) * -0.18;
          const label = String(row[1] ?? '').trim();
          return (
            <g key={idx}>
              <path
                d={`M${sx} ${sy} Q${qx} ${qy} ${ex} ${ey}`}
                fill="none"
                stroke="var(--border-strong)"
                strokeWidth="1.6"
                markerEnd={`url(#${markerId})`}
              />
              {label && (
                <text x={qx} y={qy - 4} textAnchor="middle" fontSize="11" fill="var(--muted)">{measureText(label, 72).text}</text>
              )}
            </g>
          );
        })}
        {nodes.map((name, i) => {
          const p = pos.get(name)!;
          const m = measureText(name, 88);
          const w = Math.max(m.width + 24, 78);
          const h = 36;
          return (
            <g key={name}>
              <rect
                x={p.x - w / 2}
                y={p.y - h / 2}
                width={w}
                height={h}
                rx={poster ? 4 : 12}
                fill={CAT_FILLS[i % CAT_FILLS.length]}
                stroke={CAT_INKS[i % CAT_INKS.length]}
                strokeWidth="1.5"
              />
              <text x={p.x} y={p.y + 4.5} textAnchor="middle" fontSize="12.5" fontWeight="600" fill="var(--wb-ink)">{m.text}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function KitFlow({ title, edges, variant = 'lr' }: { title: string; edges: Rows; variant?: string }) {
  const poster = useBoardStyle()?.style === 'poster';
  const marker = 'flow-' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const generator = useMemo(() => rough.generator(), []);
  const mode = variant || 'lr';

  const layout = useMemo(() => {
    if (mode === 'cycle') return null;
    const g = new dagre.graphlib.Graph({ multigraph: true });
    g.setGraph({ rankdir: mode === 'tb' ? 'TB' : 'LR', nodesep: 32, ranksep: 56, edgesep: 20, marginx: 18, marginy: 18 });
    const ids = new Map<string, string>();
    const node = (raw: string | number) => {
      const text = String(raw).trim();
      let id = ids.get(text);
      if (id) return id;
      id = 'n' + ids.size;
      ids.set(text, id);
      const wrapped = wrapLabelLines(text, 168, 13.5, 2);
      const lines = wrapped.lines.length ? wrapped.lines : [text];
      const boxW = Math.max(106, wrapped.width + 32);
      const boxH = lines.length > 1 ? 56 : 42;
      g.setNode(id, { label: text, lines, width: boxW, height: boxH });
      return id;
    };
    edges.forEach(([from, label, to], i) => {
      const a = node(from), b = node(to), text = String(label).trim();
      if (!text) {
        g.setEdge(a, b, { label: '', labelLines: [], pillW: 0, pillH: 0, width: 0, height: 0 }, 'e' + i);
        return;
      }
      const wrapped = wrapLabelLines(text, 152, 11.5, 2);
      const pillW = Math.max(44, wrapped.width + 22);
      const pillH = wrapped.lines.length > 1 ? 34 : 22;
      g.setEdge(a, b, {
        label: text,
        labelLines: wrapped.lines,
        pillW,
        pillH,
        width: pillW + 10,
        height: pillH + 6,
      }, 'e' + i);
    });
    dagre.layout(g);
    const { width = 320, height = 120 } = g.graph();
    const nodes = g.nodes().map((id, idx) => ({ id, idx, ...g.node(id) as { label: string; lines: string[]; x: number; y: number; width: number; height: number } }));
    const links = g.edges().map(edge => ({
      edge,
      ...g.edge(edge) as { label?: string; labelLines?: string[]; pillW?: number; pillH?: number; x?: number; y?: number; points: { x: number; y: number }[] },
    }));
    return { width: Math.ceil(width), height: Math.ceil(height), nodes, links };
  }, [edges, mode]);

  return (
    <Panel title={title} icon="network">
      {mode === 'cycle' || !layout ? (
        <CycleFlow edges={edges} />
      ) : (
        <div className="oui-flow">
          <svg
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            style={layout.width <= 1120 ? { width: '100%', maxWidth: layout.width, height: 'auto' } : undefined}
            role="img"
            aria-label={title}
          >
            <defs>
              <marker id={marker} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                <path d="M1 1.5L9 5L1 8.5L3 5Z" fill="var(--muted)" />
              </marker>
            </defs>
            {layout.links.map((link, i) => {
              const pts = link.points;
              let d = '';
              if (pts.length >= 2) {
                d = `M${pts[0].x} ${pts[0].y}`;
                for (let k = 1; k < pts.length - 1; k++) {
                  const mx = (pts[k].x + pts[k + 1].x) / 2;
                  const my = (pts[k].y + pts[k + 1].y) / 2;
                  d += ` Q${pts[k].x} ${pts[k].y} ${mx} ${my}`;
                }
                const last = pts[pts.length - 1];
                d += ` L${last.x} ${last.y}`;
              }
              const pillW = link.pillW || 0;
              const pillH = link.pillH || 22;
              const labelLines = link.labelLines || [];
              return (
                <g key={i}>
                  <path d={d} fill="none" stroke="var(--border-strong)" strokeWidth="1.65" strokeLinecap="round" markerEnd={`url(#${marker})`} />
                  {labelLines.length > 0 && link.x !== undefined && link.y !== undefined && (
                    <g>
                      <rect
                        x={link.x - pillW / 2}
                        y={link.y - pillH / 2}
                        width={pillW}
                        height={pillH}
                        rx="6"
                        fill="var(--surface-canvas)"
                        stroke="var(--divider)"
                        strokeWidth="0.9"
                      />
                      <text
                        x={link.x}
                        y={link.y + (labelLines.length > 1 ? -3 : 4)}
                        fontSize="11.5"
                        fontWeight="500"
                        fill="var(--text-2)"
                        textAnchor="middle"
                      >
                        {labelLines.at(-1)?.endsWith('…') && <title>{link.label}</title>}
                        {labelLines.map((ln, li) => (
                          <tspan key={li} x={link.x} dy={li ? 14 : 0}>{ln}</tspan>
                        ))}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
            {layout.nodes.map(item => {
              const x = item.x - item.width / 2;
              const y = item.y - item.height / 2;
              const fill = CAT_FILLS[item.idx % CAT_FILLS.length];
              const stroke = CAT_INKS[item.idx % CAT_INKS.length];
              return (
                <g key={item.id}>
                  {poster ? (
                    <rect x={x} y={y} width={item.width} height={item.height} rx="4" fill={fill} stroke={stroke} strokeWidth="1.6" />
                  ) : (
                    generator.toPaths(generator.path(roundedPath(x, y, item.width, item.height, 12), {
                      seed: 31 + item.idx, stroke, strokeWidth: 1.5, roughness: 0.65, bowing: 0.45, fill, fillStyle: 'solid',
                    })).map((p, k) => <path key={k} d={p.d} stroke={p.stroke} strokeWidth={p.strokeWidth} fill={p.fill} />)
                  )}
                  <text x={item.x} y={item.y + (item.lines.length > 1 ? -4 : 4.5)} fontSize="13.5" fontWeight="600" fill="var(--wb-ink)" textAnchor="middle">
                    {item.lines.at(-1)?.endsWith('…') && <title>{item.label}</title>}
                    {item.lines.map((line, lineIdx) => <tspan key={lineIdx} x={item.x} dy={lineIdx ? 17 : 0}>{line}</tspan>)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </Panel>
  );
}

// Keep all values readable when a fixed SVG would overlap or omit labels.
function GroupList({ groups }: { groups: Rows }) {
  return <div className="kit-matrix-grid">{groups.map(([name, ...items], i) => (
    <div key={i} className={'kit-matrix-card is-cat-' + (i % 6 + 1)}>
      <strong>{name}</strong>
      {items.length > 0 && <ul>{items.map((item, j) => <li key={j}>{item}</li>)}</ul>}
    </div>
  ))}</div>;
}

function RadialMindMap({ center, branches }: { center: string; branches: Rows }) {
  const cx = 260;
  const cy = 190;
  const branchR = 112;
  const leafR = 178;
  const total = Math.max(1, branches.length);

  return (
    <div className="oui-mindmap">
      <svg width="520" height="380" viewBox="0 0 520 380" role="img" aria-label={`放射思维导图：${center}`}>
        {branches.map((row, idx) => {
          const angle = -Math.PI / 2 + (idx / total) * Math.PI * 2;
          const bx = cx + branchR * Math.cos(angle);
          const by = cy + branchR * Math.sin(angle);
          const stroke = CAT_INKS[idx % CAT_INKS.length];
          const fill = CAT_FILLS[idx % CAT_FILLS.length];
          const name = measureText(String(row[0] ?? ''), 92);
          const kids = row.slice(1).map(v => String(v ?? '').trim()).filter(Boolean);
          const bw = Math.max(name.width + 22, 72);

          return (
            <g key={idx}>
              <line x1={cx} y1={cy} x2={bx} y2={by} stroke={stroke} strokeWidth="1.8" opacity="0.65" />
              {kids.map((kid, ki) => {
                const spread = (ki - (kids.length - 1) / 2) * 0.28;
                const ka = angle + spread;
                const lx = cx + leafR * Math.cos(ka);
                const ly = cy + leafR * Math.sin(ka);
                const km = measureText(kid, 74);
                return (
                  <g key={ki}>
                    <line x1={bx} y1={by} x2={lx} y2={ly} stroke={stroke} strokeWidth="1.1" strokeDasharray="3 2" opacity="0.5" />
                    <text x={lx} y={ly + 3.5} textAnchor="middle" fontSize="11" fill="var(--text-2)">{km.text}</text>
                  </g>
                );
              })}
              <rect x={bx - bw / 2} y={by - 15} width={bw} height="30" rx="10" fill={fill} stroke={stroke} strokeWidth="1.4" />
              <text x={bx} y={by + 4} textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--wb-ink)">{name.text}</text>
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r="42" fill="var(--cat-1-soft)" stroke="var(--cat-1)" strokeWidth="2" />
        <text x={cx} y={cy + 4.5} textAnchor="middle" fontSize="13.5" fontWeight="700" fill="var(--wb-ink)">
          {measureText(center, 72).text}
        </text>
      </svg>
    </div>
  );
}

export function KitMindMap({ title, center, branches, variant = 'tree' }: { title: string; center: string; branches: Rows; variant?: string }) {
  const radial = variant === 'radial' && branches.length <= 6 && branches.every(row => row.length <= 4);
  const outline = branches.some(row => row.length > 9) || branches.length > 32;
  return (
    <Panel title={title} icon="brain">
      {outline ? <><strong>{center}</strong><GroupList groups={branches} /></> : radial ? <RadialMindMap center={center} branches={branches} /> : <BaseMindMap center={center} branches={branches} />}
    </Panel>
  );
}

export function KitLayers({ title, tiers, variant = 'stack' }: { title: string; tiers: Rows; variant?: string }) {
  const mode = tiers.some(row => row[2]) ? 'stack' : (variant || 'stack');
  return (
    <Panel title={title} icon="layers">
      {mode === 'pyramid' ? (
        <div className="kit-pyramid">
          {tiers.map((row, idx) => {
            const pct = Math.round(44 + ((idx + 1) / Math.max(1, tiers.length)) * 56);
            return (
              <div key={idx} className={`kit-pyramid-tier is-cat-${(idx % 6) + 1}`} style={{ width: `${pct}%` }}>
                <strong>{String(row[0] ?? '')}</strong>
                {row[1] !== undefined && String(row[1]).trim() && <span>{String(row[1])}</span>}
              </div>
            );
          })}
        </div>
      ) : mode === 'concentric' ? (
        <div className="kit-concentric">
          <svg viewBox="0 0 280 280" className="kit-concentric-svg" role="img" aria-label={title}>
            {tiers.slice().reverse().map((row, revIdx) => {
              const idx = tiers.length - 1 - revIdx;
              const r = 36 + ((revIdx + 1) / Math.max(1, tiers.length)) * 96;
              return (
                <g key={idx}>
                  <circle cx="140" cy="140" r={r} fill={CAT_FILLS[idx % CAT_FILLS.length]} stroke={CAT_INKS[idx % CAT_INKS.length]} strokeWidth="1.5" />
                  <text x="140" y={140 - r + 18} textAnchor="middle" fontSize="11.5" fontWeight="600" fill="var(--wb-ink)">
                    {measureText(String(row[0] ?? ''), 90).text}
                  </text>
                </g>
              );
            })}
          </svg>
          <div className="kit-concentric-legend">
            {tiers.map((row, idx) => (
              <div key={idx} className={`kit-concentric-row is-cat-${(idx % 6) + 1}`}>
                <i aria-hidden="true" />
                <div>
                  <strong>{String(row[0] ?? '')}</strong>
                  {row[1] !== undefined && String(row[1]).trim() && <p>{String(row[1])}</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="oui-layers">
          {tiers.map((row, idx) => {
            const name = String(row[0] ?? '');
            const role = String(row[1] ?? '');
            const chipsRaw = row[2] !== undefined ? String(row[2]).trim() : '';
            const chips = chipsRaw ? chipsRaw.split(/[、,，/·|]/).map(s => s.trim()).filter(Boolean) : [];
            return (
              <div key={idx} className={`oui-layer-tier is-cat-${(idx % 6) + 1}`}>
                <div className="oui-layer-index">{String(idx + 1).padStart(2, '0')}</div>
                <div className="oui-layer-main">
                  <div className="oui-layer-head">
                    <strong>{name}</strong>
                    {role && <span>{role}</span>}
                  </div>
                  {chips.length > 0 && (
                    <div className="oui-layer-chips">
                      {chips.map((c, ci) => <span key={ci}>{c}</span>)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

export function BoardMatrix({
  title,
  items,
  variant = 'quadrant',
  axes,
}: {
  title: string;
  items: Rows;
  variant?: string;
  axes?: string[];
}) {
  const mode = variant || 'quadrant';

  if (mode === 'swot') {
    const buckets: Record<string, { label: string; code: string; tone: string; rows: Rows }> = {
      S: { label: '优势 Strengths', code: 'S', tone: 'is-cat-4', rows: [] },
      W: { label: '劣势 Weaknesses', code: 'W', tone: 'is-cat-5', rows: [] },
      O: { label: '机会 Opportunities', code: 'O', tone: 'is-cat-1', rows: [] },
      T: { label: '威胁 Threats', code: 'T', tone: 'is-cat-3', rows: [] },
    };
    items.forEach((row, idx) => {
      const keyRaw = String(row[0] ?? '').trim().toUpperCase();
      const key = keyRaw.startsWith('S') || keyRaw.includes('优') ? 'S'
        : keyRaw.startsWith('W') || keyRaw.includes('劣') ? 'W'
        : keyRaw.startsWith('O') || keyRaw.includes('机') ? 'O'
        : keyRaw.startsWith('T') || keyRaw.includes('威') ? 'T'
        : (['S', 'W', 'O', 'T'][idx % 4]);
      buckets[key].rows.push(row);
    });
    return (
      <Panel title={title} icon="grid">
        <div className="kit-swot">
          {Object.values(buckets).map(b => (
            <div key={b.code} className={`kit-swot-cell ${b.tone}`}>
              <div className="kit-swot-head">
                <b>{b.code}</b>
                <strong>{b.label}</strong>
              </div>
              <ul>
                {b.rows.map((r, ri) => (
                  <li key={ri}>
                    <span>{String(r[1] ?? r[0] ?? '')}</span>
                    {r[2] !== undefined && String(r[2]).trim() && <small>{String(r[2])}</small>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Panel>
    );
  }

  if (mode === 'grid') {
    return (
      <Panel title={title} icon="grid">
        <div className="kit-matrix-grid">
          {items.map((row, idx) => (
            <div key={idx} className={`kit-matrix-card is-cat-${(idx % 6) + 1}`}>
              <div className="kit-matrix-card-top">
                <span className="kit-matrix-tag">{String(row[0] ?? '')}</span>
                {row[3] !== undefined && String(row[3]).trim() && <span className="kit-matrix-score">{String(row[3])}</span>}
              </div>
              <strong>{String(row[1] ?? '')}</strong>
              {row[2] !== undefined && String(row[2]).trim() && <p>{String(row[2])}</p>}
            </div>
          ))}
        </div>
      </Panel>
    );
  }

  // Quadrant 2x2 grouped by first column
  const groups: Array<{ name: string; rows: Rows }> = [];
  const map = new Map<string, Rows>();
  for (const row of items) {
    const q = String(row[0] ?? '象限').trim();
    let list = map.get(q);
    if (!list) { list = []; map.set(q, list); groups.push({ name: q, rows: list }); }
    list.push(row);
  }

  return (
    <Panel title={title} icon="target">
      <div className="kit-quadrant-wrap">
        {axes?.[0] && <div className="kit-quad-axis is-top">{axes[0]}</div>}
        <div className="kit-quadrant-grid">
          {groups.map((g, gi) => (
            <div key={g.name} className={`kit-quad-cell is-cat-${(gi % 6) + 1}`}>
              <strong className="kit-quad-title">{g.name}</strong>
              <div className="kit-quad-items">
                {g.rows.map((r, ri) => (
                  <div key={ri} className="kit-quad-chip">
                    <b>{String(r[1] ?? '')}</b>
                    {r[2] !== undefined && String(r[2]).trim() && <span>{String(r[2])}</span>}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        {axes?.[1] && <div className="kit-quad-axis is-bottom">{axes[1]}</div>}
      </div>
    </Panel>
  );
}

export function BoardVenn({ title, sets, overlap }: { title: string; sets: Rows; overlap?: string[] }) {
  if (sets.length < 2 || sets.length > 3 || sets.some(row => row.length > 4) || (overlap?.length ?? 0) > 3) {
    const groups = overlap?.length ? [...sets, ['交集', ...overlap]] : sets;
    return <Panel title={title} icon="sparkles"><GroupList groups={groups} /></Panel>;
  }
  const count = sets.length;
  const circles = count === 2
    ? [
        { cx: 145, cy: 120, r: 88, tx: 96, ty: 94 },
        { cx: 255, cy: 120, r: 88, tx: 304, ty: 94 },
      ]
    : [
        { cx: 200, cy: 96, r: 78, tx: 200, ty: 58 },
        { cx: 146, cy: 174, r: 78, tx: 108, ty: 194 },
        { cx: 254, cy: 174, r: 78, tx: 292, ty: 194 },
      ];
  const vh = count === 2 ? 236 : 272;
  const centerY = count === 2 ? 120 : 146;

  return (
    <Panel title={title} icon="sparkles">
      <div className="kit-venn">
        <svg viewBox={`0 0 400 ${vh}`} className="kit-venn-svg" role="img" aria-label={title}>
          {sets.map((row, idx) => {
            const c = circles[idx];
            return (
              <g key={idx}>
                <circle cx={c.cx} cy={c.cy} r={c.r} fill={CAT_FILLS[idx % CAT_FILLS.length]} fillOpacity="0.72"
                  stroke={CAT_INKS[idx % CAT_INKS.length]} strokeWidth="1.8" />
                <text x={c.tx} y={c.ty} textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--wb-ink)">
                  {measureText(String(row[0] ?? ''), 90).text}
                </text>
                {row.slice(1).map((item, ii) => (
                  <text key={ii} x={c.tx} y={c.ty + 18 + ii * 15} textAnchor="middle" fontSize="11" fill="var(--text-2)">
                    {measureText(String(item ?? ''), 86).text}
                  </text>
                ))}
              </g>
            );
          })}
          {overlap && overlap.length > 0 && (
            <g>
              <text x="200" y={centerY - 4} textAnchor="middle" fontSize="11.5" fontWeight="700" fill="var(--wb-ink)">交集</text>
              {overlap.map((item, oi) => (
                <text key={oi} x="200" y={centerY + 12 + oi * 14} textAnchor="middle" fontSize="11" fill="var(--text)">
                  {measureText(item, 72).text}
                </text>
              ))}
            </g>
          )}
        </svg>
      </div>
    </Panel>
  );
}

export function BoardSequence({ title, messages }: { title: string; messages: Rows }) {
  const marker = 'seq-' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const layout = useMemo(() => {
    const actors: string[] = [];
    const indexByActor = new Map<string, number>();
    for (const row of messages) {
      for (const raw of [row[0], row[2]]) {
        const name = String(raw ?? '').trim();
        if (name && !indexByActor.has(name)) {
          indexByActor.set(name, actors.length);
          actors.push(name);
        }
      }
    }
    const colW = 156;
    const padX = 24;
    const headY = 16;
    const headH = 34;
    const stepH = 44;
    const width = Math.max(360, padX * 2 + actors.length * colW);
    const height = headY + headH + 24 + messages.length * stepH + 20;
    const actorX = (name: string) => padX + (indexByActor.get(name) ?? 0) * colW + colW / 2;
    return { actors, colW, headY, headH, stepH, width, height, actorX };
  }, [messages]);

  return (
    <Panel title={title} icon="activity">
      <div className="oui-flow">
        <svg
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          style={layout.width <= 1120 ? { width: '100%', maxWidth: layout.width, height: 'auto' } : undefined}
          role="img"
          aria-label={title}
        >
          <defs>
            <marker id={marker} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M1 1.5L9 5L1 8.5L3 5Z" fill="var(--accent)" />
            </marker>
          </defs>
          {layout.actors.map((actor, i) => {
            const cx = layout.actorX(actor);
            const m = measureText(actor, 118);
            const w = Math.max(82, m.width + 24);
            return (
              <g key={actor}>
                <line x1={cx} y1={layout.headY + layout.headH} x2={cx} y2={layout.height - 14}
                  stroke="var(--border)" strokeWidth="1.25" strokeDasharray="4 4" />
                <rect x={cx - w / 2} y={layout.headY} width={w} height={layout.headH} rx="8"
                  fill={CAT_FILLS[i % CAT_FILLS.length]} stroke={CAT_INKS[i % CAT_INKS.length]} strokeWidth="1.4" />
                <text x={cx} y={layout.headY + 21} textAnchor="middle" fontSize="12.5" fontWeight="600" fill="var(--wb-ink)">{m.text}</text>
              </g>
            );
          })}
          {messages.map((row, idx) => {
            const from = String(row[0] ?? '').trim();
            const label = String(row[1] ?? '').trim();
            const to = String(row[2] ?? '').trim();
            const kind = String(row[3] ?? '').trim().toLowerCase();
            const x1 = layout.actorX(from);
            const x2 = layout.actorX(to);
            const y = layout.headY + layout.headH + 30 + idx * layout.stepH;
            const dashed = kind === 'reply' || kind === 'async';
            const self = x1 === x2;
            const midX = self ? x1 + 42 : (x1 + x2) / 2;
            return (
              <g key={idx}>
                {self ? (
                  <path d={`M${x1} ${y - 6} H${x1 + 42} V${y + 10} H${x1 + 4}`} fill="none" stroke="var(--accent)" strokeWidth="1.5"
                    strokeDasharray={dashed ? '4 3' : undefined} markerEnd={`url(#${marker})`} />
                ) : (
                  <line x1={x1} y1={y} x2={x2 + (x2 > x1 ? -4 : 4)} y2={y} stroke="var(--accent)" strokeWidth="1.6"
                    strokeDasharray={dashed ? '4 3' : undefined} markerEnd={`url(#${marker})`} />
                )}
                {label && (
                  <text x={midX} y={y - 7} textAnchor="middle" fontSize="11.5" fill="var(--text)">
                    {measureText(label, 140).text}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </Panel>
  );
}

export function BoardGantt({ title, tasks }: { title: string; tasks: Rows }) {
  const parsed = useMemo(() => {
    const total = Math.max(1, tasks.length);
    return tasks.map((row, idx) => {
      const name = String(row[0] ?? '');
      const sRaw = row[1];
      const eRaw = row[2];
      const group = row[3] !== undefined ? String(row[3]).trim() : '';
      const progRaw = row[4];
      const sNum = typeof sRaw === 'number' ? sRaw : (/^\d+(?:\.\d+)?$/.test(String(sRaw)) ? Number(sRaw) : null);
      const eNum = typeof eRaw === 'number' ? eRaw : (/^\d+(?:\.\d+)?$/.test(String(eRaw)) ? Number(eRaw) : null);
      const start = sNum !== null ? Math.min(92, Math.max(0, sNum)) : Math.round((idx / total) * 68);
      const end = eNum !== null ? Math.min(100, Math.max(start + 8, eNum)) : Math.min(100, start + Math.max(18, Math.round(100 / total)));
      const rangeText = (sNum === null || eNum === null) ? `${String(sRaw ?? '')} → ${String(eRaw ?? '')}` : `${start}% – ${end}%`;
      const prog = progRaw !== undefined ? Math.min(100, Math.max(0, Number(String(progRaw).replace(/%/g, '')) || 0)) : null;
      return { name, start, width: Math.max(8, end - start), group, rangeText, prog, idx };
    });
  }, [tasks]);

  return (
    <Panel title={title} icon="calendar">
      <div className="kit-gantt">
        {parsed.map(t => (
          <div key={t.idx} className={`kit-gantt-row is-cat-${(t.idx % 6) + 1}`}>
            <div className="kit-gantt-info">
              <strong>{t.name}</strong>
              <small>{t.group ? `${t.group} · ` : ''}{t.rangeText}</small>
            </div>
            <div className="kit-gantt-track">
              <div className="kit-gantt-bar" style={{ left: `${t.start}%`, width: `${t.width}%` }}>
                {t.prog !== null && <span className="kit-gantt-prog" style={{ width: `${t.prog}%` }} />}
              </div>
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
