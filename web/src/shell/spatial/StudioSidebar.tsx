import { History, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const collapsedWidth = 48;

export function StudioSidebar({ name, label, children, compact = false }: {
  name: 'thread' | 'settings' | 'scratch' | 'capabilities';
  label: string;
  children: ReactNode | ((closed: boolean, toggle: (closed: boolean) => void) => ReactNode);
  compact?: boolean;
}) {
  const closedKey = 'studio.sidebar.' + name + '.closed';
  const widthKey = 'studio.sidebar.v6.width';
  const initialWidth = 272;
  const minimum = 208;
  const maximum = 380;
  const clamp = (value: number) => Math.min(maximum, Math.max(minimum, Math.round(value)));

  const [width, setWidth] = useState(() => Number(localStorage.getItem(widthKey)) || initialWidth);
  const [collapsed, setCollapsed] = useState(() => (localStorage.getItem(closedKey) ?? String(compact)) === 'true');
  const origin = useRef(0);
  const [dragging, setDragging] = useState(false);
  const rail = useRef<HTMLElement>(null);
  const [tip, setTip] = useState<HTMLButtonElement | null>(null);
  const revealSelection = () => {
    const active = rail.current?.querySelector('[aria-current="page"],[aria-selected="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  };
  useLayoutEffect(revealSelection, []);
  const showTip = (target: EventTarget) => {
    const button = target instanceof Element ? target.closest('button[aria-label]') : null;
    setTip(button instanceof HTMLButtonElement && collapsed ? button : null);
  };
  const toggle = (closed: boolean) => {
    setTip(null);
    setCollapsed(closed);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reducedMotion === 'true') {
      requestAnimationFrame(revealSelection);
    }
    localStorage.setItem(closedKey, String(closed));
  };
  const resize = (size: number) => {
    const next = clamp(size);
    setWidth(next);
    localStorage.setItem(widthKey, String(next));
  };
  const action = (collapsed ? '展开' : '收起') + label + '侧边栏';
  const currentWidth = collapsed ? collapsedWidth : clamp(width);
  return <aside ref={rail} className="studio-sidebar" data-rail={name} data-closed={collapsed} data-dragging={dragging || undefined}
    aria-label={label} style={{ width: currentWidth }}
    onTransitionEnd={e => {
      if (e.target === e.currentTarget && e.propertyName === 'width') revealSelection();
    }}
    onPointerOver={e => showTip(e.target)} onPointerLeave={() => setTip(null)}
    onFocus={e => { if (e.target.matches(':focus-visible')) showTip(e.target); }}
    onBlur={() => setTip(null)} onScrollCapture={() => setTip(null)} onClickCapture={() => setTip(null)}
    onKeyDown={e => { if (e.key === 'Escape' && tip) { e.preventDefault(); setTip(null); } }}>
    <div className="studio-sidebar-content">
      {typeof children === 'function' ? children(collapsed, toggle) : children}
      {name === 'scratch' && collapsed && <button type="button" className="spatial-icon-btn studio-history-btn"
        aria-label="历史记录" onClick={() => toggle(false)}><History /></button>}
    </div>
    <div className="studio-sidebar-footer">
      <button type="button" className="studio-sidebar-toggle" aria-label={action} title={collapsed ? undefined : action}
        aria-expanded={!collapsed} onClick={() => toggle(!collapsed)}>
        {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        <span>收起侧边栏</span>
      </button>
    </div>
    {tip?.isConnected && createPortal(<span role="tooltip" className="studio-rail-tip"
      style={{ top: Math.max(20, Math.min(innerHeight - 20, tip.getBoundingClientRect().top + tip.offsetHeight / 2)),
        left: tip.getBoundingClientRect().right + 10 }}>
      {tip.dataset.tip || tip.getAttribute('aria-label')}
    </span>, tip.closest('dialog') ?? document.body)}
    <div role="separator" tabIndex={0} className="studio-sidebar-grip" aria-label={label + '侧边栏宽度'}
      aria-orientation="vertical" aria-valuemin={collapsedWidth} aria-valuemax={maximum} aria-valuenow={currentWidth}
      onDoubleClick={() => { resize(initialWidth); toggle(false); }}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        setDragging(true);
        origin.current = e.clientX - (rail.current?.getBoundingClientRect().width ?? width);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const next = e.clientX - origin.current;
        const closed = next < minimum * .6;
        if (closed !== collapsed) toggle(closed);
        if (!closed) setWidth(clamp(next));
      }}
      onLostPointerCapture={() => { setDragging(false); resize(width); }}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') width <= minimum || collapsed ? toggle(true) : resize(width - 16);
        else if (e.key === 'ArrowRight') collapsed ? toggle(false) : resize(width + 16);
        else if (e.key === 'Enter') toggle(!collapsed);
        else return;
        e.preventDefault();
      }}
    />
  </aside>;
}
