/**
 * 新对话的工作区选择器。
 *
 * 采用紧凑单行浮层：每项仅展示项目名 + 精简父目录（完整路径放 title 提示），
 * 超过 6 个工作区自动展开顶部搜索框；底部固定「添加项目…」入口，工作区再多也不必滚动到底。
 * 本组件不直接调用 IPC，浏览回调与选择结果都由 App 处理。
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Folder, FolderOpen, Plus, Search, X } from 'lucide-react';
import { PopoverSurface, popoverPortalTarget, scrollMovedAnchor } from '../../shared/ui/PopoverSurface';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { isComposingKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import { compactWorkspaceParent, shortenHomePath } from '../../shared/lib/workspace-path';
import '../styles/workspace-picker.css';

const MENU_EDGE_INSET = 12;
const MENU_GAP = 5;
const SEARCH_THRESHOLD = 6;

/**
 * @param value 当前选中的工作区路径（空字符串表示未选）
 * @param workspaces 已打开的工作区
 * @param onChange 选择已有工作区或清除（空字符串）时回调
 * @param onBrowse 选择「添加项目…」时回调，由 App 拉起项目选择器
 */
export function WorkspacePicker({ value, workspaces, onChange, onBrowse }: {
  value: string;
  workspaces: Array<{ cwd: string; name: string }>;
  onChange: (cwd: string) => void;
  onBrowse: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const active = useSurfaceActive();
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  useEffect(() => { if (!open) setQuery(''); }, [open]);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const items = useMemo(() => {
    const list = workspaces.map((item) => ({ cwd: item.cwd, name: item.name }));
    // 当前值不在列表时补一个临时选项，避免用户误以为选择未生效。
    if (value && !list.some((item) => item.cwd === value)) {
      list.unshift({ cwd: value, name: value.split(/[\\/]/).filter(Boolean).pop() || value });
    }
    return list.map((item) => ({
      ...item,
      parent: compactWorkspaceParent(item.cwd, item.name, list),
      shortPath: shortenHomePath(item.cwd),
    }));
  }, [workspaces, value]);

  const selected = items.find((item) => item.cwd === value);
  const showSearch = items.length > SEARCH_THRESHOLD;
  const trimmedQuery = query.trim().toLowerCase();
  const visibleItems = useMemo(() => {
    if (!trimmedQuery) return items;
    return items.filter((item) => (
      item.name.toLowerCase().includes(trimmedQuery)
      || item.parent.toLowerCase().includes(trimmedQuery)
      || item.cwd.toLowerCase().includes(trimmedQuery)
    ));
  }, [items, trimmedQuery]);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!open || !trigger || !menu) return;
    const openingRect = trigger.getBoundingClientRect();
    const pane = trigger.closest('dialog') ? null : trigger.closest('main');
    const dismiss = () => {
      if (menu.contains(document.activeElement)) trigger.focus({ preventScroll: true });
      setOpen(false);
    };
    const update = (): void => {
      const rect = trigger.getBoundingClientRect();
      const paneRect = pane?.getBoundingClientRect();
      const top = Math.max(0, paneRect?.top ?? 0);
      const bottom = Math.min(window.innerHeight, paneRect?.bottom ?? window.innerHeight);
      if (rect.bottom <= top || rect.top >= bottom) { dismiss(); return; }
      const leftBound = MENU_EDGE_INSET;
      const rightBound = window.innerWidth - MENU_EDGE_INSET;
      const roomBelow = Math.max(0, bottom - MENU_EDGE_INSET - rect.bottom - MENU_GAP);
      const roomAbove = Math.max(0, rect.top - MENU_GAP - top - MENU_EDGE_INSET);
      menu.style.removeProperty('max-height');
      const box = menu.getBoundingClientRect();
      const showAbove = box.height > roomBelow && roomAbove > roomBelow;
      const room = showAbove ? roomAbove : roomBelow;
      if (box.height > room) menu.style.maxHeight = `${room}px`;
      menu.style.left = `${Math.max(leftBound, Math.min(rect.left, rightBound - box.width))}px`;
      menu.style.top = showAbove ? 'auto' : `${rect.bottom + MENU_GAP}px`;
      menu.style.bottom = showAbove ? `${window.innerHeight - rect.top + MENU_GAP}px` : 'auto';
    };
    const onScroll = (event: Event) => {
      if (scrollMovedAnchor(event, trigger, openingRect)) dismiss();
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(trigger);
    if (pane) observer.observe(pane);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, visibleItems.length, showSearch]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onEscapeCapture = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || isComposingKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setOpen(false);
      requestAnimationFrame(() => triggerRef.current?.focus());
    };
    document.addEventListener('keydown', onEscapeCapture, true);
    return () => document.removeEventListener('keydown', onEscapeCapture, true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      if (showSearch && searchRef.current) {
        searchRef.current.focus();
        return;
      }
      const activeOption = menuRef.current?.querySelector<HTMLButtonElement>('[data-selected="true"]:not(:disabled)');
      (activeOption ?? menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, showSearch]);

  function selectWorkspace(cwd: string): void {
    onChange(cwd);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleBrowse(): void {
    setOpen(false);
    onBrowse();
  }

  function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setOpen(true);
    }
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Tab') {
      triggerRef.current?.focus({ preventScroll: true });
      setOpen(false);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const targetIsInput = document.activeElement === searchRef.current;
    if (targetIsInput && event.key === 'Enter' && visibleItems.length > 0) {
      event.preventDefault();
      selectWorkspace(visibleItems[0].cwd);
      return;
    }
    if (targetIsInput && (event.key === 'Home' || event.key === 'End')) return;
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = menuFocusIndex(event.key, index, buttons.length);
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  const portalTarget = popoverPortalTarget(triggerRef.current);

  return (
    <div className={`workspace-choice ${value ? 'has-selection' : ''}`} title={selected?.shortPath || value || '选择本次对话的工作区'}>
      <div className="pi-select">
        <button
          ref={triggerRef}
          type="button"
          className={`pi-select-trigger ${open ? 'is-open' : ''}`}
          aria-label="新对话工作区"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen((current) => !current)}
          onKeyDown={onTriggerKeyDown}
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (next && !menuRef.current?.contains(next)) setOpen(false);
          }}
        >
          <span className="pi-select-leading" aria-hidden="true"><FolderOpen /></span>
          <span className={selected ? 'pi-select-value' : 'pi-select-placeholder'}>{selected?.name ?? '选择工作区'}</span>
          <ChevronDown className="pi-select-chevron" />
        </button>
        {open && active && createPortal(
          <PopoverSurface
            ref={menuRef}
            topLayer={portalTarget.matches('dialog, .settings-overlay')}
            id={listId}
            className="pi-select-menu workspace-choice-menu"
            role="dialog"
            aria-label="新对话工作区"
            onKeyDown={onMenuKeyDown}
            onBlurCapture={(event) => {
              const next = event.relatedTarget as Node | null;
              if (next && !menuRef.current?.contains(next) && !triggerRef.current?.contains(next)) setOpen(false);
            }}
          >
            {showSearch && (
              <label className="workspace-picker-search">
                <Search aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  aria-label="搜索工作区"
                  placeholder="搜索工作区…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            )}
            <div className="workspace-picker-list" role="listbox" aria-label="已打开的工作区">
              {visibleItems.map((item) => {
                const isSelected = item.cwd === value;
                return (
                  <button
                    key={item.cwd}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={isSelected}
                    data-selected={isSelected}
                    className={`workspace-picker-item ${isSelected ? 'is-selected' : ''}`}
                    title={item.shortPath}
                    onClick={() => selectWorkspace(item.cwd)}
                  >
                    <Folder className="workspace-picker-icon" aria-hidden="true" />
                    <span className="workspace-picker-name">{item.name}</span>
                    {item.parent && <span className="workspace-picker-parent">{item.parent}</span>}
                    <span className="workspace-picker-check" aria-hidden="true">
                      {isSelected ? <Check /> : null}
                    </span>
                  </button>
                );
              })}
              {visibleItems.length === 0 && (
                <p className="workspace-picker-empty">没有匹配的工作区</p>
              )}
            </div>
            <div className="workspace-picker-footer">
              <button
                type="button"
                className="workspace-picker-add"
                tabIndex={-1}
                onClick={handleBrowse}
              >
                <Plus aria-hidden="true" />
                <span>添加项目…</span>
              </button>
            </div>
          </PopoverSurface>,
          portalTarget,
        )}
      </div>
      {/* 只有已有选择时才显示清除按钮，避免空态下出现无意义的叉号。 */}
      {value && (
        <button
          type="button"
          className="workspace-choice-clear"
          aria-label="取消选择工作区"
          title="取消选择工作区"
          onClick={() => onChange('')}
        >
          <X />
        </button>
      )}
    </div>
  );
}
