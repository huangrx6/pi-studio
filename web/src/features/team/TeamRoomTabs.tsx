import { useEffect, useRef, useState } from 'react';
import {
  Columns2,
  Columns3,
  FolderOpen,
  MessagesSquare,
  Plus,
  TerminalSquare,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { TeamRoom, TeamRoomViewMode, TeamWallRoomBadge } from '../../types/team';

const roomViews = [
  { id: 'chat', label: '群聊', icon: MessagesSquare },
  { id: 'split', label: '群聊 + 终端', icon: Columns2 },
  { id: 'cli-wall', label: '终端墙', icon: TerminalSquare },
] as const;

export function TeamRoomTabs({
  projectName,
  rooms,
  openRoomIds,
  activeRoom,
  viewMode,
  badges,
  unreadRoomIds,
  onSelectRoom,
  onCloseRoom,
  onOpenExistingRoom,
  onCreateRoom,
  onChangeViewMode,
  onManageMembers,
  onOpenBoard,
}: {
  projectName: string;
  rooms: TeamRoom[];
  openRoomIds: string[];
  activeRoom: TeamRoom;
  viewMode: TeamRoomViewMode;
  badges: Record<string, TeamWallRoomBadge>;
  unreadRoomIds: Set<string>;
  onSelectRoom: (roomId: string) => void;
  onCloseRoom: (roomId: string) => void;
  onOpenExistingRoom: (roomId: string) => void;
  onCreateRoom: () => void;
  onChangeViewMode: (mode: TeamRoomViewMode) => void;
  onManageMembers: () => void;
  onOpenBoard: () => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const openRooms = openRoomIds
    .map((id) => roomById.get(id))
    .filter((r): r is TeamRoom => Boolean(r));
  const closedRooms = rooms.filter((r) => !openRoomIds.includes(r.id));
  const activeBadge = badges[activeRoom.id];
  const memberCount = activeRoom.botIds.length;
  const membersLabel = memberCount ? `管理群聊成员（${memberCount} 位）` : '邀请成员';
  const MemberIcon = memberCount ? Users : UserPlus;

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
      <div className="tm-room-project" title={projectName}>
        <FolderOpen size={14} aria-hidden="true" />
        <span>{projectName}</span>
      </div>
      <div className="tm-room-tab-region">
        <div className="tm-room-tabs-strip" role="tablist" aria-label="已打开的群聊页签">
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
        </div>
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

      <div className="tm-room-header-tools">
        <div className="tm-room-mode-switch" role="group" aria-label="群聊视图">
          {roomViews.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-pressed={viewMode === id}
              title={label}
              className={`tm-room-mode-btn${viewMode === id ? ' is-active' : ''}`}
              onClick={() => onChangeViewMode(id)}
            >
              <Icon size={13} aria-hidden="true" />
              <span className="tm-room-mode-label">{label}</span>
              {id === 'cli-wall' && ((activeBadge?.awaitingCount ?? 0) > 0 ? (
                <span className="tm-room-mode-count is-awaiting" title="等待输入">{activeBadge?.awaitingCount}</span>
              ) : (activeBadge?.runningCount ?? 0) > 0 ? (
                <span className="tm-room-mode-count is-running" title="运行中">{activeBadge?.runningCount}</span>
              ) : null)}
            </button>
          ))}
        </div>
        <div className="tm-room-actions" role="group" aria-label="群聊操作">
          <button type="button" className={`tm-room-action${memberCount ? '' : ' is-invite'}`}
            aria-label={membersLabel} title={membersLabel} onClick={onManageMembers}>
            <MemberIcon size={15} aria-hidden="true" />
            <span className={memberCount ? 'tm-room-member-count' : 'tm-room-action-label'}>{memberCount || '邀请成员'}</span>
          </button>
          <button type="button" className="tm-room-action"
            aria-label="打开项目看板" title="打开项目看板" onClick={onOpenBoard}>
            <Columns3 size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
