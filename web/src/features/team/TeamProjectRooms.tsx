import { lazy, Suspense } from 'react';
import { Plus } from 'lucide-react';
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
            subtitle="创建一个项目群聊频道，邀请 Team Bots 讨论方案、拆解任务并在隔离 Worktree 中并行开发。"
            headingLevel={2}
          />
          <div className="tr-no-rooms-actions">
            <button type="button" className="primary-button" onClick={onCreateRoom}>
              <Plus size={14} aria-hidden="true" />
              新建群聊
            </button>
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
  const showTerminal = viewMode !== 'chat';
  const showChat = !showTerminal;

  return (
    <section className="tr-room-body" aria-label={room.name}>
      <div className="tr-room-layout">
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
        {showTerminal && (
          <div className="tr-room-terminal">
            <Suspense fallback={<LoadingState variant="section">正在加载成员终端…</LoadingState>}>
              <TeamCliWallView
                projectCwd={projectCwd}
                projectName={projectName}
                room={room}
                bots={bots}
                compact={false}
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
