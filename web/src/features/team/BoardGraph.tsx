import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LayoutGrid, LocateFixed, Minus, Pause, Play, Plus, RotateCcw, Square, Workflow } from 'lucide-react';
import { Select } from '../../shared/ui/Select';
import { SketchBox, type SketchBoxVariant } from '../../shared/sketch/SketchBox';
import { fitScale, layoutBoard, layoutTurns, MIN_SCALE, turnEdge, turnInset, type BoardNode, type Direction } from './board-layout';
import './styles/board.css';

export type GraphItem = BoardNode & { body: ReactNode; variant?: SketchBoxVariant; kind?: string };
type Camera = { x: number; y: number; scale: number };
type Props = {
  items: GraphItem[];
  label: string;
  live?: boolean;
  navigation?: ReactNode;
  comparison?: boolean;
  turns?: {
    current: string; selected: string; focus?: { id: string };
    includedIds?: Set<string>;
    onSelect: (id: string) => void;
    onClearSelection?: () => void;
    onClearElement?: () => void;
    onToggleContext?: (id: string) => void;
    controls: ReactNode;
  };
};

function scaleAt(camera: Camera, ratio: number, x: number, y: number) {
  const scale = Math.min(2.5, Math.max(MIN_SCALE, camera.scale * ratio));
  return { scale, x: x - (x - camera.x) * scale / camera.scale, y: y - (y - camera.y) * scale / camera.scale };
}

export function BoardGraph({ items, label, navigation, live, comparison, turns }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const marker = useId().replace(/[^a-z0-9]/gi, '');
  const [view, setView] = useState({ width: 960, height: 600 });
  const [rightOcclusion, setRightOcclusion] = useState(0);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [direction, setDirection] = useState<Direction>(() => (turns ? 'vertical' : 'auto'));
  const [manual, setManual] = useState<Camera | null>(null);
  const measuredViewRef = useRef<{ width: number; height: number } | null>(null);
  const occlusionRef = useRef(0);
  const [interacting, setInteracting] = useState(false);
  const wheelIdleTimer = useRef<number>();
  const drag = useRef<{ id: number; x: number; y: number; startX: number; startY: number } | null>(null);
  const [replay, setReplay] = useState<{ index: number; paused: boolean } | null>(null);
  // Text editing and streaming rerender the controls independently of geometry.
  const spec = JSON.stringify(items.map(({ id, parents, title, width }) => ({ id, parents, title, width })));
  const ids = JSON.stringify(items.map(item => item.id));
  const multi = Boolean(turns);
  const effectiveView = useMemo(
    () => ({ width: Math.max(240, view.width - rightOcclusion), height: view.height }),
    [view.width, view.height, rightOcclusion],
  );
  const layout = useMemo(() => multi ? layoutTurns(JSON.parse(spec), effectiveView, direction) : layoutBoard(JSON.parse(spec), heights, effectiveView,
    direction === 'auto' && comparison ? 'vertical' : direction), [spec, effectiveView, heights, comparison, direction, multi]);
  const byId = useMemo(() => new Map(layout.boxes.map(b => [b.id, b])), [layout]);
  const activePath = useMemo(() => {
    const path = new Set<string>();
    let node = turns && byId.get(turns.current);
    while (node && !path.has(node.id)) {
      path.add(node.id);
      node = byId.get(node.parents[0]);
    }
    return path;
  }, [byId, turns?.current]);
  const [overview, setOverview] = useState(false);
  const [pinned, setPinned] = useState('');
  const focused = turns && !overview ? byId.get(pinned || turns.current) : undefined;
  const target = focused ?? layout;
  const scale = fitScale(effectiveView, target, multi ? turnInset : undefined);
  const camera = manual ?? {
    x: (effectiveView.width - target.width * scale) / 2 - (focused?.x ?? 0) * scale,
    y: (effectiveView.height - target.height * scale) / 2 - (focused?.y ?? 0) * scale,
    scale,
  };
  const focus = (id: string) => {
    setOverview(false);
    setManual(null);
    setPinned(id);
  };
  const lastFocus = useRef(turns?.focus);
  useLayoutEffect(() => {
    if (turns?.focus && lastFocus.current !== turns.focus && byId.has(turns.focus.id)) {
      lastFocus.current = turns.focus;
      focus(turns.focus.id);
    }
  }, [turns?.focus, byId]);
  const current = useRef(camera);
  current.current = camera;
  const nodes = new Map(items.map(item => [item.id, item]));
  const visible = replay && new Set(layout.boxes.slice(0, replay.index + 1).map(box => box.id));
  const previousIds = useRef(new Set(nodes.keys()));
  useLayoutEffect(() => {
    const old = previousIds.current;
    previousIds.current = new Set(nodes.keys());
    // Only reveal newly appended race results. Streaming text never restarts playback.
    const first = layout.boxes.reduce((n, box, i) => old.has(box.id) ? i + 1 : n, 0);
    const animate = !multi && live && first < layout.boxes.length &&
      document.documentElement.dataset.reducedMotion !== 'true' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    setReplay(animate ? { index: first, paused: false } : null);
  }, [ids, live, multi]);

  useEffect(() => {
    if (!replay || replay.paused) return;
    const timer = window.setTimeout(() => {
      const index = replay.index + 1;
      setReplay(index < layout.boxes.length ? { index, paused: false } : null);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [replay, layout.boxes.length]);

  useLayoutEffect(() => {
    const el = container.current!;
    const observer = new ResizeObserver(entries => {
      const measured: Record<string, number> = {};
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        if (!target.offsetHeight) continue;
        if (target === el) {
          const width = el.clientWidth, height = el.clientHeight;
          const prev = measuredViewRef.current;
          measuredViewRef.current = { width, height };
          if (prev && (Math.abs(prev.width - width) >= 16 || Math.abs(prev.height - height) >= 16)) {
            setManual(null);
          }
          setView(old => old.width === width && old.height === height ? old : { width, height });
        } else measured[target.dataset.nodeId!] = target.offsetHeight;
      }
      setHeights(old => Object.keys(measured).some(k => old[k] !== measured[k]) ? { ...old, ...measured } : old);
    });
    observer.observe(el);
    if (!multi) el.querySelectorAll('[data-node-id]').forEach(node => observer.observe(node));
    return () => observer.disconnect();
  }, [ids, multi]);

  useLayoutEffect(() => {
    const el = container.current;
    const workspace = el?.closest('.spatial-workspace');
    if (!el || !workspace) return;
    const observedPanels = new Set<HTMLElement>();
    const panelResizeObserver = new ResizeObserver(() => syncOcclusion());

    const syncOcclusion = () => {
      const elRect = el.getBoundingClientRect();
      let next = 0;
      const activePanels = new Set<HTMLElement>();
      if (elRect.width > 0 && elRect.height > 0) {
        workspace.querySelectorAll<HTMLElement>('.studio-panel-frame[data-floating]:not([data-closing])').forEach((panel) => {
          activePanels.add(panel);
          const r = panel.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return;
          if (r.bottom <= elRect.top || r.top >= elRect.bottom) return;
          const overlap = Math.max(0, elRect.right - r.left);
          if (overlap > next && overlap < elRect.width - 200) next = overlap;
        });
      }
      for (const panel of observedPanels) {
        if (!activePanels.has(panel)) {
          panelResizeObserver.unobserve(panel);
          observedPanels.delete(panel);
        }
      }
      for (const panel of activePanels) {
        if (!observedPanels.has(panel)) {
          panelResizeObserver.observe(panel);
          observedPanels.add(panel);
        }
      }
      const rounded = Math.round(next);
      if (rounded !== occlusionRef.current) {
        occlusionRef.current = rounded;
        setRightOcclusion(rounded);
        setManual(null);
      }
    };

    syncOcclusion();
    panelResizeObserver.observe(el);
    const outlet = workspace.querySelector('.studio-panel-outlet') || workspace;
    const mutationObserver = new MutationObserver(() => syncOcclusion());
    mutationObserver.observe(outlet, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-floating', 'data-closing', 'style'],
    });
    window.addEventListener('resize', syncOcclusion);
    return () => {
      mutationObserver.disconnect();
      panelResizeObserver.disconnect();
      window.removeEventListener('resize', syncOcclusion);
    };
  }, []);

  useEffect(() => {
    const el = container.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) {
        // Walk up scrollable ancestors so vertical/horizontal scroll
        // inside a card never gets stolen by canvas zoom.
        let node = e.target as Element | null;
        while (node && node !== el) {
          if (node.matches('[data-scroll]')) {
            const canY = Math.abs(e.deltaY) >= Math.abs(e.deltaX) && node.scrollHeight > node.clientHeight + 1;
            const canX = Math.abs(e.deltaX) > 0 && node.scrollWidth > node.clientWidth + 1;
            if (canY || canX) return;
          }
          node = node.parentElement;
        }
      }
      e.preventDefault();
      setInteracting(true);
      if (wheelIdleTimer.current) window.clearTimeout(wheelIdleTimer.current);
      wheelIdleTimer.current = window.setTimeout(() => setInteracting(false), 180);
      const rect = el.getBoundingClientRect();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      setManual(prev => scaleAt(prev ?? current.current, Math.exp(-delta * (e.ctrlKey ? .01 : .002)),
        e.clientX - rect.left, e.clientY - rect.top));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', wheel);
      if (wheelIdleTimer.current) window.clearTimeout(wheelIdleTimer.current);
    };
  }, []);
  const zoom = (factor: number) => setManual(scaleAt(camera, factor, effectiveView.width / 2, effectiveView.height / 2));
  const fit = () => { setPinned(''); setOverview(true); setManual(null); };
  const formatLayout = () => {
    const el = container.current;
    if (el && !multi) {
      const measured: Record<string, number> = {};
      el.querySelectorAll<HTMLElement>('[data-node-id]').forEach(node => {
        if (node.offsetHeight && node.dataset.nodeId) measured[node.dataset.nodeId] = node.offsetHeight;
      });
      if (Object.keys(measured).length) setHeights(measured);
    }
    fit();
  };
  const playLabel = !replay ? '重播图解' : replay.paused ? '继续图解' : '暂停图解';
  return <section className="board-graph" data-turns={multi} data-direction={layout.horizontal ? 'horizontal' : 'vertical'} data-live={Boolean(live)} aria-label={label}>
    <header className="board-toolbar" style={rightOcclusion ? { right: rightOcclusion + 16 } : undefined}>
      <div className="board-nav"><strong><Workflow />{label}</strong>{navigation}</div>
      <div className="board-controls" role="toolbar" aria-label="画板控制">
        {turns?.controls && (
          <>
            <div className="board-toolbar-group">
              {turns.controls}
            </div>
            <span className="board-toolbar-sep" aria-hidden="true" />
          </>
        )}
        <div className="board-toolbar-group">
          <Select value={direction} label="画板布局" onChange={value => { setDirection(value as Direction); fit(); }}
            options={[{ value: 'auto', label: '自动' }, { value: 'horizontal', label: '横向' }, { value: 'vertical', label: '纵向' }]} />
          <button type="button" aria-label="整理排版并适应画布" title="一键整理排版并适应画布 (0)" onClick={formatLayout}><LayoutGrid /></button>
          {turns && <button type="button" aria-label="定位当前轮" title="定位并居中当前轮" onClick={() => {
            focus(turns.current);
            turns.onSelect(turns.current);
          }}><LocateFixed /></button>}
        </div>
        <span className="board-toolbar-sep" aria-hidden="true" />
        <div className="board-toolbar-group board-zoom-group" role="group" aria-label="缩放画板">
          <button type="button" className="board-zoom-step" aria-label="缩小画板" title="缩小 (-)" onClick={() => zoom(.8)}><Minus /></button>
          <button type="button" className="board-scale" title="点击恢复 100%" onClick={() => zoom(1 / camera.scale)}>{Math.round(camera.scale * 100)}%</button>
          <button type="button" className="board-zoom-step" aria-label="放大画板" title="放大 (+)" onClick={() => zoom(1.25)}><Plus /></button>
        </div>
        <span className="board-toolbar-sep" aria-hidden="true" />
        <div className="board-toolbar-group">
          <button type="button" aria-label={playLabel} title={playLabel} disabled={!layout.boxes.length}
            onClick={() => {
              if (!replay && multi) fit();
              setReplay(replay ? { ...replay, paused: !replay.paused } : { index: 0, paused: false });
            }}>{!replay ? <RotateCcw /> : replay.paused ? <Play /> : <Pause />}</button>
          {replay && <button type="button" aria-label="结束播放" title="结束播放" onClick={() => setReplay(null)}><Square /></button>}
        </div>
      </div>
    </header>
    <div ref={container} className="board-viewport" tabIndex={0} aria-label="拖动画布平移，滚轮缩放，按 0 居中"
      style={{ backgroundPosition: camera.x + 'px ' + camera.y + 'px', backgroundSize: (Math.max(12, Math.round(20 * camera.scale)) + 'px ').repeat(2) }}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return;
        const pan: Record<string, number[]> = { ArrowLeft: [60, 0], ArrowUp: [0, 60], ArrowRight: [-60, 0], ArrowDown: [0, -60] };
        if (e.key === '0') fit();
        else if (e.key === '+' || e.key === '=') zoom(1.25);
        else if (e.key === '-') zoom(.8);
        else if (pan[e.key]) setManual({ ...camera, x: camera.x + pan[e.key][0], y: camera.y + pan[e.key][1] });
        else return;
        e.preventDefault();
      }}
      onPointerDown={e => {
        // Portal clicks bubble through React's tree. Capturing one here would
        // steal the click from e.g. the image preview's remove button.
        const target = e.target as Element;
        if (!e.currentTarget.contains(target) || ![0, 1].includes(e.button) || !e.isPrimary) return;
        const thumbnail = target.closest('.turn-content');
        const scrollEl = target.closest('[data-scroll]');
        if (e.button === 0 && (target.closest('button,input,a,textarea,summary,select,label,[role="slider"],[role="tab"],[role="button"]') ||
            (scrollEl && !scrollEl.classList.contains('turn-content-scroll')) ||
            (target.closest('[data-node-id]') && !thumbnail))) return;
        if (!thumbnail) {
          if (turns?.onClearSelection) turns.onClearSelection();
          else turns?.onClearElement?.();
          const active = document.activeElement;
          if (active instanceof HTMLElement && active !== e.currentTarget && e.currentTarget.contains(active)) active.blur();
        }
        drag.current = { id: e.pointerId, x: e.clientX - camera.x, y: e.clientY - camera.y, startX: e.clientX, startY: e.clientY };
        // Keep clicks and double-clicks on the original graphic until a real drag starts.
        if (!thumbnail || e.button === 1) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        const start = drag.current;
        if (start?.id !== e.pointerId || !e.buttons) return;
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
          if (Math.hypot(e.clientX - start.startX, e.clientY - start.startY) < 5) return;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        setInteracting(true);
        setManual({ scale: camera.scale, x: e.clientX - start.x, y: e.clientY - start.y });
      }}
      onPointerUp={() => { drag.current = null; setInteracting(false); }}
      onPointerCancel={() => { drag.current = null; setInteracting(false); }}
      onLostPointerCapture={e => {
        if (e.target === e.currentTarget) { drag.current = null; setInteracting(false); }
      }}
      onDoubleClick={e => {
        const target = e.target as Element;
        if (!e.currentTarget.contains(target) || target.closest('button,input,textarea,a,[data-scene-element]')) return;
        const id = target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId;
        if (!id) fit();
        else if (multi) focus(id);
      }}>
      <div className="board-world" data-interacting={interacting ? 'true' : undefined} style={{ transform: 'translate(' + (camera.x - 24 * camera.scale) + 'px,' +
          (camera.y - 24 * camera.scale) + 'px) scale(' + camera.scale + ')' }}>
        <svg className="board-edges" aria-hidden="true" width={layout.width + 48} height={layout.height + 48}>
          <defs>
            <marker id={`${marker}-active`} className="board-edge-marker" data-active="true" viewBox="0 0 10 10" refX="4" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0.8 1.6L7.6 5L0.8 8.4L2.6 5Z" fill="currentColor" />
            </marker>
            <marker id={`${marker}-idle`} className="board-edge-marker" data-active="false" viewBox="0 0 10 10" refX="4" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0.8 1.6L7.6 5L0.8 8.4L2.6 5Z" fill="currentColor" />
            </marker>
          </defs>
          <g transform="translate(24,24)">{layout.boxes.map(box => {
            if (!box.parents.length || (visible && !visible.has(box.id))) return null;
            return <g key={box.id}>{box.parents.map(parentId => {
              const parent = byId.get(parentId);
              if (!parent || (visible && !visible.has(parentId))) return null;
              const active = turns?.includedIds
                ? turns.includedIds.has(parentId) && turns.includedIds.has(box.id)
                : activePath.has(box.id);
              return <path key={parentId} className={turns ? 'turn-link' : 'board-edge'} data-active={active}
                d={turnEdge(parent, box, layout.horizontal)} stroke="currentColor" strokeWidth={turns ? 1.75 : 1.5}
                strokeLinecap="round" fill="none" markerEnd={`url(#${marker}-${active ? 'active' : 'idle'})`} />;
            })}</g>;
          })}</g>
        </svg>
        {layout.boxes.map((box, i) => {
          const item = nodes.get(box.id)!;
          const hidden = !!visible && !visible.has(box.id);
          const position = { width: box.width, left: box.x + 24, top: box.y + 24 };
          if (turns) return <article key={box.id} className="board-node turn-card" data-node-id={box.id}
            data-kind="turn" data-current={box.id === turns.current} data-selected={box.id === turns.selected}
            data-in-context={turns.includedIds ? String(turns.includedIds.has(box.id)) : undefined}
            aria-label={item.title} hidden={hidden}
            onClick={e => {
              if ((e.target as Element).closest('button,input,textarea,a,[data-scene-element]')) return;
              if ((e.metaKey || e.ctrlKey) && turns.onToggleContext) {
                e.preventDefault();
                turns.onToggleContext(box.id);
                return;
              }
              turns.onSelect(box.id);
            }}
            style={{ ...position, height: box.height }}>
            {item.body}
          </article>;
          return <div key={box.id} className="board-node" data-node-id={box.id} data-kind={item.kind}
            data-current={i === replay?.index} aria-hidden={hidden}
            style={{ ...position, opacity: hidden ? 0 : 1, visibility: hidden ? 'hidden' : 'visible' }}>
            <SketchBox variant={item.variant} seed={23 + i}>{item.body}</SketchBox>
          </div>;
        })}
      </div>
    </div>
  </section>;
}
