import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CornerDownLeft,
  Download,
  FileCode2,
  Folder,
  FolderPlus,
  FolderTree,
  Folders,
  Globe,
  Grid2x2,
  Inbox,
  LayoutDashboard,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  Settings2,
  SquarePen,
  Sun,
  Terminal,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { studioIcons } from '../../shared/ui/studio-icons';
type StudioIconKey = keyof typeof studioIcons;
import { useModalDialog } from '../../shared/ui/useModalDialog';
import {
  PALETTE_SCOPES,
  countPaletteScopes,
  filterCommandPaletteItems,
  groupPaletteResults,
  splitMatchSegments,
  type PaletteItem,
  type PaletteScope,
} from './command-palette';
import allArt from './assets/palette/all.webp';
import boardsArt from './assets/palette/boards.webp';
import projectsArt from './assets/palette/projects.webp';
import actionsArt from './assets/palette/actions.webp';
import spacesArt from './assets/palette/spaces.webp';
import settingsArt from './assets/palette/settings.webp';
import '../styles/command-palette.css';

const CORNER_ART_BY_SCOPE: Record<PaletteScope, { src: string; alt: string }> = {
  all: { src: allArt, alt: '' },
  boards: { src: boardsArt, alt: '' },
  projects: { src: projectsArt, alt: '' },
  actions: { src: actionsArt, alt: '' },
  spaces: { src: spacesArt, alt: '' },
  settings: { src: settingsArt, alt: '' },
};

const ICON_MAP: Record<string, LucideIcon> = {
  board: LayoutDashboard,
  project: Folder,
  'projects-all': Folders,
  'projects-needs-you': Inbox,
  'projects-running': Activity,
  'add-project': FolderPlus,
  scratchpad: Zap,
  'new-scratchpad': SquarePen,
  'scratch-history': MessageSquare,
  capabilities: Grid2x2,
  settings: Settings2,
  inbox: Inbox,
  'view-board': LayoutDashboard,
  'view-chat': MessageSquare,
  'view-diff': FileCode2,
  'view-terminal': Terminal,
  files: FolderTree,
  sidebar: PanelLeft,
  'tool-window': PanelRight,
  terminal: Terminal,
  browser: Globe,
  'theme-light': Sun,
  'theme-dark': Moon,
  'theme-system': Monitor,
  'history-back': ArrowLeft,
  'history-forward': ArrowRight,
  update: Download,
  'continue-board': CornerDownLeft,
};

function resolveItemIcon(iconKey: string): LucideIcon {
  if (iconKey.startsWith('settings:')) {
    const key = iconKey.slice('settings:'.length) as StudioIconKey;
    return studioIcons[key] ?? Settings2;
  }
  if (iconKey.startsWith('studio:')) {
    const key = iconKey.slice('studio:'.length) as StudioIconKey;
    return studioIcons[key] ?? Grid2x2;
  }
  return ICON_MAP[iconKey] ?? LayoutDashboard;
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const segments = splitMatchSegments(text, query);
  if (segments.length === 1 && !segments[0].match) return <>{text}</>;
  return (
    <>
      {segments.map((seg, i) => (
        seg.match ? <mark key={i} className="command-palette-mark">{seg.text}</mark> : <span key={i}>{seg.text}</span>
      ))}
    </>
  );
}

function PaletteItemLeading({ item }: { item: PaletteItem }) {
  if (item.scope === 'boards' && item.boardState) {
    return (
      <span className="command-palette-leading" data-kind="board" data-state={item.boardState} aria-hidden="true">
        {item.boardState === 'running'
          ? <LiveIndicatorGlyph />
          : <i className="spatial-state-dot" data-state={item.boardState} />}
      </span>
    );
  }
  const Icon = resolveItemIcon(item.iconKey);
  return (
    <span className="command-palette-leading" data-kind={item.scope} data-current={item.current || undefined} aria-hidden="true">
      <Icon size={15} />
    </span>
  );
}

function PaletteCornerArt({ scope, dimmed }: { scope: PaletteScope; dimmed: boolean }) {
  const artwork = CORNER_ART_BY_SCOPE[scope];
  return (
    <div className="command-palette-corner" data-scope={scope} data-dimmed={dimmed || undefined} aria-hidden="true">
      <div className="command-palette-corner-grid" />
      <svg className="command-palette-corner-orbit" viewBox="0 0 180 140" fill="none">
        <path
          className="command-palette-orbit-arc"
          d="M28 118 C 36 62, 86 24, 152 28"
          strokeDasharray="3 5"
          strokeLinecap="round"
        />
        <g className="command-palette-spark is-warm">
          <path d="M138 30 L140.4 36.2 L146.6 38.6 L140.4 41 L138 47.2 L135.6 41 L129.4 38.6 L135.6 36.2 Z" />
        </g>
        <g className="command-palette-spark is-accent">
          <path d="M44 68 L45.7 72.3 L50 74 L45.7 75.7 L44 80 L42.3 75.7 L38 74 L42.3 72.3 Z" />
        </g>
      </svg>
      <div key={scope} className="command-palette-corner-figure">
        <img src={artwork.src} alt={artwork.alt} draggable={false} />
      </div>
    </div>
  );
}

export type CommandPaletteProps = {
  items: readonly PaletteItem[];
  onClose: () => void;
};

export function CommandPalette({ items, onClose }: CommandPaletteProps) {
  const { dialogRef, onKeyDown } = useModalDialog();
  const inputRef = useRef<HTMLInputElement>(null);
  const pointerMovedRef = useRef(false);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<PaletteScope>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const searching = Boolean(query.trim());
  const scopeCounts = useMemo(() => countPaletteScopes(items, query), [items, query]);
  const filtered = useMemo(() => filterCommandPaletteItems(items, query, scope), [items, query, scope]);
  const { groups, flat } = useMemo(() => groupPaletteResults(filtered, !searching), [filtered, searching]);

  const total = flat.length;
  const activeIndex = total > 0 ? Math.min(selectedIndex, total - 1) : -1;
  const activeItem = activeIndex >= 0 ? flat[activeIndex] : undefined;

  useEffect(() => {
    dialogRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, query, scope, dialogRef]);

  function selectScope(nextScope: PaletteScope) {
    setScope(nextScope);
    setSelectedIndex(0);
    inputRef.current?.focus({ preventScroll: true });
  }

  function stepScope(delta: 1 | -1) {
    const idx = PALETTE_SCOPES.findIndex(s => s.id === scope);
    const next = PALETTE_SCOPES[(idx + delta + PALETTE_SCOPES.length) % PALETTE_SCOPES.length];
    selectScope(next.id);
  }

  function runItem(item?: PaletteItem) {
    if (!item) return;
    onClose();
    item.select();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="全局命令与搜索"
      className="spatial-drawer command-palette"
      onKeyDown={onKeyDown}
      onCancel={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="command-palette-shell">
        <div className="command-palette-search">
          <Search size={16} className="command-palette-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-controls="command-palette-results"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-label="搜索项目或画板"
            aria-activedescendant={activeIndex >= 0 ? `command-palette-option-${activeIndex}` : undefined}
            placeholder="搜索项目、画板、设置、能力或快捷命令…"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Tab') {
                e.preventDefault();
                stepScope(e.shiftKey ? -1 : 1);
                return;
              }
              if (!total) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                runItem(activeItem);
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                pointerMovedRef.current = false;
                setSelectedIndex((activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + total) % total);
              } else if (e.key === 'PageDown' || e.key === 'PageUp') {
                e.preventDefault();
                pointerMovedRef.current = false;
                const jump = e.key === 'PageDown' ? 5 : -5;
                setSelectedIndex(Math.max(0, Math.min(total - 1, activeIndex + jump)));
              } else if (e.key === 'Home') {
                e.preventDefault();
                setSelectedIndex(0);
              } else if (e.key === 'End') {
                e.preventDefault();
                setSelectedIndex(total - 1);
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="spatial-icon-btn spatial-drawer-clear"
              aria-label="清空搜索"
              onClick={() => {
                setQuery('');
                setSelectedIndex(0);
                inputRef.current?.focus({ preventScroll: true });
              }}
            >
              <X size={14} />
            </button>
          )}
          <button
            type="button"
            className="command-palette-esc"
            aria-label="关闭命令面板"
            onClick={onClose}
          >
            <kbd>Esc</kbd>
          </button>
        </div>

        <div className="command-palette-scopes" role="tablist" aria-label="按类别筛选">
          {PALETTE_SCOPES.map(tab => {
            const active = tab.id === scope;
            const count = scopeCounts[tab.id];
            const showCount = searching || tab.id !== 'all';
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={active}
                className="command-palette-scope"
                data-empty={count === 0 ? 'true' : undefined}
                onMouseDown={e => e.preventDefault()}
                onClick={() => selectScope(tab.id)}
              >
                <span>{tab.label}</span>
                {showCount && <span className="command-palette-scope-count">{count}</span>}
              </button>
            );
          })}
        </div>

        <div
          className="command-palette-body"
          onPointerMove={() => { pointerMovedRef.current = true; }}
        >
          {total > 0 && <PaletteCornerArt scope={scope} dimmed={searching} />}

          <div
            id="command-palette-results"
            role="listbox"
            aria-label="切换目标"
            className="command-palette-list"
          >
            {groups.map(group => (
              <div key={group.label} role="group" aria-label={group.label} className="command-palette-group">
                <div className="command-palette-group-head" role="presentation">
                  <h3>{group.label}</h3>
                  <span>{group.items.length}</span>
                </div>
                {group.items.map(({ item, flatIndex }) => {
                  const selected = flatIndex === activeIndex;
                  return (
                    <button
                      key={item.id}
                      id={`command-palette-option-${flatIndex}`}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={selected}
                      data-current={item.current || undefined}
                      className="command-palette-row"
                      title={item.subtitle ? `${item.title} · ${item.subtitle}` : item.title}
                      onMouseDown={e => e.preventDefault()}
                      onMouseMove={() => {
                        if (pointerMovedRef.current && flatIndex !== activeIndex) {
                          setSelectedIndex(flatIndex);
                        }
                      }}
                      onClick={() => runItem(item)}
                    >
                      <PaletteItemLeading item={item} />
                      <span className="command-palette-row-copy">
                        <strong className="command-palette-row-title">
                          <HighlightText text={item.title} query={query} />
                        </strong>
                        {item.subtitle && (
                          <small className="command-palette-row-sub">
                            <HighlightText text={item.subtitle} query={query} />
                          </small>
                        )}
                        {item.seqNo != null && (
                          <span className="command-palette-row-seq">#{item.seqNo}</span>
                        )}
                      </span>
                      <span className="command-palette-row-meta">
                        {item.badge && (
                          <span className="command-palette-badge" data-tone={item.badgeTone}>
                            {item.badge}
                          </span>
                        )}
                        {item.shortcut && <kbd className="command-palette-kbd">{item.shortcut}</kbd>}
                        {item.current && <Check size={14} className="command-palette-current" aria-label="当前位置" />}
                        {selected && <CornerDownLeft size={13} className="command-palette-enter" aria-hidden="true" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}

            {!total && (
              <div className="command-palette-empty" role="status">
                <div className="command-palette-empty-art" aria-hidden="true">
                  <img src={CORNER_ART_BY_SCOPE[scope].src} alt="" draggable={false} />
                </div>
                <strong>{searching ? `没有找到与「${query.trim()}」匹配的内容` : '该分类下暂无可用条目'}</strong>
                <span>{searching ? '试试搜索项目名、画板编号、能力或系统设置关键词' : '切换到其他分类查看全部全局入口'}</span>
                <div className="command-palette-empty-actions">
                  {scope !== 'all' && (
                    <button type="button" className="command-palette-empty-btn" onClick={() => selectScope('all')}>
                      在全部分类中查找
                    </button>
                  )}
                  {searching && (
                    <button
                      type="button"
                      className="command-palette-empty-btn"
                      onClick={() => {
                        setQuery('');
                        setSelectedIndex(0);
                        inputRef.current?.focus({ preventScroll: true });
                      }}
                    >
                      清空关键词
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <footer className="command-palette-footer">
          <div className="command-palette-hints">
            <span><ArrowUp size={12} aria-hidden="true" /><ArrowDown size={12} aria-hidden="true" />选择</span>
            <span><CornerDownLeft size={12} aria-hidden="true" />执行</span>
            <span><kbd>Tab</kbd>切分类</span>
          </div>
          <span className="command-palette-count">
            {searching ? `匹配 ${total} 项` : scope === 'all' ? `精选 ${total} 项 · 全局 ${scopeCounts.all} 项` : `共 ${total} 项`}
          </span>
        </footer>
      </div>
    </dialog>
  );
}
