import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpToLine, GripHorizontal, Hand, Minus, MousePointer2, Plus, Quote, Scan } from 'lucide-react';
import type { BoardCanvasScene, BoardCardActionEvent, BoardCardState, BoardHtmlCard, BoardWidget } from './board-v2';
import { sceneCanvas } from './board-canvas-layout';
import { BoardCanvasV2 } from './BoardCanvasV2';
import { BoardHtmlCardFrame, type BoardCardViewportKey, type BoardCardViewportWheel } from './BoardHtmlCardFrame';
import { BoardWidgetFrame } from './BoardWidgetFrame';

type Camera = { x: number; y: number; scale: number };

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const WIDGET_WORLD_WIDTH = 920;
const WIDGET_GRIP_HEIGHT = 28;
const WIDGET_CARD_PAD = 24;

function zoomAround(camera: Camera, ratio: number, cx: number, cy: number, minimum: number): Camera {
  const scale = Math.min(MAX_ZOOM, Math.max(minimum, camera.scale * ratio));
  return {
    scale,
    x: cx - ((cx - camera.x) * scale) / camera.scale,
    y: cy - ((cy - camera.y) * scale) / camera.scale,
  };
}

export function BoardDiagramViewport({
  scene,
  widget,
  htmlCard,
  cardState,
  fallback,
  images,
  selectedId,
  live = false,
  replayKey = 0,
  onSelect,
  onCardAction,
  onQuoteElement,
}: {
  scene?: BoardCanvasScene;
  widget?: BoardWidget;
  htmlCard?: BoardHtmlCard;
  cardState?: BoardCardState;
  fallback?: BoardCanvasScene;
  images: Record<string, string>;
  selectedId?: string;
  live?: boolean;
  replayKey?: number;
  onSelect: (id: string, label: string) => void;
  onCardAction?: (event: BoardCardActionEvent) => void;
  onQuoteElement?: (id: string, label: string) => void;
}) {
  // A reopened viewport starts with a static diagram, even after an earlier replay.
  const initialReplay = useRef(replayKey);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [widgetHeight, setWidgetHeight] = useState(560);
  const [toolMode, setToolMode] = useState<'select' | 'pan'>('select');
  const [spacePanning, setSpacePanning] = useState(false);
  const hasFrameContent = Boolean(widget || htmlCard);
  const panModeActive = hasFrameContent && (toolMode === 'pan' || spacePanning);

  const world = useMemo(() => {
    if (hasFrameContent) {
      return {
        x: 0,
        y: 0,
        w: WIDGET_WORLD_WIDTH + WIDGET_CARD_PAD * 2,
        h: widgetHeight + WIDGET_GRIP_HEIGHT + WIDGET_CARD_PAD * 2,
      };
    }
    if (!scene) return { x: 0, y: 0, w: 960, h: 540 };
    const base = sceneCanvas(scene);
    // Reserve caption space inside the logical world for illustration scenes so captions never clip.
    if (scene.imageSlot) {
      return { ...base, h: base.h + 36 };
    }
    return base;
  }, [hasFrameContent, widgetHeight, scene?.canvasSize?.[0], scene?.canvasSize?.[1], Boolean(scene?.imageSlot)]);

  const [size, setSize] = useState({ width: 1080, height: 640 });
  // Revisions remount the viewport. Growing the current drawing must not
  // reset a reader's manual pan or zoom with each incoming element.
  const [manual, setManual] = useState<Camera | null>(null);
  const [interacting, setInteracting] = useState(false);
  const [elementMenu, setElementMenu] = useState<{ x: number; y: number; id: string; label: string } | null>(null);
  const wheelTimerRef = useRef<number>();
  const dragRef = useRef<{
    id: number;
    startX: number;
    startY: number;
    camX: number;
    camY: number;
    moved: boolean;
  } | null>(null);

  const computeFit = useCallback(
    (vw = size.width, vh = size.height): Camera => {
      // Center when possible, keeping the bottom edge above the zoom controls.
      const availW = Math.max(120, vw - 48);
      const bottom = 56;
      const availH = Math.max(120, vh - bottom - 16);
      const maxInitialScale = hasFrameContent ? 1 : 1.4;
      const scale = Math.min(maxInitialScale, availW / world.w, availH / world.h);
      const freeH = vh - world.h * scale;
      return {
        scale,
        x: (vw - world.w * scale) / 2,
        y: Math.min(freeH / 2, freeH - bottom),
      };
    },
    [size.width, size.height, world.w, world.h, hasFrameContent],
  );

  const fit = computeFit();
  const minimum = Math.min(MIN_ZOOM, fit.scale);
  // Always open centered and fitted to the window; tall diagrams still offer
  // an explicit "从顶部阅读" action to jump to 1:1 reading scale at the top.
  const [readingTop, setReadingTop] = useState(false);
  const readingScale = Math.max(.82, Math.min(1, (size.width - 120) / world.w));
  const tallContent = !live && fit.scale < .82 && readingScale > fit.scale
    && (hasFrameContent || Boolean(scene?.elements.some(el => el.kind === 'box')));
  const camera = manual ?? (readingTop && tallContent
    ? { scale: readingScale, x: Math.max(12, (size.width - world.w * readingScale) / 2), y: 16 }
    : fit);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const sync = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        setSize(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Allow holding Space to pan, or pressing H / V to toggle Hand vs Select mode.
  useEffect(() => {
    if (!hasFrameContent) return;
    const isEditable = (target: EventTarget | null) => (
      target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || (target instanceof HTMLElement && target.isContentEditable)
    );
    const down = (e: KeyboardEvent) => {
      if (isEditable(e.target)) return;
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        setSpacePanning(true);
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'h' || e.key === 'H') setToolMode('pan');
        else if (e.key === 'v' || e.key === 'V') setToolMode('select');
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePanning(false);
    };
    const blur = () => setSpacePanning(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [hasFrameContent]);

  const handleFrameKey = useCallback((event: BoardCardViewportKey) => {
    if (event.code === 'Space') {
      setSpacePanning(event.down);
    } else if (event.down && event.code === 'h') {
      setToolMode('pan');
    } else if (event.down && event.code === 'v') {
      setToolMode('select');
    }
  }, []);

  const applyWheelGesture = useCallback((gesture: BoardCardViewportWheel) => {
    const el = viewportRef.current;
    if (!el) return;
    setElementMenu(null);
    setInteracting(true);
    if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
    wheelTimerRef.current = window.setTimeout(() => setInteracting(false), 160);
    const unit = gesture.deltaMode === 1 ? 16 : 1;
    const dx = gesture.deltaX * unit;
    const dy = gesture.deltaY * unit;
    const isZoom = hasFrameContent ? (panModeActive || gesture.ctrlKey || gesture.metaKey) : true;
    if (isZoom) {
      const rect = el.getBoundingClientRect();
      const factor = Math.exp(-dy * (gesture.ctrlKey || gesture.metaKey ? 0.01 : 0.0022));
      setManual(prev => zoomAround(prev ?? cameraRef.current, factor, gesture.clientX - rect.left, gesture.clientY - rect.top, minimum));
    } else {
      setManual(prev => {
        const base = prev ?? cameraRef.current;
        return { scale: base.scale, x: base.x - dx, y: base.y - dy };
      });
    }
  }, [hasFrameContent, panModeActive, minimum]);

  // Cursor-anchored wheel / trackpad pan & zoom.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      applyWheelGesture({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
    };
  }, [applyWheelGesture]);

  useEffect(() => {
    if (!elementMenu) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.board-diagram-element-menu')) return;
      setElementMenu(null);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [elementMenu]);

  const zoomCenter = (ratio: number) => {
    setManual(zoomAround(cameraRef.current, ratio, size.width / 2, size.height / 2, minimum));
  };

  const resetFit = () => { setManual(null); setReadingTop(false); };

  const resetNative = () => {
    const scale = 1;
    setManual({
      scale,
      x: (size.width - world.w * scale) / 2,
      y: Math.max(16, (size.height - world.h * scale) / 2),
    });
  };

  const dotStep = Math.max(12, Math.round(22 * camera.scale));

  return (
    <div
      ref={viewportRef}
      className="board-diagram-viewport"
      data-kind={htmlCard ? 'html' : widget ? 'widget' : scene?.imageSlot ? 'image' : 'sketch'}
      data-tool-mode={hasFrameContent ? (panModeActive ? 'pan' : 'select') : undefined}
      data-space-pan={spacePanning ? 'true' : undefined}
      tabIndex={0}
      aria-label="无限画布：拖动平移，滚轮缩放，按 0 居中，按 1 原始比例"
      style={{
        backgroundPosition: `${camera.x}px ${camera.y}px`,
        backgroundSize: `${dotStep}px ${dotStep}px`,
      }}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return;
        const pan: Record<string, [number, number]> = {
          ArrowLeft: [72, 0],
          ArrowUp: [0, 72],
          ArrowRight: [-72, 0],
          ArrowDown: [0, -72],
        };
        if (e.key === '0') resetFit();
        else if (e.key === '1') resetNative();
        else if (e.key === '+' || e.key === '=') zoomCenter(1.25);
        else if (e.key === '-') zoomCenter(0.8);
        else if (pan[e.key]) {
          const [dx, dy] = pan[e.key];
          setManual({ ...cameraRef.current, x: cameraRef.current.x + dx, y: cameraRef.current.y + dy });
        } else return;
        e.preventDefault();
      }}
      onPointerDown={e => {
        if (!e.isPrimary || ![0, 1].includes(e.button)) return;
        if ((e.target as Element).closest('.board-diagram-hud, .board-diagram-element-menu')) return;
        setElementMenu(null);
        dragRef.current = {
          id: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          camX: cameraRef.current.x,
          camY: cameraRef.current.y,
          moved: false,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        const drag = dragRef.current;
        if (!drag || drag.id !== e.pointerId) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) >= 4) {
          drag.moved = true;
          setInteracting(true);
        }
        if (drag.moved) {
          setManual({
            scale: cameraRef.current.scale,
            x: drag.camX + dx,
            y: drag.camY + dy,
          });
        }
      }}
      onPointerUp={e => {
        const drag = dragRef.current;
        if (!drag || drag.id !== e.pointerId) return;
        const wasMoved = drag.moved;
        dragRef.current = null;
        setInteracting(false);
        if (!wasMoved && !(e.target as Element).closest('[data-scene-element]')) {
          onSelect('', '');
        }
      }}
      onLostPointerCapture={() => {
        dragRef.current = null;
        setInteracting(false);
      }}
      onDoubleClick={e => {
        if ((e.target as Element).closest('.board-diagram-hud, .board-diagram-element-menu')) return;
        resetFit();
      }}
      onContextMenu={e => {
        if (!onQuoteElement || hasFrameContent) return;
        const hit = (e.target as Element).closest<HTMLElement>('[data-scene-element]');
        const id = hit?.dataset.sceneElement;
        const label = hit?.dataset.sceneLabel || hit?.getAttribute('aria-label');
        if (!id || !label) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = viewportRef.current?.getBoundingClientRect();
        if (!rect) return;
        onSelect(id, label);
        setElementMenu({
          x: Math.min(e.clientX - rect.left, Math.max(12, rect.width - 230)),
          y: Math.min(e.clientY - rect.top, Math.max(12, rect.height - 54)),
          id,
          label,
        });
      }}
    >
      <div
        className="board-diagram-world"
        data-interacting={interacting ? 'true' : undefined}
        style={{
          width: world.w,
          height: world.h,
          transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`,
        }}
      >
        {htmlCard ? (
          <div className="board-diagram-widget-card">
            <div className="board-diagram-widget-grip" title="按住此处、空白画布，或按住空格 / 切换抓手 (H) 拖动平移">
              <GripHorizontal size={14} aria-hidden="true" />
              <span>{panModeActive ? '抓手模式 · 任意拖动平移 · 滚轮直接缩放 · 按 V 或松开空格返回选字' : '选择模式 · 滚轮平滑滚动 · ⌘/双指缩放 · 按 H 或按住空格切抓手'}</span>
            </div>
            <div className="board-diagram-widget-body">
              <BoardHtmlCardFrame
                card={htmlCard}
                cardState={cardState}
                live={live}
                onSelect={onSelect}
                onAction={onCardAction}
                onMeasureHeight={setWidgetHeight}
                onViewportWheel={applyWheelGesture}
                onViewportKey={handleFrameKey}
                panning={interacting || panModeActive}
                fallback={fallback ? <BoardCanvasV2 scene={fallback} images={images} explicitSize /> : null}
              />
            </div>
          </div>
        ) : widget ? (
          <div className="board-diagram-widget-card">
            <div className="board-diagram-widget-grip" title="按住此处、空白画布，或按住空格 / 切换抓手 (H) 拖动平移">
              <GripHorizontal size={14} aria-hidden="true" />
              <span>{panModeActive ? '抓手模式 · 任意拖动平移 · 滚轮直接缩放 · 按 V 或松开空格返回交互' : '选择模式 · 滚轮平滑滚动 · ⌘/双指缩放 · 按 H 或按住空格切抓手'}</span>
            </div>
            <div className="board-diagram-widget-body">
              <BoardWidgetFrame
                widget={widget}
                onSelect={onSelect}
                onMeasureHeight={setWidgetHeight}
                panning={interacting || panModeActive}
                fallback={fallback ? <BoardCanvasV2 scene={fallback} images={images} explicitSize /> : null}
              />
            </div>
          </div>
        ) : scene ? (
          <BoardCanvasV2
            scene={scene}
            images={images}
            selectedId={selectedId}
            onSelect={onSelect}
            animate={replayKey !== initialReplay.current}
            live={live}
            replayKey={replayKey}
            explicitSize
          />
        ) : null}
      </div>

      {elementMenu && onQuoteElement && (
        <div
          className="board-diagram-element-menu"
          role="menu"
          style={{ left: elementMenu.x, top: elementMenu.y }}
          onPointerDown={e => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="board-card-menu-item is-accent"
            onClick={() => {
              const { id, label } = elementMenu;
              setElementMenu(null);
              onQuoteElement(id, label);
            }}
          >
            <Quote size={14} />
            <span>引用「{elementMenu.label.length > 20 ? `${elementMenu.label.slice(0, 20)}…` : elementMenu.label}」提问</span>
          </button>
        </div>
      )}

      <div className="board-diagram-hud" role="toolbar" aria-label="无限画布缩放与模式控制">
        {hasFrameContent && (
          <>
            <div className="board-diagram-hud-group" role="group" aria-label="画布交互模式">
              <button
                type="button"
                aria-label="选择模式"
                aria-pressed={!panModeActive}
                title="选择模式：选字交互，滚轮平滑滚动 (V)"
                onClick={() => setToolMode('select')}
              >
                <MousePointer2 size={14} />
              </button>
              <button
                type="button"
                aria-label="抓手模式"
                aria-pressed={panModeActive}
                title="抓手模式：任意拖动平移，滚轮直接缩放 (H，或按住空格)"
                onClick={() => setToolMode('pan')}
              >
                <Hand size={14} />
              </button>
            </div>
            <span className="board-toolbar-sep" aria-hidden="true" />
          </>
        )}
        <div className="board-diagram-hud-group">
          <button type="button" aria-label="缩小画布" title="缩小 (-)" onClick={() => zoomCenter(0.8)}>
            <Minus size={14} />
          </button>
          <button type="button" className="board-diagram-hud-scale" title="原始 1:1 尺寸居中 (1)" onClick={resetNative}>
            {Math.round(camera.scale * 100)}%
          </button>
          <button type="button" aria-label="放大画布" title="放大 (+)" onClick={() => zoomCenter(1.25)}>
            <Plus size={14} />
          </button>
        </div>
        <span className="board-toolbar-sep" aria-hidden="true" />
        {tallContent && <button type="button" aria-label="从顶部阅读" title="切换至阅读比例从顶部浏览" onClick={() => {
          setManual(null);
          setReadingTop(true);
        }}><ArrowUpToLine size={14} /></button>}
        <button type="button" aria-label="居中适应窗口" title="居中适应窗口 (0)" onClick={resetFit}>
          <Scan size={14} />
        </button>
      </div>
    </div>
  );
}
