import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Blocks,
  Bot,
  Globe,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  SquareTerminal,
  X,
} from 'lucide-react';
import type { ToolTab } from '../../types/tool-window';
import type { SidebarEntry } from './tool-sidebar-model';

const toolIcons = { browser: Globe, terminal: SquareTerminal, extension: Blocks };

function originBadgeFor(tab: ToolTab, showOriginBadges: boolean, currentCwd?: string): string {
  if (tab.kind === 'extension') {
    if (tab.contextLocked && tab.originWorkspaceName) return tab.originWorkspaceName;
    return '';
  }
  if (tab.kind === 'terminal' && !tab.remoteHostId && showOriginBadges && tab.originWorkspaceName) {
    const displayTitle = (tab.customTitle || tab.title).trim();
    if (displayTitle !== tab.originWorkspaceName) return tab.originWorkspaceName;
  }
  return '';
}

export function ToolSidebar({
  entries,
  pinned,
  editingId,
  showOriginBadges = false,
  currentCwd,
  panelIconUrls,
  menuId,
  addMenuOpen,
  onTogglePinned,
  onAddClick,
  onSelectTab,
  onCloseTab,
  onResumeAgent,
  onTabMenu,
  onStartRename,
  onCommitRename,
  onCancelRename,
}: {
  entries: SidebarEntry[];
  pinned: boolean;
  editingId: string | null;
  showOriginBadges?: boolean;
  currentCwd?: string;
  panelIconUrls?: Map<string, string>;
  menuId: string;
  addMenuOpen: boolean;
  onTogglePinned: () => void;
  onAddClick: (anchor: HTMLButtonElement) => void;
  onSelectTab: (tab: ToolTab) => void;
  onCloseTab: (id: string) => void;
  onResumeAgent: (tabId: string) => void;
  onTabMenu: (id: string, anchor: HTMLButtonElement) => void;
  onStartRename: (id: string) => void;
  onCommitRename: (id: string, title: string) => void;
  onCancelRename: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const [tip, setTip] = useState<HTMLButtonElement | null>(null);
  const committedRef = useRef(false);

  const expanded = pinned;

  useEffect(() => {
    if (expanded) setTip(null);
  }, [expanded]);

  const showTip = (target: EventTarget) => {
    if (expanded || addMenuOpen) {
      setTip(null);
      return;
    }
    const button = target instanceof Element ? target.closest('button[aria-label]') : null;
    setTip(button instanceof HTMLButtonElement ? button : null);
  };

  useEffect(() => {
    if (!editingId) return;
    const targetEntry = entries.find(item => item.kind === 'tab' && item.tab.id === editingId);
    if (!targetEntry || targetEntry.kind !== 'tab') return;
    committedRef.current = false;
    setDraft(targetEntry.tab.customTitle || targetEntry.tab.title);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [editingId, entries]);

  function finishRename(tabId: string, value: string) {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommitRename(tabId, value);
  }

  function abortRename() {
    if (committedRef.current) return;
    committedRef.current = true;
    onCancelRename();
  }

  const footerLabel = pinned ? '收起侧边栏' : '展开侧边栏';
  const footerActionTitle = pinned ? '收起工具侧边栏' : '展开工具侧边栏';

  return (
    <div
      className="tool-sidebar-shell"
      data-pinned={pinned ? 'true' : 'false'}
    >
      <aside
        className="tool-sidebar"
        aria-label="工具导航"
        data-expanded={expanded ? 'true' : 'false'}
        data-pinned={pinned ? 'true' : 'false'}
        onPointerOver={event => showTip(event.target)}
        onPointerLeave={() => setTip(null)}
        onFocus={event => { if (event.target.matches(':focus-visible')) showTip(event.target); }}
        onBlur={() => setTip(null)}
        onScrollCapture={() => setTip(null)}
        onClickCapture={() => setTip(null)}
        onKeyDown={event => { if (event.key === 'Escape' && tip) { event.preventDefault(); setTip(null); } }}
      >
        <div className="tool-sidebar-header">
          <span className="tool-sidebar-heading">工具</span>
          <button
            type="button"
            className="icon-button tool-sidebar-add"
            title={expanded ? '新建工具标签页' : undefined}
            data-tip="新建工具标签页"
            aria-label="新建工具标签页"
            aria-haspopup="menu"
            aria-expanded={addMenuOpen}
            aria-controls={addMenuOpen ? menuId : undefined}
            onClick={event => onAddClick(event.currentTarget)}
            onKeyDown={event => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                onAddClick(event.currentTarget);
              }
            }}
          >
            <Plus aria-hidden="true" />
          </button>
        </div>

        <nav className="tool-sidebar-nav" aria-label="已打开的工具">
          {entries.length === 0 ? (
            <div className="tool-sidebar-empty">
              <span>暂无打开的工具</span>
            </div>
          ) : (
            entries.map(entry => {
              if (entry.kind === 'browser-group') {
                const Icon = entry.hasAgentTabs ? Bot : Globe;
                const status = entry.aiStatus;
                const tooltipParts = [entry.label];
                if (entry.tabs.length > 1) tooltipParts.push(`${entry.tabs.length} 个标签页`);
                if (status?.text) tooltipParts.push(status.text);
                return (
                  <div
                    key={entry.id}
                    className={`tool-rail-item is-browser-group${status ? ' has-status' : ''}${status?.canResume ? ' has-resume' : ''}`}
                    data-active={entry.active}
                    data-agent-tab={entry.hasAgentTabs ? 'true' : undefined}
                    data-agent-state={status?.tone}
                    onContextMenu={event => {
                      event.preventDefault();
                      const anchor = event.currentTarget.querySelector('button');
                      if (anchor) onTabMenu(entry.targetTab.id, anchor);
                    }}
                  >
                    <button
                      type="button"
                      className="tool-rail-btn"
                      title={expanded ? tooltipParts.join(' · ') : undefined}
                      data-tip={tooltipParts.join(' · ')}
                      aria-label={tooltipParts.join(' · ')}
                      aria-current={entry.active ? 'page' : undefined}
                      onClick={() => onSelectTab(entry.targetTab)}
                    >
                      <span className="tool-rail-icon" aria-hidden="true">
                        <Icon />
                        {status && (
                          <span
                            className="tool-rail-collapsed-dot"
                            data-state={status.tone}
                            aria-hidden="true"
                          />
                        )}
                      </span>
                      <span className="tool-rail-copy">
                        <span className="tool-rail-label">{entry.label}</span>
                        {status ? (
                          !status.canResume && (
                            <span className="tool-rail-status" data-state={status.tone}>
                              <span className="tool-tab-agent-dot" data-state={status.tone} aria-hidden="true" />
                              <span className="tool-rail-status-text">{status.text}</span>
                            </span>
                          )
                        ) : (
                          entry.tabs.length > 1 && (
                            <span className="tool-rail-count" aria-hidden="true">{entry.tabs.length}</span>
                          )
                        )}
                      </span>
                    </button>
                    {expanded && status?.canResume && (
                      <button
                        type="button"
                        className="tool-rail-resume"
                        title="继续 AI 浏览器任务"
                        onClick={event => {
                          event.stopPropagation();
                          onResumeAgent(status.tabId);
                        }}
                      >
                        继续
                      </button>
                    )}
                  </div>
                );
              }

              const { tab, active } = entry;
              const Icon = toolIcons[tab.kind];
              const iconUrl = tab.kind === 'extension' && tab.panelId ? panelIconUrls?.get(tab.panelId) : undefined;
              const displayTitle = tab.customTitle || tab.title;
              const originBadge = originBadgeFor(tab, showOriginBadges, currentCwd);
              const editing = editingId === tab.id;
              const tooltip = [
                displayTitle,
                originBadge ? `项目：${originBadge}` : '',
                '双击重命名',
              ].filter(Boolean).join(' · ');

              return (
                <div
                  key={tab.id}
                  className={`tool-rail-item${editing ? ' is-editing' : ''}`}
                  data-active={active}
                  onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
                  onAuxClick={event => {
                    if (event.button === 1 && !editing) {
                      event.preventDefault();
                      onCloseTab(tab.id);
                    }
                  }}
                  onContextMenu={event => {
                    if (editing) return;
                    event.preventDefault();
                    const anchor = event.currentTarget.querySelector('button');
                    if (anchor) onTabMenu(tab.id, anchor);
                  }}
                >
                  {editing ? (
                    <div
                      className="tool-rail-rename"
                      onClick={event => event.stopPropagation()}
                      onDoubleClick={event => event.stopPropagation()}
                    >
                      <span className="tool-rail-icon" aria-hidden="true">
                        {iconUrl ? <img src={iconUrl} alt="" /> : <Icon />}
                      </span>
                      <input
                        ref={inputRef}
                        type="text"
                        className="tool-tab-input"
                        aria-label="重命名标签页"
                        maxLength={80}
                        value={draft}
                        placeholder={tab.title}
                        onChange={event => setDraft(event.target.value)}
                        onBlur={() => finishRename(tab.id, draft)}
                        onKeyDown={event => {
                          event.stopPropagation();
                          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            finishRename(tab.id, draft);
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            abortRename();
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="tool-rail-btn"
                        title={expanded ? tooltip : undefined}
                        data-tip={[displayTitle, originBadge].filter(Boolean).join(' · ')}
                        aria-label={displayTitle}
                        aria-current={active ? 'page' : undefined}
                        aria-keyshortcuts="Shift+F10"
                        onClick={() => onSelectTab(tab)}
                        onDoubleClick={event => {
                          event.stopPropagation();
                          onStartRename(tab.id);
                        }}
                        onKeyDown={event => {
                          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                            event.preventDefault();
                            onTabMenu(tab.id, event.currentTarget);
                          } else if (event.key === 'F2') {
                            event.preventDefault();
                            onStartRename(tab.id);
                          }
                        }}
                      >
                        <span className="tool-rail-icon" aria-hidden="true">
                          {iconUrl ? <img src={iconUrl} alt="" /> : <Icon />}
                        </span>
                        <span className="tool-rail-copy">
                          <span className={`tool-rail-label${originBadge ? ' has-meta' : ''}`}>{displayTitle}</span>
                          {originBadge && (
                            <span className="tool-rail-meta">
                              {tab.contextLocked && <Lock aria-hidden="true" />}
                              <span>{originBadge}</span>
                            </span>
                          )}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="tool-rail-close"
                        aria-label={'关闭 ' + displayTitle}
                        title={'关闭 ' + displayTitle}
                        onClick={event => {
                          event.stopPropagation();
                          onCloseTab(tab.id);
                        }}
                      >
                        <X aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              );
            })
          )}
        </nav>

        <div className="tool-sidebar-footer">
          <button
            type="button"
            className="tool-sidebar-toggle"
            title={expanded ? footerActionTitle : undefined}
            data-tip={footerActionTitle}
            aria-label={footerActionTitle}
            aria-pressed={pinned}
            onClick={onTogglePinned}
          >
            {pinned ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
            <span>{footerLabel}</span>
          </button>
        </div>
        {!expanded && tip?.isConnected && createPortal(
          <span
            role="tooltip"
            className="tool-rail-tip"
            style={{
              top: Math.max(20, Math.min(window.innerHeight - 20, tip.getBoundingClientRect().top + tip.offsetHeight / 2)),
              left: tip.getBoundingClientRect().right + 10,
            }}
          >
            {tip.dataset.tip || tip.getAttribute('aria-label')}
          </span>,
          document.body,
        )}
      </aside>
    </div>
  );
}
