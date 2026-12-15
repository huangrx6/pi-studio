import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  MoreHorizontal,
  Pencil,
  FileText,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { TemporaryChatSummary } from '../../types/chat-types';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { getBusyTemporaryIdsSnapshot, subscribeBusyTemporaryIds } from './temporary-chat-store';
import { InlineRename } from '../../shared/ui/InlineRename';
import { SettingsToast, useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { loadStoredTemporaryChatOrder, saveStoredTemporaryChatOrder } from '../../shared/lib/stored-ui-state';

function formatCompactTime(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return `${Math.max(1, diffSec)}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function applyHistoryOrder(history: readonly TemporaryChatSummary[], order: readonly string[]) {
  if (!order.length) return history;
  const positions = new Map(order.map((id, index) => [id, index]));
  // New records retain their recent-first placement ahead of manually sorted records.
  return [...history].sort((a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1));
}

export function TemporaryHistoryList({
  scratchpad = false,
  history,
  archivedHistory,
  activeId,
  loading,
  error,
  onRetry,
  onOpen,
  onRename,
  onArchive,
  onDelete,
}: {
  scratchpad?: boolean;
  history: readonly TemporaryChatSummary[];
  archivedHistory: readonly TemporaryChatSummary[];
  activeId: string | null;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => Promise<void>;
  onArchive: (id: string, archived: boolean) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const busyTemporaryIds = useSyncExternalStore(subscribeBusyTemporaryIds, getBusyTemporaryIdsSnapshot, getBusyTemporaryIdsSnapshot);
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [menuState, setMenuState] = useState<{ item: TemporaryChatSummary; anchor: HTMLButtonElement } | null>(null);
  const [renameTarget, setRenameTarget] = useState<TemporaryChatSummary | null>(null);
  const [undo, setUndo] = useState<TemporaryChatSummary | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 6500);
    return () => window.clearTimeout(timer);
  }, [undo]);
  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [order, setOrder] = useState(loadStoredTemporaryChatOrder);
  const [dragSource, setDragSource] = useState<{ id: string; archived: boolean } | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);

  const normalizedQuery = query.trim().toLowerCase();
  const activeRows = useMemo(() => applyHistoryOrder(history, order.active), [history, order.active]);
  const archivedRows = useMemo(() => applyHistoryOrder(archivedHistory, order.archived), [archivedHistory, order.archived]);
  const filteredActive = useMemo(
    () => (normalizedQuery
      ? activeRows.filter(item => (item.title || '临时对话').toLowerCase().includes(normalizedQuery))
      : activeRows),
    [activeRows, normalizedQuery],
  );
  const filteredArchived = useMemo(
    () => (normalizedQuery
      ? archivedRows.filter(item => (item.title || '临时对话').toLowerCase().includes(normalizedQuery))
      : archivedRows),
    [archivedRows, normalizedQuery],
  );
  const totalCount = history.length + archivedHistory.length;
  const archivedExpanded = showArchived || Boolean(normalizedQuery && filteredArchived.length > 0);
  const dragRows = dragSource?.archived ? archivedRows : activeRows;
  const dragIndex = dragSource ? dragRows.findIndex(item => item.id === dragSource.id) : -1;

  function clearDrag() {
    setDragSource(null);
    setDropId(null);
  }

  function dropOn(item: TemporaryChatSummary) {
    const targetIndex = dragRows.indexOf(item);
    const reordered = dragRows.map(row => row.id);
    reordered.splice(targetIndex, 0, ...reordered.splice(dragIndex, 1));
    const nextOrder = { ...order, [dragSource?.archived ? 'archived' : 'active']: reordered };
    setOrder(nextOrder);
    if (!saveStoredTemporaryChatOrder(nextOrder)) showToast('临时对话排序保存失败', 'error');
    clearDrag();
  }

  const renameRow = useRef<HTMLElement | null>(null);
  function finishRename() {
    setRenameTarget(null);
    requestAnimationFrame(() => renameRow.current?.querySelector<HTMLButtonElement>('.temp-history-row')?.focus({ preventScroll: true }));
  }

  function openRename(item: TemporaryChatSummary) {
    renameRow.current = menuState?.anchor.closest<HTMLElement>('.temp-history-row-shell') ?? null;
    setRenameTarget(item);
    setRenameValue(item.title || '');
    setRenameError(null);
  }

  async function submitRename() {
    if (!renameTarget || renameBusy) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError('请输入会话名称');
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await onRename(renameTarget.id, trimmed);
      finishRename();
    } catch (cause) {
      setRenameError(errorText(cause));
    } finally {
      setRenameBusy(false);
    }
  }

  async function handleArchive(item: TemporaryChatSummary, nextArchived: boolean) {
    if (mutatingId) return;
    setUndo(null);
    setMutatingId(item.id);
    try {
      await onArchive(item.id, nextArchived);
      if (nextArchived) setUndo(item);
      else showToast('已恢复草稿', 'success');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setMutatingId(null);
    }
  }

  async function handleDelete(item: TemporaryChatSummary) {
    if (mutatingId) return;
    const title = item.title || '临时对话';
    const ok = await confirmation.confirm({
      title: `删除临时对话「${title}」？`,
      description: '删除后将永久移除这段对话及其消息记录与图片，无法恢复。',
      confirmLabel: '彻底删除',
      tone: 'danger',
    });
    if (!ok) return;
    setMutatingId(item.id);
    try {
      await onDelete(item.id);
      showToast('已删除临时对话', 'success');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setMutatingId(null);
    }
  }

  function renderRow(item: TemporaryChatSummary, isArchived: boolean) {
    const label = item.title || '临时对话';
    const isActive = item.id === activeId;
    const isRunning = busyTemporaryIds.has(item.id);
    const isBusy = mutatingId === item.id;
    if (renameTarget?.id === item.id) return <div key={item.id} role="listitem" className="sidebar-row-shell">
      <InlineRename label="对话名称" value={renameValue} maxLength={120} busy={renameBusy} error={renameError}
        onChange={value => { setRenameValue(value); setRenameError(null); }}
        onSave={() => void submitRename()} onCancel={finishRename} />
    </div>;
    const isMenuOpen = menuState?.item.id === item.id;
    const isDragging = dragSource?.id === item.id;
    const canDrop = dragIndex >= 0 && dragSource?.archived === isArchived && !isDragging;
    const dropClass = canDrop && dropId === item.id
      ? (dragRows.indexOf(item) > dragIndex ? ' drop-after' : ' drop-before')
      : '';
    return (
      <div
        key={item.id}
        role="listitem"
        className={`sidebar-row-shell session-row-shell temp-history-row-shell${isMenuOpen ? ' is-menu-open' : ''}`}
        onDragOver={(event) => {
          if (!canDrop) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setDropId(item.id);
        }}
        onDragLeave={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && event.currentTarget.contains(next)) return;
          setDropId(current => current === item.id ? null : current);
        }}
        onDrop={(event) => {
          if (!canDrop) return;
          event.preventDefault();
          dropOn(item);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          const moreBtn = event.currentTarget.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
          if (moreBtn) setMenuState({ item, anchor: moreBtn });
        }}
      >
        <button
          type="button"
          className={`session-row temp-history-row${isActive ? ' is-active' : ''}${isRunning ? ' is-running' : ''}${isArchived ? ' is-archived' : ''}${isDragging ? ' is-dragging' : ''}${dropClass}`}
          aria-current={isActive ? 'page' : undefined}
          title={label}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('application/x-pi-studio-temporary-chat', item.id);
            setDragSource({ id: item.id, archived: isArchived });
          }}
          onDragEnd={clearDrag}
          onClick={() => onOpen(item.id)}
        >
          {scratchpad && <FileText className="scratch-history-icon" aria-hidden="true" />}
          <span className="session-title">{label}</span>
          {isRunning ? (
            <span className="session-meta">
              <span className="session-running" role="status" aria-label="临时对话正在运行" title="临时对话正在运行">
                <LiveIndicatorGlyph />
              </span>
            </span>
          ) : item.updatedAt > 0 && (
            <span className="session-meta">
              <span className="session-time">{formatCompactTime(item.updatedAt)}</span>
            </span>
          )}
        </button>
        <div className={`sidebar-row-actions${isMenuOpen ? ' is-open' : ''}`}>
          <button
            type="button"
            className="icon-button"
            disabled={isBusy}
            title={isArchived ? '取消归档' : '归档'}
            aria-label={`${isArchived ? '取消归档' : '归档'} ${label}`}
            onClick={(event) => {
              event.stopPropagation();
              void handleArchive(item, !isArchived);
            }}
          >
            {isArchived ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={isBusy}
            title="更多操作"
            aria-label={`${label} 更多操作`}
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            onClick={(event) => {
              event.stopPropagation();
              setMenuState(isMenuOpen ? null : { item, anchor: event.currentTarget });
            }}
          >
            <MoreHorizontal aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  const menuActions: MenuAction[] = menuState
    ? [
        {
          label: '重命名',
          icon: Pencil,
          run: () => openRename(menuState.item),
        },
        {
          label: menuState.item.archived ? '取消归档' : '归档',
          icon: menuState.item.archived ? ArchiveRestore : Archive,
          run: () => void handleArchive(menuState.item, !menuState.item.archived),
        },
        {
          label: '删除',
          icon: Trash2,
          destructive: true,
          dividerBefore: true,
          run: () => void handleDelete(menuState.item),
        },
      ]
    : [];

  return (
    <div className="sidebar-context-scroll temp-history-container">
      {!scratchpad && totalCount > 0 && (
        <div className="temp-history-search">
          <Search aria-hidden="true" />
          <input
            type="search"
            aria-label="筛选临时对话"
            placeholder="筛选记录…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="temp-history-search-clear"
              aria-label="清空筛选"
              onClick={() => setQuery('')}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <h3 className="sidebar-group-title">
        {scratchpad ? '最近草稿' : '对话记录'}
        {!scratchpad && history.length > 0 && <span className="temp-history-count">{history.length}</span>}
      </h3>

      {loading && !totalCount && (
        <LoadingState className="sidebar-list-notice">正在读取记录…</LoadingState>
      )}
      {error ? (
        <div className="sidebar-list-notice" role="alert">
          {error}
          {onRetry && <button type="button" onClick={onRetry}>重试</button>}
        </div>
      ) : !loading && !filteredActive.length && !filteredArchived.length ? (
        <div className="temp-history-empty" role="status">
          <strong>
            {normalizedQuery ? '没有匹配的记录' : scratchpad ? '暂无草稿' : '暂无临时对话'}
          </strong>
          <p>
            {normalizedQuery
              ? '换个关键词试试'
              : scratchpad
                ? '发出消息后会自动保存在这里'
                : '开始对话后记录会显示在这里'}
          </p>
        </div>
      ) : (
        <>
          {filteredActive.length > 0 ? (
            <div className="temp-history-group" role="list" aria-label="临时对话记录">
              {filteredActive.map((item) => renderRow(item, false))}
            </div>
          ) : (
            !loading && !normalizedQuery && archivedHistory.length > 0 && (
              <p className="sidebar-list-notice">当前记录均已归档</p>
            )
          )}

          {filteredArchived.length > 0 && (
            <section className="temp-archived-section" aria-label="已归档临时对话">
              <button
                type="button"
                className="temp-archived-toggle"
                aria-expanded={archivedExpanded}
                onClick={() => setShowArchived((prev) => !prev)}
              >
                <ChevronRight className={archivedExpanded ? 'is-open' : undefined} aria-hidden="true" />
                <span>已归档</span>
                <span className="temp-history-count">{filteredArchived.length}</span>
              </button>
              {archivedExpanded && (
                <div className="temp-history-group is-archived-group" role="list">
                  {filteredArchived.map((item) => renderRow(item, true))}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {menuState && (
        <ActionMenu
          anchor={menuState.anchor}
          items={menuActions}
          placement="below"
          align="end"
          onClose={() => setMenuState(null)}
        />
      )}

      {undo && archivedHistory.some(item => item.id === undo.id) && (
        <SettingsToast tone="success" message="已归档草稿">
          <button type="button" disabled={!!mutatingId} onClick={() => void handleArchive(undo, false)}>撤销归档</button>
        </SettingsToast>
      )}
      {confirmation.dialog}
    </div>
  );
}
