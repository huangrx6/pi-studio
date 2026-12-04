import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Blocks, Bot, Globe, SquareTerminal, X } from 'lucide-react';
import { ScrollableTabList } from '../../shared/ui/ScrollableTabList';
import type { ToolTab } from '../../types/tool-window';

const icons = { browser: Globe, terminal: SquareTerminal, extension: Blocks };

export function ToolTabList({
  tabs,
  active,
  visible,
  editingId,
  onSelect,
  onClose,
  onMenu,
  onStartRename,
  onCommitRename,
  onCancelRename,
}: {
  tabs: ToolTab[];
  active: string;
  visible: boolean;
  editingId: string | null;
  onSelect: (tab: ToolTab) => void;
  onClose: (id: string) => void;
  onMenu: (id: string, anchor: HTMLButtonElement) => void;
  onStartRename: (id: string) => void;
  onCommitRename: (id: string, title: string) => void;
  onCancelRename: () => void;
}) {
  const activeSlot = useRef<HTMLDivElement>(null);
  const previousTabs = useRef(tabs);
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const committedRef = useRef(false);

  useLayoutEffect(() => {
    const previous = previousTabs.current;
    previousTabs.current = tabs;
    if (visible && active && !previous.some(tab => tab.id === active) && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      activeSlot.current?.classList.add('is-entering');
    }
  }, [active, tabs, visible]);

  useEffect(() => {
    if (!editingId) return;
    const target = tabs.find(tab => tab.id === editingId);
    if (!target) {
      onCancelRename();
      return;
    }
    committedRef.current = false;
    setDraft(target.customTitle || target.title);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [editingId]);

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

  return <ScrollableTabList activeId={active} visible={visible} className="tool-tab-list" role="navigation" label="工具标签页">
    {tabs.map(tab => {
      const Icon = tab.kind === 'browser' && tab.agentOwnerKey ? Bot : icons[tab.kind];
      const current = active === tab.id;
      const editing = editingId === tab.id;
      const displayTitle = tab.customTitle || tab.title;
      const label = tab.agentOwnerKey ? `AI 浏览器 · ${displayTitle}` : displayTitle;
      const hint = tab.customTitle && tab.customTitle !== tab.title
        ? `${label}（${tab.title}）· 双击重命名`
        : `${label} · 双击重命名`;
      return <div className="tool-tab-slot" key={tab.id} ref={current ? activeSlot : undefined} data-current-tab={current || undefined}
        onAnimationEnd={event => event.currentTarget.classList.remove('is-entering')}>
        <div className={`tool-tab${editing ? ' is-editing' : ''}`} data-active={current}
          onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
          onAuxClick={event => { if (event.button === 1 && !editing) { event.preventDefault(); onClose(tab.id); } }}
          onContextMenu={event => {
            if (editing) return;
            event.preventDefault();
            const anchor = event.currentTarget.querySelector('button');
            if (anchor) onMenu(tab.id, anchor);
          }}>
          {editing ? (
            <div className="tool-tab-rename" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
              <Icon aria-hidden="true" />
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
            <button type="button" title={hint} aria-label={tab.agentOwnerKey ? label : undefined} aria-current={current ? 'page' : undefined} aria-keyshortcuts="Shift+F10"
              onClick={() => onSelect(tab)}
              onDoubleClick={event => {
                event.stopPropagation();
                onStartRename(tab.id);
              }}
              onKeyDown={event => {
                if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                  event.preventDefault(); onMenu(tab.id, event.currentTarget);
                } else if (event.key === 'F2') {
                  event.preventDefault(); onStartRename(tab.id);
                }
              }}>
              <Icon aria-hidden="true" /><span>{displayTitle}</span>
            </button>
          )}
          {!editing && <button type="button" className="tool-tab-close" aria-label={'关闭 ' + displayTitle} onClick={() => onClose(tab.id)}><X /></button>}
        </div>
      </div>;
    })}
  </ScrollableTabList>;
}
