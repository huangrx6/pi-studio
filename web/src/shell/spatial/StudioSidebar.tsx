import { Check, ChevronsUpDown, CornerDownLeft, Grid2x2, History, LayoutDashboard, PanelLeftClose, Settings, Zap } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import type { RecentBoardShortcut } from './SpatialQuickDrawer';
import type { SpatialLocation, SpatialRoute } from './spatial-types';

const MODULE_META = {
  thread: { label: '项目空间', railLabel: '画板', icon: LayoutDashboard },
  settings: { label: '系统设置', railLabel: '设置', icon: Settings },
  capabilities: { label: '能力中心', railLabel: '能力中心', icon: Grid2x2 },
  scratch: { label: '临时对话', railLabel: '历史记录', icon: Zap },
};

const SPACE_ITEMS = [
  { id: 'thread', label: '项目空间', icon: LayoutDashboard, target: { level: 'desktop' } as SpatialLocation },
  { id: 'scratch', label: '临时对话', icon: Zap, target: { level: 'scratchpad' } as SpatialLocation },
  { id: 'capabilities', label: '能力中心', icon: Grid2x2, target: { level: 'capabilities', tab: 'plugins' } as SpatialLocation },
  { id: 'settings', label: '系统设置', icon: Settings, target: { level: 'settings' } as SpatialLocation },
] as const;

const closedKey = 'studio.sidebar.v6.closed';
const widthKey = 'studio.sidebar.v6.width';
const initialWidth = 272;
const minimum = 208;
const maximum = 380;
const clamp = (value: number) => Math.min(maximum, Math.max(minimum, Math.round(value)));
const collapsedWidth = 48;

export function StudioSidebar({ name, recentBoard, onNavigate, onOpenSettings, children }: {
  name: keyof typeof MODULE_META;
  recentBoard?: RecentBoardShortcut;
  onNavigate: (route: SpatialRoute) => void;
  onOpenSettings: () => void;
  children: ReactNode | ((closed: boolean, toggle: (closed: boolean) => void) => ReactNode);
}) {
  const moduleMeta = MODULE_META[name];
  const label = moduleMeta.railLabel;
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem(widthKey)) || initialWidth));
  const [collapsed, setCollapsed] = useState(() => {
    // Carry the first visited module's explicit preference into the shared rail.
    const saved = localStorage.getItem(closedKey) ?? localStorage.getItem('studio.sidebar.' + name + '.closed');
    return saved === 'true';
  });
  useLayoutEffect(() => { localStorage.setItem(closedKey, String(collapsed)); }, [collapsed]);
  const origin = useRef(0);
  const [dragging, setDragging] = useState(false);
  const rail = useRef<HTMLElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const sidebar = rail.current!;
    setTip(null);
    setMenuOpen(false);
    // Group headings and the footer change height together. Keep the selected
    // row in view during the resize instead of snapping back at transitionend.
    const observer = new ResizeObserver(() => {
      const active = sidebar.querySelector('[aria-current="page"],[aria-selected="true"]');
      active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    observer.observe(sidebar);
    return () => observer.disconnect();
  }, [name]);

  const positionMenu = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const dockRect = dockRef.current?.getBoundingClientRect();
    const menuWidth = collapsed
      ? 192
      : Math.max(180, Math.min(232, Math.round(dockRect?.width ?? rect.width)));
    const margin = 8;
    const left = collapsed
      ? Math.min(window.innerWidth - menuWidth - margin, rect.right + 10)
      : Math.max(margin, Math.min(window.innerWidth - menuWidth - margin, dockRect?.left ?? rect.left));
    const bottom = collapsed
      ? Math.max(margin, window.innerHeight - rect.bottom)
      : Math.max(margin, window.innerHeight - rect.top + 8);
    setMenuPos({ left, bottom, width: menuWidth });
  }, [collapsed]);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    positionMenu();
    const onResize = () => positionMenu();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [menuOpen, positionMenu]);

  useEffect(() => {
    if (!menuOpen) return;
    const focusTimer = requestAnimationFrame(() => {
      const menu = menuRef.current;
      if (!menu) return;
      const target = menu.querySelector<HTMLButtonElement>('[aria-checked="true"]')
        || menu.querySelector<HTMLButtonElement>('button');
      target?.focus({ preventScroll: true });
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(focusTimer);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  const showTip = (target: EventTarget) => {
    const button = target instanceof Element ? target.closest('button[aria-label]') : null;
    setTip(button instanceof HTMLButtonElement && collapsed && !menuOpen ? button : null);
  };
  const toggle = (closed: boolean) => {
    setTip(null);
    setMenuOpen(false);
    setCollapsed(closed);
  };
  const resize = (size: number) => {
    const next = clamp(size);
    setWidth(next);
    localStorage.setItem(widthKey, String(next));
  };
  const selectSpace = (target: SpatialLocation) => {
    setMenuOpen(false);
    if (target.level === 'settings') onOpenSettings();
    else onNavigate(target);
  };

  const action = (collapsed ? '展开' : '收起') + label + '侧边栏';
  const currentWidth = collapsed ? collapsedWidth : width;
  const ModuleIcon = moduleMeta.icon;

  return <aside ref={rail} className="studio-sidebar" data-rail={name} data-closed={collapsed} data-dragging={dragging || undefined}
    aria-label={label} style={{ width: currentWidth }}
    onPointerOver={e => showTip(e.target)} onPointerLeave={() => setTip(null)}
    onFocus={e => { if (e.target.matches(':focus-visible')) showTip(e.target); }}
    onBlur={() => setTip(null)} onScrollCapture={() => setTip(null)} onClickCapture={() => setTip(null)}
    onKeyDown={e => { if (e.key === 'Escape' && tip) { e.preventDefault(); setTip(null); } }}>
    <div key={name} className="studio-sidebar-content">
      {typeof children === 'function' ? children(collapsed, toggle) : children}
      {name === 'scratch' && <button type="button" className="spatial-icon-btn studio-history-btn" disabled={!collapsed}
        aria-label="历史记录" onClick={() => toggle(false)}><History /></button>}
    </div>
    <div className="studio-sidebar-footer">
      <div ref={dockRef} className="studio-sidebar-dock">
        <button
          ref={triggerRef}
          type="button"
          className="studio-sidebar-module"
          aria-label={`切换空间（当前：${moduleMeta.label}）`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={collapsed ? undefined : `切换空间（当前：${moduleMeta.label}）`}
          onKeyDown={event => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            setTip(null);
            setMenuOpen(true);
          }}
          onClick={() => {
            setTip(null);
            setMenuOpen(prev => !prev);
          }}
        >
          <ModuleIcon size={15} className="studio-sidebar-module-icon" aria-hidden="true" />
          <span className="studio-sidebar-module-label">{moduleMeta.label}</span>
          <ChevronsUpDown size={13} className="studio-sidebar-module-caret" aria-hidden="true" />
        </button>
        <button type="button" className="studio-sidebar-toggle" aria-label={action} title={collapsed ? undefined : action}
          aria-expanded={!collapsed} onClick={() => toggle(!collapsed)}>
          <PanelLeftClose size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
    {menuOpen && menuPos && createPortal(
      <div
        ref={menuRef}
        role="menu"
        aria-label="切换空间"
        className="studio-sidebar-menu"
        style={{ left: menuPos.left, bottom: menuPos.bottom, width: menuPos.width }}
        onKeyDown={event => {
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]'));
          const idx = items.indexOf(document.activeElement as HTMLButtonElement);
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            items[(idx + 1 + items.length) % items.length]?.focus();
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            items[(idx - 1 + items.length) % items.length]?.focus();
          } else if (event.key === 'Home') {
            event.preventDefault();
            items[0]?.focus();
          } else if (event.key === 'End') {
            event.preventDefault();
            items[items.length - 1]?.focus();
          } else if (event.key === 'Tab') {
            setMenuOpen(false);
          }
        }}
      >
        {recentBoard && (
          <>
            <button
              type="button"
              role="menuitem"
              className="studio-sidebar-menu-recent"
              title={`${recentBoard.project} / ${recentBoard.title}`}
              onClick={() => selectSpace(recentBoard.route)}
            >
              <span className="studio-sidebar-menu-recent-head">
                <span className="studio-sidebar-menu-recent-icon" aria-hidden="true">
                  {recentBoard.running ? <LiveIndicatorGlyph /> : <CornerDownLeft size={14} />}
                </span>
                <strong>{recentBoard.title}</strong>
              </span>
              <span className="studio-sidebar-menu-recent-sub">{recentBoard.project}</span>
            </button>
            <div className="studio-sidebar-menu-divider" role="separator" />
          </>
        )}
        {SPACE_ITEMS.map(({ id, label: itemLabel, icon: Icon, target }) => {
          const active = id === name;
          return (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              className={`studio-sidebar-menu-item${active ? ' is-active' : ''}`}
              onClick={() => selectSpace(target)}
            >
              <Icon size={14} className="studio-sidebar-menu-icon" aria-hidden="true" />
              <span className="studio-sidebar-menu-label">{itemLabel}</span>
              {active && <Check size={13} className="studio-sidebar-menu-check" aria-hidden="true" />}
            </button>
          );
        })}
      </div>,
      rail.current?.closest('.spatial-shell') ?? document.body,
    )}
    {tip?.isConnected && createPortal(<span role="tooltip" className="studio-rail-tip"
      style={{ top: Math.max(20, Math.min(innerHeight - 20, tip.getBoundingClientRect().top + tip.offsetHeight / 2)),
        left: tip.getBoundingClientRect().right + 10 }}>
      {tip.dataset.tip || tip.getAttribute('aria-label')}
    </span>, tip.closest('dialog') ?? document.body)}
    {!collapsed && <div role="separator" tabIndex={0} className="studio-sidebar-grip" aria-label={label + '侧边栏宽度'}
      aria-orientation="vertical" aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={currentWidth}
      onDoubleClick={() => resize(initialWidth)}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        setDragging(true);
        origin.current = e.clientX - (rail.current?.getBoundingClientRect().width ?? width);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        resize(e.clientX - origin.current);
      }}
      onLostPointerCapture={() => { setDragging(false); resize(width); }}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') width <= minimum ? toggle(true) : resize(width - 16);
        else if (e.key === 'ArrowRight') resize(width + 16);
        else if (e.key === 'Enter') toggle(true);
        else return;
        e.preventDefault();
      }}
    />}
  </aside>;
}
