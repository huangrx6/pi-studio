import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  MessageSquare,
  Plus,
  TerminalSquare,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { tabCloseActions } from '../../shared/lib/tab-close-actions';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { ScrollableTabList } from '../../shared/ui/ScrollableTabList';
import type { TeamRoom, TeamRoomViewMode, TeamWallRoomBadge } from '../../types/team';

export function TeamRoomTabs({
  projectName,
  rooms,
  openRoomIds,
  activeRoom,
  viewMode,
  badges,
  unreadRoomIds,
  documentTabs,
  gitControls,
  onSelectRoom,
  onCloseRooms,
  onReorderRoom,
  onOpenExistingRoom,
  onCreateRoom,
  onChangeViewMode,
  onManageMembers,
}: {
  projectName: string;
  rooms: TeamRoom[];
  openRoomIds: string[];
  activeRoom: TeamRoom;
  viewMode: TeamRoomViewMode;
  badges: Record<string, TeamWallRoomBadge>;
  unreadRoomIds: Set<string>;
  documentTabs?: ReactNode;
  gitControls?: ReactNode;
  onSelectRoom: (roomId: string) => void;
  onCloseRooms: (roomIds: string[], keepId?: string) => void;
  onReorderRoom: (fromId: string, toId: string) => void;
  onOpenExistingRoom: (roomId: string) => void;
  onCreateRoom: () => void;
  onChangeViewMode: (mode: TeamRoomViewMode) => void;
  onManageMembers: (roomId?: string) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menu, setMenu] = useState<{ tabId: string; anchor: HTMLElement; point?: { x: number; y: number } }>();
  const pickerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef('');
  const menuId = useId();

  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const openRooms = openRoomIds
    .map((id) => roomById.get(id))
    .filter((r): r is TeamRoom => Boolean(r));
  const closedRooms = rooms.filter((r) => !openRoomIds.includes(r.id));
  const activeBadge = badges[activeRoom.id];
  const memberCount = activeRoom.botIds.length;
  const membersLabel = memberCount ? `管理频道 Bots（${memberCount} 位）` : '邀请 Bot';
  const MemberIcon = memberCount ? Users : UserPlus;

  useEffect(() => {
    setMenu(undefined);
  }, [activeRoom.id, openRooms.length]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setPickerOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPickerOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pickerOpen]);

  const menuActions: MenuAction[] = menu
    ? [
        {
          id: 'manage-bots',
          label: '管理频道 Bots',
          run: () => onManageMembers(menu.tabId),
        },
        {
          id: 'create-room',
          label: '新建项目群聊…',
          run: () => onCreateRoom(),
        },
        ...tabCloseActions(openRooms, menu.tabId, onCloseRooms),
      ]
    : [];

  return (
    <div
      className="tm-room-tabs-bar"
      role="region"
      aria-label={`${projectName} 群聊页签与视图切换`}
      onContextMenu={(event) => {
        if (documentTabs) return;
        const slot = (event.target as Element).closest<HTMLElement>('[data-tab-id]');
        if (!slot?.dataset.tabId) return;
        event.preventDefault();
        setPickerOpen(false);
        setMenu({
          tabId: slot.dataset.tabId,
          anchor: slot,
          point: { x: event.clientX, y: event.clientY },
        });
      }}
    >
      <div className="tm-room-tab-region">
        {documentTabs ? (
          documentTabs
        ) : (
          <>
        <ScrollableTabList
          className="tm-room-tabs-strip"
          activeId={activeRoom.id}
          label="已打开的群聊页签"
          onKeyDown={(event) => {
            const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
            const current = (event.target as Element).closest<HTMLElement>('[role="tab"]');
            const index = current ? tabs.indexOf(current) : -1;
            if (index < 0) return;
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              const tabId = current?.dataset.tabId;
              if (!tabId) return;
              event.preventDefault();
              setMenu({ tabId, anchor: current });
              return;
            }
            const next =
              event.key === 'ArrowRight'
                ? (index + 1) % tabs.length
                : event.key === 'ArrowLeft'
                  ? (index + tabs.length - 1) % tabs.length
                  : event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? tabs.length - 1
                      : -1;
            if (next >= 0) {
              event.preventDefault();
              tabs[next].focus();
              tabs[next].click();
            }
          }}
        >
          {openRooms.map((room) => {
            const isActive = room.id === activeRoom.id;
            const badge = badges[room.id];
            const hasAwaiting = (badge?.awaitingCount ?? 0) > 0;
            const hasRunning = (badge?.runningCount ?? 0) > 0;
            const hasHibernated = !hasRunning && (badge?.hibernatedCount ?? 0) > 0;
            const hasUnread = !isActive && unreadRoomIds.has(room.id);

            return (
              <div
                key={room.id}
                role="tab"
                data-tab-id={room.id}
                data-current-tab={isActive || undefined}
                aria-selected={isActive}
                aria-keyshortcuts="Shift+F10"
                tabIndex={isActive ? 0 : -1}
                className={`tm-room-tab${isActive ? ' is-active' : ''}${hasAwaiting ? ' is-awaiting' : ''}`}
                title={`${room.name}${hasAwaiting ? ' · 有 CLI 等待确认' : hasRunning ? ` · ${badge?.runningCount} 个 CLI 运行中` : ''}`}
                draggable
                onDragStart={(event) => {
                  dragRef.current = room.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', room.name);
                }}
                onDragEnd={() => {
                  dragRef.current = '';
                }}
                onDragOver={(event) => {
                  if (dragRef.current) event.preventDefault();
                }}
                onDrop={(event) => {
                  if (dragRef.current) {
                    event.preventDefault();
                    onReorderRoom(dragRef.current, room.id);
                    dragRef.current = '';
                  }
                }}
                onMouseDown={(event) => {
                  if (event.button === 1) event.preventDefault();
                }}
                onClick={() => onSelectRoom(room.id)}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    onCloseRooms([room.id]);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelectRoom(room.id);
                  }
                }}
              >
                <Users size={13} className="tm-room-tab-icon" aria-hidden="true" />
                <span className="tm-room-tab-name">{room.name}</span>
                {hasAwaiting ? (
                  <span className="tm-room-tab-dot is-awaiting" aria-label="等待确认" />
                ) : hasRunning ? (
                  <span className="tm-room-tab-dot is-running" aria-label="运行中" />
                ) : hasUnread ? (
                  <span className="tm-room-tab-dot is-unread" aria-label="未读消息" />
                ) : hasHibernated ? (
                  <span className="tm-room-tab-dot is-hibernated" aria-label="已休眠" />
                ) : null}
                <button
                  type="button"
                  className="tm-room-tab-close"
                  aria-label={`关闭页签 ${room.name}`}
                  title="关闭标签页（不终止后台任务）"
                  onClick={(event) => {
                    event.stopPropagation();
                    onCloseRooms([room.id]);
                  }}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </ScrollableTabList>

        <div className="tm-room-tab-add-wrap" ref={pickerRef}>
          <button
            type="button"
            className="tm-room-tab-add"
            aria-label={closedRooms.length > 0 ? '打开或新建群聊页签' : '新建项目群聊'}
            title={closedRooms.length > 0 ? '打开已有群聊或新建群聊' : '新建项目群聊'}
            onClick={() => {
              if (closedRooms.length > 0) {
                setPickerOpen((prev) => !prev);
              } else {
                onCreateRoom();
              }
            }}
          >
            <Plus size={14} aria-hidden="true" />
          </button>

          {pickerOpen && (
            <div className="tm-room-tab-popover" role="menu">
              <div className="tm-room-tab-popover-label">打开其他群聊</div>
              {closedRooms.map((room) => {
                const badge = badges[room.id];
                return (
                  <button
                    key={room.id}
                    type="button"
                    role="menuitem"
                    className="tm-room-tab-popover-item"
                    onClick={() => {
                      setPickerOpen(false);
                      onOpenExistingRoom(room.id);
                    }}
                  >
                    <Users size={13} aria-hidden="true" />
                    <span className="tm-room-tab-popover-name">{room.name}</span>
                    {(badge?.awaitingCount ?? 0) > 0 && (
                      <span className="tm-room-tab-dot is-awaiting" />
                    )}
                    {(badge?.awaitingCount ?? 0) === 0 && (badge?.runningCount ?? 0) > 0 && (
                      <span className="tm-room-tab-dot is-running" />
                    )}
                  </button>
                );
              })}
              <div className="tm-room-tab-popover-sep" />
              <button
                type="button"
                role="menuitem"
                className="tm-room-tab-popover-item is-create"
                onClick={() => {
                  setPickerOpen(false);
                  onCreateRoom();
                }}
              >
                <Plus size={13} aria-hidden="true" />
                <span>新建项目群聊…</span>
              </button>
            </div>
          )}
        </div>
          </>
        )}
      </div>

      <div className="tm-room-header-tools">
        {gitControls}
        <div className="tm-room-actions" role="group" aria-label="协作操作">
          <button
            type="button"
            className={`tm-room-action${viewMode !== 'chat' ? ' is-active' : ''}`}
            aria-label={viewMode === 'chat' ? '切换到终端模式' : '返回群聊模式'}
            aria-pressed={viewMode !== 'chat'}
            title={viewMode === 'chat' ? '切换到终端模式' : '返回群聊模式'}
            onClick={() => onChangeViewMode(viewMode === 'chat' ? 'cli-wall' : 'chat')}
          >
            {viewMode === 'chat' ? <TerminalSquare size={15} aria-hidden="true" /> : <MessageSquare size={15} aria-hidden="true" />}
            {(activeBadge?.awaitingCount ?? 0) > 0 ? (
              <span className="tm-room-mode-count is-awaiting" title="等待输入">{activeBadge?.awaitingCount}</span>
            ) : (activeBadge?.runningCount ?? 0) > 0 ? (
              <span className="tm-room-mode-count is-running" title="运行中">{activeBadge?.runningCount}</span>
            ) : null}
          </button>
          <button
            type="button"
            className={`tm-room-action${memberCount ? '' : ' is-invite'}`}
            aria-label={membersLabel}
            title={membersLabel}
            onClick={() => onManageMembers(activeRoom.id)}
          >
            <MemberIcon size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {menu && (
        <ActionMenu
          id={menuId}
          className="tab-close-menu"
          label="群聊标签页操作"
          anchor={menu.anchor}
          {...(menu.point ?? { placement: 'below' as const })}
          items={menuActions}
          onClose={() => setMenu(undefined)}
        />
      )}
    </div>
  );
}
