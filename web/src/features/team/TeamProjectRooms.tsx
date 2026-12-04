import { lazy, Suspense, useRef, useState, type CSSProperties } from 'react';
import { Columns3, Plus } from 'lucide-react';
import { WelcomeBackdrop } from '../../shared/ui/WelcomeBackdrop';
import { WelcomeHero } from '../../shared/ui/WelcomeHero';
import { LoadingState } from '../../shared/ui/LoadingState';
import type { TeamBot, TeamRoom, TeamRoomViewMode } from '../../types/team';
import { TeamRoomView } from './TeamRoomView';
import { useTeamRoomMessages } from './useTeamRoomMessages';
import './styles/team-project-rooms.css';

const TeamCliWallView = lazy(() => import('./TeamCliWallView').then(({ TeamCliWallView }) => ({ default: TeamCliWallView })));

type Props = {
  projectCwd: string;
  projectName: string;
  rooms: TeamRoom[];
  bots: TeamBot[];
  roomId?: string;
  viewMode?: TeamRoomViewMode;
  onOpenBoard?: () => void;
  onCreateRoom: () => void;
  onManageMembers: (room: TeamRoom) => void;
  onOpenTask?: (cwd: string, taskId: string, openWorkbench?: boolean) => void;
  onChangeViewMode: (mode: TeamRoomViewMode) => void;
};

export function TeamProjectRooms({
  projectCwd,
  projectName,
  rooms,
  bots,
  roomId,
  viewMode = 'chat',
  onOpenBoard,
  onCreateRoom,
  onManageMembers,
  onOpenTask,
  onChangeViewMode,
}: Props) {
  const room = rooms.find((item) => item.id === roomId) || rooms[0];

  if (rooms.length === 0) {
    return (
      <div className="tr-no-rooms">
        <WelcomeBackdrop variant="conversation" />
        <div className="tr-no-rooms-inner">
          <WelcomeHero
            badge={`项目群聊 · ${projectName}`}
            title="暂无群聊"
            subtitle="创建一个项目群聊频道，邀请官方 CLI 成员讨论方案、拆解依赖图并一键转为看板任务。"
            headingLevel={2}
          />
          <div className="tr-no-rooms-actions">
            <button type="button" className="primary-button" onClick={onCreateRoom}>
              <Plus size={14} aria-hidden="true" />
              新建群聊
            </button>
            {onOpenBoard && (
              <button type="button" className="secondary-button" onClick={onOpenBoard}>
                <Columns3 size={14} aria-hidden="true" />
                协作看板
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!room) return null;

  return (
    <TeamRoomDetail
      key={room.id}
      {...{ room, bots, projectCwd, projectName, viewMode, onManageMembers, onOpenTask, onChangeViewMode }}
    />
  );
}

function TeamRoomDetail({
  room, bots, projectCwd, projectName, viewMode, onManageMembers, onOpenTask, onChangeViewMode,
}: Pick<Props, 'bots' | 'projectCwd' | 'projectName' | 'onManageMembers' | 'onOpenTask' | 'onChangeViewMode'> & {
  room: TeamRoom;
  viewMode: TeamRoomViewMode;
}) {
  const activity = useTeamRoomMessages(room.id, projectCwd);
  const layoutRef = useRef<HTMLDivElement>(null);
  const dragOffset = useRef<number | null>(null);
  const draggedWidth = useRef<number | null>(null);
  const [chatWidth, setChatWidth] = useState(52);
  const clampSplit = (value: number) => Math.max(38, Math.min(65, Math.round(value * 10) / 10));
  const setSplit = (value: number) => setChatWidth(clampSplit(value));
  const split = viewMode === 'split';
  const showChat = viewMode !== 'cli-wall';
  const resize = (clientX: number) => {
    const layout = layoutRef.current;
    const bounds = layout?.getBoundingClientRect();
    if (!layout || !bounds?.width || dragOffset.current === null) return;
    const width = clampSplit((clientX - bounds.left - dragOffset.current) * 100 / bounds.width);
    draggedWidth.current = width;
    layout.style.setProperty('--tr-chat-drag-width', `${width}%`);
  };
  const finishResize = () => {
    if (draggedWidth.current !== null) setSplit(draggedWidth.current);
    dragOffset.current = null;
    draggedWidth.current = null;
    layoutRef.current?.style.removeProperty('--tr-chat-drag-width');
  };

  return (
    <section className="tr-room-body" aria-label={room.name}>
      <div ref={layoutRef} className={`tr-room-layout${split ? ' is-split' : ''}`}
        style={split ? { '--tr-chat-width': `${chatWidth}%` } as CSSProperties : undefined}>
        <div className="tr-room-chat" hidden={!showChat}>
          <TeamRoomView
            room={room}
            bots={bots}
            projectCwd={projectCwd}
            visible={showChat}
            activity={activity}
            onManageMembers={onManageMembers}
            onOpenTask={onOpenTask}
          />
        </div>
        {split && (
          <div className="workspace-splitter tr-room-divider" role="separator" aria-label="调整群聊与终端宽度"
            aria-orientation="vertical" aria-valuemin={38} aria-valuemax={65} aria-valuenow={chatWidth}
            aria-valuetext={`群聊占 ${chatWidth}%`} tabIndex={0}
            onPointerDown={(event) => {
              if (event.button !== 0 || dragOffset.current !== null) return;
              event.preventDefault();
              dragOffset.current = event.clientX - event.currentTarget.getBoundingClientRect().left;
              event.currentTarget.setPointerCapture(event.pointerId);
              event.currentTarget.classList.add('is-resizing');
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.clientX);
            }}
            onLostPointerCapture={(event) => {
              event.currentTarget.classList.remove('is-resizing');
              finishResize();
            }}
            onDoubleClick={() => setSplit(52)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') setSplit(chatWidth - 4);
              else if (event.key === 'ArrowRight') setSplit(chatWidth + 4);
              else if (event.key === 'Home') setSplit(38);
              else if (event.key === 'End') setSplit(65);
              else return;
              event.preventDefault();
            }} />
        )}
        {viewMode !== 'chat' && (
          <div className="tr-room-terminal">
            <Suspense fallback={<LoadingState variant="section">正在加载成员终端…</LoadingState>}>
              <TeamCliWallView
                projectCwd={projectCwd}
                projectName={projectName}
                room={room}
                bots={bots}
                compact={split}
                roomMessages={activity.messages}
                onExpandWall={() => onChangeViewMode('cli-wall')}
                onManageMembers={() => onManageMembers(room)}
                onOpenTask={onOpenTask ? (taskId) => onOpenTask(projectCwd, taskId, true) : undefined}
              />
            </Suspense>
          </div>
        )}
      </div>
    </section>
  );
}
