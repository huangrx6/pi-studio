import { useMemo } from 'react';
import rough from 'roughjs';
import { useBoardStyle } from './BoardStyle';

type Row = (string | number)[];

const CAT_FILLS = [
  'var(--cat-1-soft)',
  'var(--cat-2-soft)',
  'var(--cat-3-soft)',
  'var(--cat-4-soft)',
  'var(--cat-5-soft)',
  'var(--cat-6-soft)',
];
const CAT_INKS = [
  'var(--cat-1)',
  'var(--cat-2)',
  'var(--cat-3)',
  'var(--cat-4)',
  'var(--cat-5)',
  'var(--cat-6)',
];

function roundedPath(x: number, y: number, w: number, h: number, r: number): string {
  const rad = Math.min(r, w / 2, h / 2);
  return `M${x + rad} ${y}H${x + w - rad}Q${x + w} ${y} ${x + w} ${y + rad}V${y + h - rad}Q${x + w} ${y + h} ${x + w - rad} ${y + h}H${x + rad}Q${x} ${y + h} ${x} ${y + h - rad}V${y + rad}Q${x} ${y} ${x + rad} ${y}Z`;
}

function measureText(raw: string, maxUnits: number): { text: string; width: number } {
  const chars = Array.from(String(raw || ''));
  let units = 0;
  for (let i = 0; i < chars.length; i++) {
    units += chars[i].charCodeAt(0) > 255 ? 13.5 : 7.8;
    if (units > maxUnits) return { text: chars.slice(0, Math.max(1, i - 1)).join('') + '…', width: maxUnits };
  }
  return { text: raw, width: units };
}

/** Excalidraw-inspired horizontal radial mindmap with hand-drawn rounded nodes and smooth Bezier branches. */
export function BoardMindMap({ center, branches }: { center: string; branches: Row[]; preview?: boolean }) {
  const poster = useBoardStyle()?.style === 'poster';
  const generator = useMemo(() => rough.generator(), []);
  const shown = branches;

  const layout = useMemo(() => {
    const centerMeas = measureText(center, 150);
    const rootW = Math.max(centerMeas.width + 40, 118);
    const rootH = 48;
    const rootX = 20;

    const branchX = rootX + rootW + 58;
    const leafGapX = 42;
    const leafH = 30;
    const leafGapY = 8;
    const groupGapY = 18;

    let cursorY = 18;
    let maxX = branchX + 180;

    const groups = shown.map((row, idx) => {
      const name = String(row[0] ?? '');
      const kids = row.slice(1).map(v => String(v ?? '').trim()).filter(Boolean);
      const branchMeas = measureText(name, 140);
      const branchW = Math.max(branchMeas.width + 30, 96);
      const branchH = 36;

      const leavesTotalH = kids.length ? kids.length * leafH + (kids.length - 1) * leafGapY : branchH;
      const groupH = Math.max(branchH, leavesTotalH);
      const branchY = cursorY + (groupH - branchH) / 2;

      const leafStartX = branchX + branchW + leafGapX;
      const leaves = kids.map((leafText, li) => {
        const lm = measureText(leafText, 200);
        const lw = Math.max(lm.width + 24, 72);
        const ly = cursorY + (groupH - leavesTotalH) / 2 + li * (leafH + leafGapY);
        maxX = Math.max(maxX, leafStartX + lw + 20);
        return { text: lm.text, full: leafText, x: leafStartX, y: ly, w: lw, h: leafH };
      });
      maxX = Math.max(maxX, branchX + branchW + 24);

      const group = {
        idx,
        name: branchMeas.text,
        full: name,
        x: branchX,
        y: branchY,
        w: branchW,
        h: branchH,
        fill: CAT_FILLS[idx % CAT_FILLS.length],
        stroke: CAT_INKS[idx % CAT_INKS.length],
        leaves,
      };
      cursorY += groupH + groupGapY;
      return group;
    });

    const totalH = Math.max(cursorY + 6, rootH + 36);
    const rootY = (totalH - rootH) / 2;
    return { width: maxX, height: totalH, root: { text: centerMeas.text, full: center, x: rootX, y: rootY, w: rootW, h: rootH }, groups };
  }, [center, shown]);

  const { width, height, root, groups } = layout;
  const rootAnchorX = root.x + root.w;
  const rootAnchorY = root.y + root.h / 2;

  return (
    <div className="oui-mindmap">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`思维导图：${center}`}>
        {/* Branches & leaf Bezier curves */}
        {groups.map(grp => {
          const bx = grp.x;
          const by = grp.y + grp.h / 2;
          const midX = (rootAnchorX + bx) / 2;
          const curve = `M${rootAnchorX} ${rootAnchorY}C${midX} ${rootAnchorY} ${midX} ${by} ${bx} ${by}`;
          return (
            <g key={`c-${grp.idx}`}>
              <path d={curve} fill="none" stroke={grp.stroke} strokeWidth="1.8" strokeLinecap="round" opacity="0.65" />
              {grp.leaves.map((leaf, li) => {
                const lx1 = grp.x + grp.w;
                const ly1 = by;
                const lx2 = leaf.x;
                const ly2 = leaf.y + leaf.h / 2;
                const lmid = (lx1 + lx2) / 2;
                return (
                  <path
                    key={`lc-${li}`}
                    d={`M${lx1} ${ly1}C${lmid} ${ly1} ${lmid} ${ly2} ${lx2} ${ly2}`}
                    fill="none"
                    stroke={grp.stroke}
                    strokeWidth="1.25"
                    strokeLinecap="round"
                    opacity="0.45"
                  />
                );
              })}
            </g>
          );
        })}

        {/* Root node */}
        <g>
          <title>{root.full}</title>
          {poster ? (
            <rect x={root.x} y={root.y} width={root.w} height={root.h} rx="6" fill="var(--poster-dark)" />
          ) : (
            generator.toPaths(generator.path(roundedPath(root.x, root.y, root.w, root.h, 14), {
              seed: 17,
              stroke: 'var(--wb-blue)',
              strokeWidth: 1.7,
              roughness: 0.65,
              bowing: 0.4,
              fill: 'var(--cat-1-soft)',
              fillStyle: 'solid',
            })).map((p, i) => <path key={i} d={p.d} stroke={p.stroke} strokeWidth={p.strokeWidth} fill={p.fill} />)
          )}
          <text
            x={root.x + root.w / 2}
            y={root.y + root.h / 2 + 5}
            textAnchor="middle"
            fontSize="14.5"
            fontWeight="700"
            fill={poster ? 'var(--poster-light)' : 'var(--wb-ink)'}
          >
            {root.text}
          </text>
        </g>

        {/* Branch & leaf nodes */}
        {groups.map(grp => (
          <g key={`g-${grp.idx}`}>
            <g>
              <title>{grp.full}</title>
              {poster ? (
                <rect x={grp.x} y={grp.y} width={grp.w} height={grp.h} rx="4" fill={grp.fill} stroke={grp.stroke} strokeWidth="1.5" />
              ) : (
                generator.toPaths(generator.path(roundedPath(grp.x, grp.y, grp.w, grp.h, 10), {
                  seed: 40 + grp.idx,
                  stroke: grp.stroke,
                  strokeWidth: 1.35,
                  roughness: 0.65,
                  bowing: 0.4,
                  fill: grp.fill,
                  fillStyle: 'solid',
                })).map((p, i) => <path key={i} d={p.d} stroke={p.stroke} strokeWidth={p.strokeWidth} fill={p.fill} />)
              )}
              <text
                x={grp.x + grp.w / 2}
                y={grp.y + grp.h / 2 + 4.5}
                textAnchor="middle"
                fontSize="13"
                fontWeight="600"
                fill="var(--wb-ink)"
              >
                {grp.name}
              </text>
            </g>
            {grp.leaves.map((leaf, li) => (
              <g key={`l-${li}`}>
                <title>{leaf.full}</title>
                <rect
                  x={leaf.x}
                  y={leaf.y}
                  width={leaf.w}
                  height={leaf.h}
                  rx="8"
                  fill="var(--surface-canvas)"
                  stroke={grp.stroke}
                  strokeOpacity="0.35"
                  strokeWidth="1"
                />
                <text
                  x={leaf.x + 12}
                  y={leaf.y + leaf.h / 2 + 4}
                  textAnchor="start"
                  fontSize="12"
                  fill="var(--text)"
                >
                  {leaf.text}
                </text>
              </g>
            ))}
          </g>
        ))}
      </svg>
    </div>
  );
}

/** Visual milestone timeline / story arc. */
export function BoardTimeline({ events }: { events: Row[]; preview?: boolean }) {
  const shown = events;
  return (
    <ol className="oui-timeline">
      {shown.map((row, idx) => {
        const hasThree = row.length >= 3 && String(row[2] ?? '').trim() !== '';
        const stage = hasThree ? String(row[0]) : `阶段 ${idx + 1}`;
        const title = hasThree ? String(row[1]) : String(row[0]);
        const detail = hasThree ? String(row[2]) : String(row[1] ?? '');
        return (
          <li key={idx} className={`oui-tl-item is-cat-${(idx % 6) + 1}`}>
            <span className="oui-tl-marker" aria-hidden="true">
              <i />
            </span>
            <div className="oui-tl-card">
              <span className="oui-tl-stage">{stage}</span>
              <strong className="oui-tl-title">{title}</strong>
              {detail && <p className="oui-tl-detail">{detail}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Pastel visual concept / character card grid. */
export function BoardCards({ items }: { items: Row[]; preview?: boolean }) {
  const shown = items;
  return (
    <div className="oui-cards">
      {shown.map((row, idx) => {
        const name = String(row[0] ?? '');
        const body = String(row[1] ?? '');
        const tag = row[2] !== undefined && String(row[2]).trim() ? String(row[2]).trim() : '';
        return (
          <article key={idx} className={`oui-card-tile is-cat-${(idx % 6) + 1}`}>
            <div className="oui-card-tile-head">
              <i className="oui-card-dot" aria-hidden="true" />
              <strong>{name}</strong>
              {tag && <span className="oui-card-tag">{tag}</span>}
            </div>
            <p className="oui-card-body">{body}</p>
          </article>
        );
      })}
    </div>
  );
}

/** Stacked architectural / conceptual layers diagram. */
export function BoardLayers({ tiers }: { tiers: Row[]; preview?: boolean }) {
  const shown = tiers;
  return (
    <div className="oui-layers">
      {shown.map((row, idx) => {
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
  );
}
