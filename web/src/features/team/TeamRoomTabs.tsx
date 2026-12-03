import { useEffect, useRef, useState } from 'react';
import {
  MessagesSquare,
  Plus,
  TerminalSquare,
  Users,
  X,
} from 'lucide-react';
import type { TeamRoom, TeamRoomViewMode, TeamWallRoomBadge } from '../../types/team';

export function TeamRoomTabs({
  projectName,
  rooms,
  openRoomIds,
  activeRoomId,
  viewMode,
  badges,
  unreadRoomIds,
  onSelectRoom,
  onCloseRoom,
  onOpenExistingRoom,
  onCreateRoom,
  onChangeViewMode,
}: {
  projectName: string;
  rooms: TeamRoom[];
  openRoomIds: string[];
  activeRoomId?: string;
  viewMode: TeamRoomViewMode;
  badges: Record<string, TeamWallRoomBadge>;
  unreadRoomIds: Set<string>;
  onSelectRoom: (roomId: string) => void;
  onCloseRoom: (roomId: string) => void;
  onOpenExistingRoom: (roomId: string) => void;
  onCreateRoom: () => void;
  onChangeViewMode: (mode: TeamRoomViewMode) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const openRooms = openRoomIds
    .map((id) => roomById.get(id))
    .filter((r): r is TeamRoom => Boolean(r));
  const closedRooms = rooms.filter((r) => !openRoomIds.includes(r.id));
  const activeBadge = activeRoomId ? badges[activeRoomId] : undefined;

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

  return (
    <div className="tm-room-tabs-bar" role="region" aria-label={`${projectName} 群聊页签与视图切换`}>
      <div className="tm-room-tabs-strip" role="tablist" aria-label="已打开的群聊页签">
        {openRooms.map((room) => {
          const isActive = room.id === activeRoomId;
          const badge = badges[room.id];
          const hasAwaiting = (badge?.awaitingCount ?? 0) > 0;
          const hasRunning = (badge?.runningCount ?? 0) > 0;
          const hasHibernated = !hasRunning && (badge?.hibernatedCount ?? 0) > 0;
          const hasUnread = !isActive && unreadRoomIds.has(room.id);

          return (
            <div
              key={room.id}
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              className={`tm-room-tab${isActive ? ' is-active' : ''}${hasAwaiting ? ' is-awaiting' : ''}`}
              title={`${room.name}${hasAwaiting ? ' · 有 CLI 等待确认' : hasRunning ? ` · ${badge?.runningCount} 个 CLI 运行中` : ''}`}
              onClick={() => onSelectRoom(room.id)}
              onAuxClick={(event) => {
                if (event.button === 1 && openRooms.length > 1) {
                  event.preventDefault();
                  onCloseRoom(room.id);
                }
              }}
              onKeyDown={(event) => {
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
              {openRooms.length > 1 && (
                <button
                  type="button"
                  className="tm-room-tab-close"
                  aria-label={`关闭页签 ${room.name}（后台进程保持运行）`}
                  title="关闭页签（不终止后台终端）"
                  onClick={(event) => {
                    event.stopPropagation();
                    onCloseRoom(room.id);
                  }}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}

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
      </div>

      {activeRoomId && (
        <div className="tm-room-mode-switch" role="tablist" aria-label="群聊视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'chat'}
            className={`tm-room-mode-btn${viewMode === 'chat' ? ' is-active' : ''}`}
            onClick={() => onChangeViewMode('chat')}
          >
            <MessagesSquare size={13} aria-hidden="true" />
            <span>群聊模式</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'cli-wall'}
            className={`tm-room-mode-btn${viewMode === 'cli-wall' ? ' is-active' : ''}`}
            onClick={() => onChangeViewMode('cli-wall')}
          >
            <TerminalSquare size={13} aria-hidden="true" />
            <span>CLI 终端墙</span>
            {(activeBadge?.awaitingCount ?? 0) > 0 ? (
              <span className="tm-room-mode-count is-awaiting">{activeBadge?.awaitingCount}</span>
            ) : (activeBadge?.runningCount ?? 0) > 0 ? (
              <span className="tm-room-mode-count is-running">{activeBadge?.runningCount}</span>
            ) : null}
          </button>
        </div>
      )}
    </div>
  );
}
