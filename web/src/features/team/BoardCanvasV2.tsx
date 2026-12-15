import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { Formula, icons, Ink, SceneContext, useImageSource, useTarget, type SceneInteraction } from './BoardSceneParts';
import type { BoardCanvasScene, CanvasArrow, CanvasCallout, CanvasElement, CanvasIcon, CanvasRect } from './board-v2';
import {
  ARROW_FONT_SIZE, boxShape, canvasArrow, canvasBounds, canvasPath, ellipsePath, fitCanvasText, imageBounds, layoutArrows, sceneCanvas, textUnits,
} from './board-canvas-layout';
import './styles/board-canvas-v2.css';

const TextMeasure = createContext(textUnits);
const ArrowLayout = createContext<ReturnType<typeof layoutArrows>>(new Map());

// Shared OffscreenCanvas + font-keyed measurement cache across all board cards.
// Prevents N× OffscreenCanvas allocation, N× getComputedStyle() layout flushes,
// and N× synchronous second React commits when entering a thread with many cards.
type TextMeasurer = (value: string) => number;
let sharedCanvasCtx: OffscreenCanvasRenderingContext2D | null | undefined;
const measurerByFont = new Map<string, TextMeasurer>();
let lastKnownMeasurer: TextMeasurer | null = null;
let fontsListenerAttached = false;
const fontRefreshListeners = new Set<() => void>();

function getSharedCanvasCtx(): OffscreenCanvasRenderingContext2D | null {
  if (sharedCanvasCtx === undefined) {
    try {
      sharedCanvasCtx = typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(1, 1).getContext('2d')
        : null;
    } catch {
      sharedCanvasCtx = null;
    }
  }
  return sharedCanvasCtx;
}

function getMeasurerForFont(fontKey: string, em: number): TextMeasurer {
  const cached = measurerByFont.get(fontKey);
  if (cached) return cached;
  const ctx = getSharedCanvasCtx();
  if (!ctx || !Number.isFinite(em) || em <= 0) return textUnits;
  const widthCache = new Map<string, number>();
  const fn: TextMeasurer = (value: string) => {
    const hit = widthCache.get(value);
    if (hit !== undefined) return hit;
    ctx.font = fontKey;
    const width = ctx.measureText(value).width / em;
    if (widthCache.size > 4000) widthCache.clear();
    widthCache.set(value, width);
    return width;
  };
  if (measurerByFont.size > 16) measurerByFont.clear();
  measurerByFont.set(fontKey, fn);
  lastKnownMeasurer = fn;
  return fn;
}

function ensureFontsListener() {
  if (fontsListenerAttached || typeof document === 'undefined' || !document.fonts) return;
  fontsListenerAttached = true;
  document.fonts.addEventListener('loadingdone', () => {
    measurerByFont.clear();
    lastKnownMeasurer = null;
    for (const listener of fontRefreshListeners) listener();
  });
}

// Measure in ems with the font inherited by this SVG. Zoom and camera
// transforms have no effect on line wrapping or column proportions.
function useTextMeasure() {
  const svg = useRef<SVGSVGElement>(null);
  const [measure, setMeasure] = useState<TextMeasurer>(() => lastKnownMeasurer ?? textUnits);
  useLayoutEffect(() => {
    ensureFontsListener();
    const refresh = () => {
      if (!svg.current) return;
      const style = getComputedStyle(svg.current);
      const em = parseFloat(style.fontSize);
      const fontKey = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const next = getMeasurerForFont(fontKey, em);
      setMeasure(() => next);
    };
    if (!lastKnownMeasurer) {
      refresh();
    }
    fontRefreshListeners.add(refresh);
    return () => { fontRefreshListeners.delete(refresh); };
  }, []);
  return { svg, measure };
}

type RectElement = Extract<CanvasElement, CanvasRect>;
type LabelProps = {
  text: string; w: number; h: number; size?: number; x?: number; y?: number;
  align?: 'left' | 'center' | 'right'; className?: string;
};

function Label({ text, w, h, size = 22, x = 0, y = 0, align = 'center', className }: LabelProps) {
  const measure = useContext(TextMeasure);
  const { lines, size: fit, leading } = fitCanvasText(text, w, h, size, measure);
  const ax = x + (align === 'left' ? 0 : align === 'right' ? w : w / 2);
  return <text className={className} fill="currentColor" fontSize={fit} dominantBaseline="central"
    textAnchor={align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle'}>
    {lines.map((line, i) => <tspan key={i} x={ax} y={y + h / 2 + (i - (lines.length - 1) / 2) * leading}
      textLength={measure(line) * fit > w ? w : undefined} lengthAdjust="spacingAndGlyphs">{line}</tspan>)}
  </text>;
}

function SymbolNode({ name, w, h, label, detail, emphasis }: {
  name: CanvasIcon; w: number; h: number; label: string; detail?: string; emphasis?: boolean;
}) {
  const Glyph = icons[name];
  const radius = Math.min(w * .25, h * .19);
  const size = radius * 1.1;
  const textStart = h * .43;
  const titleHeight = (h - textStart) * (detail ? .36 : 1);
  const detailHeight = h - textStart - titleHeight;
  return <g className="bcv-symbol" data-emphasis={emphasis}>
    <g transform={`translate(${w / 2} ${h * .21})`}>
      {emphasis && <circle r={radius} className="bcv-orbit" />}
      <circle r={radius * .88} className="bcv-medallion" />
      <Glyph aria-hidden="true" size={size} x={-size / 2} y={-size / 2}
        style={{ width: size, height: size }} strokeWidth={1.65} />
    </g>
    <Label text={label} x={-w * .04} w={w * 1.08} y={textStart} h={titleHeight} size={emphasis ? 23 : 20} className="bcv-title" />
    {detail && <Label text={detail} x={-w * .06} w={w * 1.12} y={textStart + titleHeight} h={detailHeight}
      size={14} className="bcv-detail" />}
  </g>;
}

function Box({ el, w, h }: { el: Extract<CanvasElement, { kind: 'box' }>; w: number; h: number }) {
  if (el.shape === 'symbol' && el.icon) return <SymbolNode name={el.icon} w={w} h={h}
    label={el.label} detail={el.detail} emphasis={el.emphasis} />;
  const { d, rim, lip = 0 } = boxShape(el.shape === 'pill' && (el.detail || h > 58) ? 'rounded' : el.shape, w, h);
  const diamond = el.shape === 'diamond';
  const width = w * (diamond ? .64 : el.shape === 'pill' && !el.detail ? .8 : .88);
  const height = (h - 3 * lip) * (diamond ? .55 : .82);
  const x = (w - width) / 2, y = (h + lip - height) / 2;
  const Glyph = el.icon && icons[el.icon];
  const badgeSize = Glyph ? Math.min(34, width * .22, height * .6) : 0;
  const iconSize = badgeSize * .56;
  const inset = Glyph ? badgeSize + 10 : 0;
  const textAlign = Glyph && !diamond ? 'left' : 'center';
  return <>
    <path d={d} className="bcv-shape" data-emphasis={el.emphasis} />
    <Ink id={el.id} d={d} className="bcv-frame" width={el.emphasis ? 2.1 : 1.55}
      tier={el.emphasis ? 'primary' : 'secondary'} />
    {rim && <Ink id={el.id + ':rim'} d={rim} tier="secondary" width={1.4} />}
    {Glyph && <>
      <rect
        x={x}
        y={y + (height - badgeSize) / 2}
        width={badgeSize}
        height={badgeSize}
        rx={Math.min(10, badgeSize * .32)}
        className="bcv-box-icon-bg"
        data-emphasis={el.emphasis}
      />
      <Glyph
        x={x + (badgeSize - iconSize) / 2}
        y={y + (height - iconSize) / 2}
        size={iconSize}
        style={{ width: iconSize, height: iconSize }}
        className="bcv-box-icon-glyph"
        data-emphasis={el.emphasis}
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </>}
    <Label text={el.label} x={x + inset} y={y} w={width - inset} h={el.detail ? height * .44 : height}
      align={textAlign} size={el.emphasis ? 21 : 19} className="bcv-title" />
    {el.detail && <Label text={el.detail} x={x + inset} y={y + height * .44} w={width - inset} h={height * .56}
      align={textAlign} size={h >= 72 ? 16 : 14} className="bcv-detail" />}
  </>;
}

function Callout({ el, w, h, overlay }: { el: CanvasCallout; w: number; h: number; overlay: boolean }) {
  const circle = el.style === 'circle', sticky = el.style === 'sticky';
  const width = w * (circle ? .74 : .92), height = h * (circle ? .68 : .84);
  const fold = Math.min(w / 4, h / 4, 14);
  const barH = Math.max(18, Math.min(h * .52, 28));
  const mark = (d: string) => <Ink id={el.id} d={d} width={circle ? 2.5 : 1.6} tier="primary" />;
  return <g className="bcv-callout" data-style={el.style}>
    {sticky ? <>
      <rect width={w} height={h} className="bcv-note" rx={6} />
      {mark(boxShape('rounded', w, h).d)}
      <path d={`M${w - fold} ${h}L${w} ${h - fold}V${h}Z`} fill="currentColor" opacity=".26" />
    </> : circle ? <>
      <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} className="bcv-circle" />
      {mark(ellipsePath(w, h))}
    </> : overlay ? <rect width={w} height={h} rx={10} className="bcv-highlight" /> : <>
      <rect width={w} height={h} rx={12} className="bcv-highlight-card" />
      <rect x={12} y={(h - barH) / 2} width={4} height={barH} rx={2} className="bcv-highlight-bar" />
    </>}
    <Label text={el.text} w={sticky || circle || overlay ? width : Math.max(40, w - 38)} h={height}
      x={sticky || circle || overlay ? (w - width) / 2 : 24} y={(h - height) / 2}
      className={overlay ? 'bcv-caption' : 'bcv-title'} size={18} />
  </g>;
}

function Arrow({ el, area }: { el: CanvasArrow; area: CanvasRect }) {
  const measure = useContext(TextMeasure);
  const { d, angle, to, label: { x, y, w, h } } = useContext(ArrowLayout).get(el.id) ?? canvasArrow(el, area, measure);
  return <>
    <path d={d} className="bcv-hit" />
    <Ink id={el.id} d={d} className={el.dashed ? 'bcv-dashed' : ''} width={1.85} tier="arrow" />
    <g transform={`translate(${to}) rotate(${angle})`}>
      <path fill="none" d="M-11.5 -5.2L0 0L-11.5 5.2" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </g>
    {el.label && <g className="bcv-link-caption" transform={`translate(${x} ${y})`}>
      <rect width={w} height={h} rx={h / 2} className="bcv-arrow-label" />
      <Label text={el.label} w={w - 12} h={h - 6} x={6} y={3} size={ARROW_FONT_SIZE} />
    </g>}
  </>;
}

function Bitmap({ el, w, h }: { el: Extract<CanvasElement, { kind: 'image' }>; w: number; h: number }) {
  const src = useImageSource(el.assetId);
  const [failed, setFailed] = useState('');
  if (src && failed !== src) return <image href={src} width={w} height={h}
    preserveAspectRatio="xMidYMid meet" onError={() => setFailed(src)} />;
  return <>
    <rect width={w} height={h} rx={8} className="bcv-zone" />
    <Label text={el.alt} w={w} h={h} className="bcv-detail" />
  </>;
}

function DataTable({ el, w, h }: { el: Extract<CanvasElement, { kind: 'table' }>; w: number; h: number }) {
  const rowHeight = h / (el.rows.length + 1);
  const measure = useContext(TextMeasure);
  const widths = el.columns.map((v, i) => Math.max(measure(v), ...el.rows.map(r => measure(r[i]))));
  const available = Math.max(0, w - 10 * widths.length);
  const fontSize = Math.min(20, rowHeight * .66, Math.max(14, available / widths.reduce((a, b) => a + b)));
  // Reserve space for short columns and wrap longer cells when constrained.
  const weights = widths.map(units => 10 + fontSize * Math.max(1, units));
  const total = weights.reduce((a, b) => a + b);
  const lines = Math.max(1, Math.floor((rowHeight - 2) / (fontSize * 1.18)));
  const cell = (text: string) => <span title={text} style={{ WebkitLineClamp: lines }}>{text}</span>;
  return <foreignObject width={w} height={h}>
    <table className="bcv-table" style={{ fontSize }}>
      <colgroup>{weights.map((weight, i) => <col key={i} style={{ width: weight * 100 / total + '%' }} />)}</colgroup>
      <thead><tr>{el.columns.map((v, i) => <th key={i} scope="col">{cell(v)}</th>)}</tr></thead>
      <tbody>{el.rows.map((row, i) => <tr key={i}>{row.map((v, j) => j === 0
        ? <th key={j} scope="row">{cell(v)}</th> : <td key={j}>{cell(v)}</td>)}</tr>)}</tbody>
    </table>
  </foreignObject>;
}

function RectContent({ el, w, h, overlay }: { el: RectElement; w: number; h: number; overlay: boolean }) {
  switch (el.kind) {
    case 'zone': {
      const d = boxShape('rounded', w, h).d;
      const labelWidth = w * (el.sideLabelWidth ?? 1);
      const inset = Math.min(18, labelWidth * .12);
      const y = el.sideLabelWidth ? h / 2 : Math.min(24, h / 2);
      const labelHeight = Math.min(el.sideLabelWidth ? 54 : 28, h * .82);
      const barHeight = Math.min(15, h * .42);
      return <>
        <path d={d} className="bcv-zone" />
        <Ink id={el.id} d={d} className="bcv-zone-outline" width={1.25} tier="zone" />
        <rect x={inset} y={y - barHeight / 2} width={Math.min(4, w * .04)} height={barHeight} rx={2} fill="currentColor" />
        <Label text={el.label} x={inset + 11} w={Math.max(1, labelWidth - 2 * inset - 11)}
          y={y - labelHeight / 2} h={labelHeight} align="left" size={18} />
      </>;
    }
    case 'box': return <Box el={el} w={w} h={h} />;
    case 'callout': return <Callout el={el} w={w} h={h} overlay={overlay} />;
    case 'text': return <Label text={el.text} w={w} h={h} size={{ sm: 18, md: 23, lg: 34 }[el.size || 'md']}
      align={el.align} className={el.size === 'lg' ? 'bcv-headline' : undefined} />;
    case 'table': return <DataTable el={el} w={w} h={h} />;
    case 'formula': return <foreignObject width={w} height={h}>
      <div className="bcv-formula" style={{ fontSize: Math.min(38, h * .48) }}><Formula tex={el.tex} /></div>
    </foreignObject>;
    case 'image': return <Bitmap el={el} w={w} h={h} />;
    case 'icon': {
      const Symbol = icons[el.name];
      const size = Math.min(w, h);
      // The nested SVG viewport in Chromium uses its width/height attributes.
      // Set those as well as the CSS size used by the app's toolbar icons.
      return <Symbol aria-hidden="true" size={size} x={(w - size) / 2} y={(h - size) / 2} strokeWidth={1.65}
        style={{ width: size, height: size }} />;
    }
  }
}

function Shape({ el, area, overlay }: { el: CanvasElement; area: CanvasRect; overlay: boolean }) {
  switch (el.kind) {
    case 'path': {
      const d = canvasPath(el, area);
      return <>
        <path d={d} className={el.closed ? 'bcv-shape' : 'bcv-hit'} data-fill={el.fill} />
        {!el.fill && <Ink id={el.id} d={d} className={el.dashed ? 'bcv-dashed' : ''} width={2.4} />}
      </>;
    }
    case 'arrow': return <Arrow el={el} area={area} />;
    case 'ellipse': {
      const w = el.rx * 2 * area.w, h = el.ry * 2 * area.h;
      return <g transform={`translate(${(el.cx - el.rx) * area.w} ${(el.cy - el.ry) * area.h})`}>
        <ellipse data-captioned={el.caption ? true : undefined} className="bcv-shape" cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} />
        <Ink id={el.id} d={ellipsePath(w, h)} width={2} />
        {el.label && <Label text={el.label} w={w * .76} h={h * .62} x={w * .12} y={h * .19} className="bcv-title" />}
      </g>;
    }
    default: {
      const { x, y, w, h } = canvasBounds(el, area);
      return <g transform={`translate(${x} ${y})`}>
        <rect width={w} height={h} fill="transparent" />
        <RectContent el={el} w={w} h={h} overlay={overlay} />
      </g>;
    }
  }
}

function elementLabel(el: CanvasElement) {
  switch (el.kind) {
    case 'text': case 'callout': return el.text;
    case 'icon': return el.label || el.name;
    case 'formula': return el.tex;
    case 'table': return el.columns.join(' · ');
    case 'image': return el.alt;
    case 'path': return el.caption || (el.closed ? '轮廓' : '曲线');
    case 'ellipse': return el.caption || el.label || '椭圆';
    case 'arrow': return el.label || '箭头';
    default: return el.label;
  }
}

function elementStageDelay(el: CanvasElement, index: number) {
  if (el.kind === 'text' && el.size === 'lg') return { stage: 'title', delayMs: 0 };
  if (el.kind === 'zone') return { stage: 'zone', delayMs: 110 + Math.min(index, 4) * 55 };
  if (el.kind === 'arrow') return { stage: 'arrow', delayMs: 480 + Math.min(index, 8) * 55 };
  if (el.kind === 'callout') return { stage: 'callout', delayMs: 820 };
  return { stage: 'node', delayMs: 200 + Math.min(index, 8) * 60 };
}

function Element({ el, area, overlay, index }: { el: CanvasElement; area: CanvasRect; overlay: boolean; index: number }) {
  const label = elementLabel(el);
  const { stage, delayMs } = elementStageDelay(el, index);
  const style = { '--bcv-delay': delayMs + 'ms' } as CSSProperties;
  return <g {...useTarget(el.id, label)} className="bcv-el" data-kind={el.kind} data-stage={stage} data-tone={el.tone} style={style}>
    <title>{label}</title>
    <Shape el={el} area={area} overlay={overlay} />
  </g>;
}

function Drawing({ scene, animate = false, live = false, replayKey = 0, explicitSize = false }: {
  scene: BoardCanvasScene; animate?: boolean; live?: boolean; replayKey?: number; explicitSize?: boolean;
}) {
  const { svg, measure } = useTextMeasure();
  const slot = scene.imageSlot;
  const src = useImageSource(slot?.assetId || '');
  const [failed, setFailed] = useState('');
  const [measured, setMeasured] = useState<{ src: string; area: CanvasRect }>();
  const [skipped, setSkipped] = useState(false);
  useEffect(() => { setSkipped(false); }, [animate, replayKey, scene]);
  const world = useMemo(() => sceneCanvas(scene), [scene.canvasSize?.[0], scene.canvasSize?.[1]]);
  // Providers can return a different aspect ratio from the prompt. Anchor
  // the arrows to the actual image, excluding any letterboxing.
  useEffect(() => {
    if (!src) { setMeasured(undefined); return; }
    const picture = new Image();
    picture.onload = () => {
      if (picture.naturalWidth && picture.naturalHeight) {
        setMeasured({ src, area: imageBounds([picture.naturalWidth, picture.naturalHeight]) });
      }
    };
    picture.src = src;
    return () => { picture.onload = null; };
  }, [src]);
  const illustrated = Boolean(slot && src && src !== failed);
  const area = !slot || !illustrated ? world
    : measured && measured.src === src ? measured.area : imageBounds(slot.aspectRatio);
  const elements = slot && illustrated ? slot.annotations : scene.elements;
  const arrows = useMemo(() => layoutArrows(elements, area, measure), [elements, area, measure]);
  const imageTarget = useTarget(slot?.assetId || '_illustration', slot?.caption || scene.alt);
  const playing = animate && !live && !skipped && !illustrated;
  return <section className="board-canvas-v2" aria-label={scene.alt} data-illustrated={illustrated}
    data-flow={!slot && elements.filter(el => el.kind === 'box').length >= 4 || undefined}
    data-explicit-size={explicitSize ? 'true' : undefined}
    data-live={live ? 'true' : undefined}
    data-animate={playing ? 'true' : undefined} onClick={() => { if (playing) setSkipped(true); }}>
    <TextMeasure.Provider value={measure}>
      <ArrowLayout.Provider value={arrows}>
        <svg
          key={replayKey}
          ref={svg}
          viewBox={[world.x, world.y, world.w, world.h].join(' ')}
          preserveAspectRatio="xMidYMid meet"
          width={explicitSize ? world.w : undefined}
          height={explicitSize ? world.h : undefined}
          aria-label={scene.alt}
          className="bcv-world"
        >
          {illustrated && <image {...imageTarget} href={src} x={area.x} y={area.y} width={area.w} height={area.h}
            preserveAspectRatio="xMidYMid meet" onError={() => setFailed(src!)} />}
          {elements.map((el, i) => <Element key={el.id} el={el} area={area} overlay={illustrated} index={i} />)}
        </svg>
      </ArrowLayout.Provider>
    </TextMeasure.Provider>
    {slot && illustrated && <div className="bcv-image-caption">{slot.caption}</div>}
  </section>;
}

export const BoardCanvasV2 = memo(function BoardCanvasV2({ scene, images, selectedId, onSelect, animate = false, live = false, replayKey = 0, explicitSize = false }: SceneInteraction & {
  scene: BoardCanvasScene; animate?: boolean; live?: boolean; replayKey?: number; explicitSize?: boolean;
}) {
  const sketch = useCanvasStyle() === 'sketch';
  const contextValue = useMemo(
    () => ({ images, selectedId, onSelect, sketch }),
    [images, selectedId, onSelect, sketch],
  );
  return <SceneContext.Provider value={contextValue}>
    <Drawing scene={scene} animate={animate} live={live} replayKey={replayKey} explicitSize={explicitSize} />
  </SceneContext.Provider>;
});
