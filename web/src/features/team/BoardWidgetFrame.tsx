import { LoadingState } from '../../shared/ui/LoadingState';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { BoardWidget } from './board-v2';
import './styles/board-widget.css';

// srcdoc and blob: inherit the host's script-src 'self'. This dedicated,
// navigation-locked protocol entry accepts one document from its parent.
const PREVIEW = 'pi-ext://sandbox/preview.html';
const TOKENS = [
  '--accent', '--accent-soft', '--accent-tint', '--accent-soft-border',
  '--text', '--muted', '--border', '--divider', '--success', '--warning', '--error',
  '--surface', '--surface-canvas', '--surface-subtle', '--surface-raised', '--surface-hover',
  '--sketch-card-bg', '--sketch-ink', '--sketch-ink-muted', '--sketch-dot-color',
  '--sketch-sticky-bg', '--sketch-sticky-text', '--sketch-sticky-border',
];

function widgetTheme() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const vars: Record<string, string> = {};
  for (const name of TOKENS) {
    const color = style.getPropertyValue(name).trim();
    if (color && color.length <= 256 && CSS.supports('color', color)) vars[name] = color;
  }
  return { type: 'pi-widget:theme', theme: root.dataset.theme === 'dark' ? 'dark' : 'light', vars };
}

type Props = {
  widget: BoardWidget;
  fallback: ReactNode;
  onSelect?: (id: string, label: string) => void;
  /** Thumbnail authoring width. The detail view uses the natural document size. */
  fitWidth?: number;
  /** Reports measured natural document height so infinite-canvas hosts can fit cleanly. */
  onMeasureHeight?: (height: number) => void;
  /** Temporarily disables iframe pointer capture while the surrounding infinite canvas is panning. */
  panning?: boolean;
};

function Preview({ widget, fallback, onSelect, fitWidth, onMeasureHeight, panning = false }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onMeasureHeightRef = useRef(onMeasureHeight);
  onMeasureHeightRef.current = onMeasureHeight;
  const [visible, setVisible] = useState(false);
  const [height, setHeight] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const el = container.current;
    if (!el || !fitWidth) return;
    const sync = () => {
      const width = el.clientWidth, height = el.clientHeight;
      if (width && height) setSize(prev => prev.width === width && prev.height === height ? prev : { width, height });
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitWidth]);

  // Opening a long thread or its chat transcript should not start a whole
  // history of scripts. Once mounted, preserve the learner's slider position.
  useLayoutEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setVisible(true);
    }, { rootMargin: '200px' });
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!visible || failed || !frame.current) return;
    const iframe = frame.current;
    const timeout = window.setTimeout(() => setFailed(true), 4000);
    let sent = false;
    let raf = 0;
    const update = () => {
      if (sent) iframe.contentWindow?.postMessage(widgetTheme(), '*');
    };
    // A fast remount can deliver the initial theme while document.open() is
    // replacing the bootstrap, or before the iframe has a layout box. The
    // theme handler is idempotent. Never retransmit the widget or rerun it.
    const retry = window.setInterval(update, 240);
    const receive = (event: MessageEvent) => {
      if (!event.source || event.source !== iframe.contentWindow || event.origin !== 'null' || event.ports.length) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      if (!sent && data.type === 'pi-sandbox:ready' && Object.keys(data).length === 1) {
        sent = true;
        iframe.contentWindow?.postMessage({ type: 'pi-sandbox:render', html: widget.html }, '*');
        update();
        return;
      }
      if (sent && data.type === 'pi-widget:select' && Object.keys(data).length === 3 &&
          typeof data.id === 'string' && typeof data.label === 'string' && data.label.trim()) {
        onSelectRef.current?.('widget:' + data.id.slice(0, 48), data.label.trim().slice(0, 120));
        return;
      }
      if (!sent || data.type !== 'pi-widget:height' || Object.keys(data).length !== 2 ||
          !Number.isFinite(data.height) || data.height < 0) return;
      if (!data.height) { setFailed(true); return; }
      clearTimeout(timeout);
      clearInterval(retry);
      const next = Math.max(60, Math.min(2400, Math.ceil(data.height)));
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        setHeight(next);
        onMeasureHeightRef.current?.(next);
      });
    };
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette', 'style'] });
    window.addEventListener('message', receive);
    return () => {
      clearTimeout(timeout);
      clearInterval(retry);
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('message', receive);
    };
  }, [widget.html, visible, failed]);

  if (failed && fitWidth) return <>{fallback}</>;
  if (failed) return <>
    <small className="board-widget-error" role="status">{fallback ? '交互演示暂时无法运行，已切回静态图解。' : '交互演示暂时无法运行。'}</small>
    {fallback}
  </>;
  const rawHeight = height || 160;
  const scale = fitWidth ? Math.min(1, size.width / fitWidth, size.height / rawHeight) : 1;
  return <div className="board-widget" ref={container} aria-busy={!height} data-panning={panning ? 'true' : undefined}>
    {visible && <iframe tabIndex={fitWidth ? -1 : undefined} ref={frame} src={PREVIEW} title={widget.alt}
      sandbox="allow-scripts" referrerPolicy="no-referrer" scrolling="no"
      onError={() => setFailed(true)}
      style={fitWidth ? {
        position: 'absolute', top: '50%', left: '50%',
        width: fitWidth,
        height: rawHeight,
        transform: `translate(-50%, -50%) scale(${scale})`,
      } : { height: rawHeight }} />}
    {!height && !fitWidth && <span><LoadingState>正在加载交互演示…</LoadingState></span>}
  </div>;
}

export function BoardWidgetFrame(props: Props) {
  // Never reuse the old WindowProxy, even if two revisions share a title.
  return <Preview key={props.widget.html} {...props} />;
}
