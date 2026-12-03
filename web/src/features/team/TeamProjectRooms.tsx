import { useId } from 'react';
import { Columns3, Plus } from 'lucide-react';
import { WelcomeBackdrop } from '../../shared/ui/WelcomeBackdrop';
import { WelcomeHero } from '../../shared/ui/WelcomeHero';
import type { TeamBot, TeamRoom, TeamRoomViewMode } from '../../types/team';
import { TeamCliWallView } from './TeamCliWallView';
import { TeamRoomView } from './TeamRoomView';
import './styles/team-project-rooms.css';

type Props = {
  projectCwd: string;
  projectName: string;
  rooms: TeamRoom[];
  bots: TeamBot[];
  roomId?: string;
  viewMode?: TeamRoomViewMode;
  onOpenRoom: (id: string) => void;
  onOpenBoard?: () => void;
  onCreateRoom: () => void;
  onManageMembers: (room: TeamRoom) => void;
  onOpenTask?: (cwd: string, taskId: string, openWorkbench?: boolean) => void;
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
}: Props) {
  const detailId = useId();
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
    <section id={detailId} className="tr-room-body" aria-label={room.name}>
      {viewMode === 'cli-wall' ? (
        <TeamCliWallView
          key={room.id}
          projectName={projectName}
          room={room}
          bots={bots}
          onManageMembers={() => onManageMembers(room)}
          onOpenTask={onOpenTask ? (taskId) => onOpenTask(projectCwd, taskId, true) : undefined}
        />
      ) : (
        <TeamRoomView
          key={room.id}
          projectCwd={projectCwd}
          projectName={projectName}
          room={room}
          bots={bots}
          onManageMembers={onManageMembers}
          onOpenBoard={onOpenBoard}
          onOpenTask={onOpenTask}
        />
      )}
    </section>
  );
}
