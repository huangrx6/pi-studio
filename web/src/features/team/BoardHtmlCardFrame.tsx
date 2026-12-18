import { LoadingState } from '../../shared/ui/LoadingState';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { BoardCardActionEvent, BoardCardState, BoardHtmlCard } from './board-v2';
import './styles/board-widget.css';

const PREVIEW = 'pi-ext://sandbox/preview.html';
const TOKENS = [
  '--accent', '--accent-soft', '--accent-tint', '--accent-soft-border',
  '--text', '--muted', '--border', '--divider', '--success', '--warning', '--error',
  '--surface', '--surface-canvas', '--surface-subtle', '--surface-raised', '--surface-hover',
  '--cat-1', '--cat-1-soft', '--cat-1-border',
  '--cat-2', '--cat-2-soft', '--cat-2-border',
  '--cat-3', '--cat-3-soft', '--cat-3-border',
  '--cat-4', '--cat-4-soft', '--cat-4-border',
  '--cat-5', '--cat-5-soft', '--cat-5-border',
  '--cat-6', '--cat-6-soft', '--cat-6-border',
  '--sketch-card-bg', '--sketch-ink', '--sketch-ink-muted', '--sketch-dot-color',
  '--sketch-sticky-bg', '--sketch-sticky-text', '--sketch-sticky-border',
];

function cardThemeMessage() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const vars: Record<string, string> = {};
  for (const name of TOKENS) {
    const color = style.getPropertyValue(name).trim();
    if (color && color.length <= 256 && CSS.supports('color', color)) vars[name] = color;
  }
  return { type: 'pi-widget:theme', theme: root.dataset.theme === 'dark' ? 'dark' : 'light', vars };
}

export type BoardCardViewportWheel = {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  clientX: number;
  clientY: number;
};

export type BoardCardViewportKey = {
  code: string;
  down: boolean;
};

type Props = {
  card: BoardHtmlCard;
  cardState?: BoardCardState;
  live?: boolean;
  selectedLabel?: string;
  fallback: ReactNode;
  /** Fit a reading fragment to its natural height and keep its source visible until measured. */
  inlineReading?: boolean;
  onSelect?: (id: string, label: string) => void;
  onAction?: (event: BoardCardActionEvent) => void;
  /** Thumbnail authoring width. Detail infinite-canvas uses natural width. */
  fitWidth?: number;
  /** Reports measured natural height so infinite-canvas hosts fit cleanly. */
  onMeasureHeight?: (height: number) => void;
  /** Forwards wheel/trackpad gestures from inside the iframe to an enclosing infinite canvas. */
  onViewportWheel?: (event: BoardCardViewportWheel) => void;
  /** Forwards Space/H/V canvas tool shortcuts while focus is inside the iframe. */
  onViewportKey?: (event: BoardCardViewportKey) => void;
  /** Temporarily disables iframe pointer capture while the surrounding infinite canvas is panning. */
  panning?: boolean;
};

function PersistentHtmlCard({
  card,
  cardState,
  live = false,
  selectedLabel = '',
  fallback,
  inlineReading = false,
  onSelect,
  onAction,
  fitWidth,
  onMeasureHeight,
  onViewportWheel,
  onViewportKey,
  panning = false,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const readyRef = useRef(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const onMeasureHeightRef = useRef(onMeasureHeight);
  onMeasureHeightRef.current = onMeasureHeight;
  const onViewportWheelRef = useRef(onViewportWheel);
  onViewportWheelRef.current = onViewportWheel;
  const onViewportKeyRef = useRef(onViewportKey);
  onViewportKeyRef.current = onViewportKey;

  const latestPatchRef = useRef({
    html: card.html,
    state: cardState || {},
    streaming: live,
    selectedLabel,
    captureWheel: Boolean(onViewportWheel),
  });
  latestPatchRef.current = {
    html: card.html,
    state: cardState || {},
    streaming: live,
    selectedLabel,
    captureWheel: Boolean(onViewportWheel),
  };

  const [visible, setVisible] = useState(false);
  const [height, setHeight] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);

  const shellHtml = card.shellHtml || '';

  useLayoutEffect(() => {
    const el = container.current;
    if (!el || !fitWidth) return;
    const sync = () => {
      const width = el.clientWidth;
      const h = el.clientHeight;
      if (width && h) setSize(prev => (prev.width === width && prev.height === h ? prev : { width, height: h }));
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitWidth]);

  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setVisible(true);
    }, { rootMargin: '260px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Boot the persistent sandbox shell ONCE per shellHtml; never reload on html patches.
  useLayoutEffect(() => {
    if (!visible || failed || !frame.current || !shellHtml) return;
    const iframe = frame.current;
    readyRef.current = false;
    let initSent = false;
    let raf = 0;
    const timeout = window.setTimeout(() => {
      if (!readyRef.current) setFailed(true);
    }, 5000);

    const postTheme = () => {
      if (readyRef.current) iframe.contentWindow?.postMessage(cardThemeMessage(), '*');
    };
    const postPatch = () => {
      if (!readyRef.current) return;
      const current = latestPatchRef.current;
      iframe.contentWindow?.postMessage({
        type: 'pi-card:patch',
        html: current.html,
        state: current.state,
        streaming: current.streaming,
        selectedLabel: current.selectedLabel,
        captureWheel: current.captureWheel,
      }, '*');
    };

    const receive = (event: MessageEvent) => {
      if (!event.source || event.source !== iframe.contentWindow || event.origin !== 'null' || event.ports.length) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;

      if (!initSent && data.type === 'pi-sandbox:ready' && Object.keys(data).length === 1) {
        initSent = true;
        iframe.contentWindow?.postMessage({ type: 'pi-sandbox:init', html: shellHtml }, '*');
        return;
      }

      if (initSent && data.type === 'pi-card:ready') {
        readyRef.current = true;
        clearTimeout(timeout);
        postTheme();
        postPatch();
        return;
      }

      if (readyRef.current && data.type === 'pi-widget:select' &&
          typeof data.id === 'string' && typeof data.label === 'string' && data.label.trim()) {
        onSelectRef.current?.('card:' + data.id.slice(0, 48), data.label.trim().slice(0, 120));
        return;
      }

      if (readyRef.current && data.type === 'pi-card:action' && typeof data.action === 'string') {
        if (data.action === 'check' && typeof data.checkId === 'string' && typeof data.checked === 'boolean') {
          onActionRef.current?.({ action: 'check', checkId: data.checkId.slice(0, 80), checked: data.checked });
        } else if (data.action === 'choose' && typeof data.value === 'string' && data.value.trim()) {
          onActionRef.current?.({
            action: 'choose',
            actionId: typeof data.actionId === 'string' ? data.actionId.slice(0, 80) : undefined,
            value: data.value.trim().slice(0, 240),
            label: typeof data.label === 'string' && data.label.trim() ? data.label.trim().slice(0, 140) : data.value.trim().slice(0, 140),
          });
        } else if (data.action === 'approve' || data.action === 'reject') {
          onActionRef.current?.({
            action: data.action,
            actionId: typeof data.actionId === 'string' ? data.actionId.slice(0, 80) : undefined,
            value: typeof data.value === 'string' ? data.value.trim().slice(0, 240) : undefined,
            label: typeof data.label === 'string' ? data.label.trim().slice(0, 140) : undefined,
          });
        } else if (data.action === 'branch' || data.action === 'quote') {
          const label = typeof data.label === 'string' && data.label.trim() ? data.label.trim().slice(0, 140) : '';
          if (label) {
            onActionRef.current?.({
              action: data.action,
              actionId: typeof data.actionId === 'string' ? data.actionId.slice(0, 80) : undefined,
              value: typeof data.value === 'string' ? data.value.trim().slice(0, 240) : label,
              label,
              ...(data.action === 'branch' && typeof data.prompt === 'string' && data.prompt.trim()
                ? { prompt: data.prompt.trim().slice(0, 400) }
                : {}),
            });
          }
        }
        return;
      }

      if (readyRef.current && data.type === 'pi-card:wheel') {
        const rect = iframe.getBoundingClientRect();
        const scaleX = iframe.offsetWidth > 0 ? rect.width / iframe.offsetWidth : 1;
        const scaleY = iframe.offsetHeight > 0 ? rect.height / iframe.offsetHeight : 1;
        onViewportWheelRef.current?.({
          deltaX: Number(data.deltaX) || 0,
          deltaY: Number(data.deltaY) || 0,
          deltaMode: Number(data.deltaMode) || 0,
          ctrlKey: Boolean(data.ctrlKey),
          metaKey: Boolean(data.metaKey),
          clientX: rect.left + (Number(data.clientX) || 0) * scaleX,
          clientY: rect.top + (Number(data.clientY) || 0) * scaleY,
        });
        return;
      }

      if (readyRef.current && data.type === 'pi-card:key' && typeof data.code === 'string') {
        onViewportKeyRef.current?.({ code: data.code, down: Boolean(data.down) });
        return;
      }

      if (!readyRef.current || data.type !== 'pi-widget:height' || !Number.isFinite(data.height) || data.height < 0) return;
      if (!data.height) { setFailed(true); return; }
      // An inline paragraph can be a single line. Standalone cards retain their minimum height.
      const next = Math.max(inlineReading ? 1 : 80, Math.min(12000, Math.ceil(data.height)));
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        setHeight(next);
        onMeasureHeightRef.current?.(next);
      });
    };

    const observer = new MutationObserver(postTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette', 'style'] });
    window.addEventListener('message', receive);
    return () => {
      clearTimeout(timeout);
      cancelAnimationFrame(raf);
      readyRef.current = false;
      observer.disconnect();
      window.removeEventListener('message', receive);
    };
  }, [shellHtml, visible, failed, inlineReading]);

  // Incrementally morph new HTML / state / streaming flags into the live sandbox with zero reload.
  const captureWheel = Boolean(onViewportWheel);
  useEffect(() => {
    if (!readyRef.current || !frame.current) return;
    frame.current.contentWindow?.postMessage({
      type: 'pi-card:patch',
      html: card.html,
      state: cardState || {},
      streaming: live,
      selectedLabel,
      captureWheel,
    }, '*');
  }, [card.html, cardState, live, selectedLabel, captureWheel]);

  if (!shellHtml || failed) {
    if (fitWidth || inlineReading) return <>{fallback}</>;
    return (
      <>
        <small className="board-widget-error" role="status">
          {fallback ? '智能卡片未能加载，已切回默认视图。' : '智能卡片未能加载。'}
        </small>
        {fallback}
      </>
    );
  }

  const rawHeight = height || 220;
  const widthScale = fitWidth && size.width > 0 ? Math.min(1, size.width / fitWidth) : 1;
  const tallPreview = Boolean(fitWidth && size.height > 0 && rawHeight * widthScale > size.height * 1.15);
  const scale = fitWidth
    ? (tallPreview ? widthScale : Math.min(widthScale, size.height > 0 ? size.height / rawHeight : 1))
    : 1;

  return (
    <div
      className="board-widget"
      ref={container}
      aria-busy={!height}
      data-panning={panning ? 'true' : undefined}
      data-tall-preview={tallPreview ? 'true' : undefined}
    >
      {visible && (
        <iframe
          tabIndex={fitWidth ? -1 : undefined}
          ref={frame}
          src={PREVIEW}
          title={card.alt}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          scrolling="no"
          onError={() => setFailed(true)}
          style={fitWidth ? (tallPreview ? {
            position: 'absolute',
            top: 0,
            left: '50%',
            width: fitWidth,
            height: rawHeight,
            transformOrigin: 'top center',
            transform: `translateX(-50%) scale(${scale})`,
          } : {
            position: 'absolute',
            top: '50%',
            left: '50%',
            width: fitWidth,
            height: rawHeight,
            transform: `translate(-50%, -50%) scale(${scale})`,
          }) : inlineReading && !height ? {
            position: 'absolute', inset: 0, visibility: 'hidden', height: rawHeight,
          } : { height: rawHeight }}
        />
      )}
      {!height && !fitWidth && (inlineReading
        ? <div>{fallback}</div> : <span><LoadingState>正在加载智能卡片…</LoadingState></span>)}
    </div>
  );
}

export function BoardHtmlCardFrame(props: Props) {
  // Key strictly by shellHtml so streaming HTML patches reuse the same iframe with zero flicker.
  return <PersistentHtmlCard key={props.card.shellHtml || 'empty'} {...props} />;
}
