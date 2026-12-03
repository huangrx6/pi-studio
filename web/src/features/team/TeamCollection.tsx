import { useEffect, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import type { TeamBot, TeamProjectState, TeamRoom, TeamRoomViewMode } from '../../types/team';
import { TeamBotAvatar } from './TeamBotAvatar';
import { TeamEngineBadge } from './TeamEngineBadge';
import { TeamProjectRooms } from './TeamProjectRooms';

type TeamEditor = { kind: 'room' } | { kind: 'members'; room: TeamRoom };

function TeamEditDialog({ editor, bots, onSave, onClose }: {
  editor: TeamEditor;
  bots: TeamBot[];
  onSave: (name: string, botIds: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [botIds, setBotIds] = useState(editor.kind === 'members' ? editor.room.botIds : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const members = editor.kind === 'members';
  const title = members ? '管理群聊成员' : '新建群聊';
  return (
    <SettingsDialog
      title={title}
      description={members ? `选择加入「${editor.room.name}」的 AI 成员，加入后即可在群聊中使用 @成员 与 /plan 协作。` : '创建一个新的项目群聊频道，用于 @成员讨论、/plan 编排与协作交付。'}
      action={members ? '保存成员' : '创建群聊'}
      busy={busy}
      loading={false}
      error={error}
      unavailable={members ? !bots.length : !name.trim()}
      onClose={onClose}
      onSubmit={async (dismiss) => {
        setBusy(true);
        setError(null);
        try {
          await onSave(name.trim(), botIds);
          await dismiss(onClose);
        } catch (cause) {
          setBusy(false);
          setError(errorText(cause));
        }
      }}
    >
      {members ? (
        <div className="team-member-options">
          {bots.length ? (
            bots.map((bot) => (
              <label key={bot.id}>
                <input
                  type="checkbox"
                  checked={botIds.includes(bot.id)}
                  onChange={(event) =>
                    setBotIds(event.target.checked ? [...botIds, bot.id] : botIds.filter((id) => id !== bot.id))
                  }
                />
                <TeamBotAvatar id={bot.avatarId} />
                <span>{bot.name}</span>
                <TeamEngineBadge
                  engineId={bot.engineId}
                  engineModel={bot.engineId && bot.engineId !== 'pi-studio' ? bot.engineModel : bot.model}
                />
              </label>
            ))
          ) : (
            <p>还没有可邀请的 AI 成员。请先在「AI 成员」中新建成员。</p>
          )}
        </div>
      ) : (
        <div className="team-bot-form">
          <label className="settings-field">
            <span>群聊名称</span>
            <input
              autoFocus
              required
              value={name}
              maxLength={100}
              placeholder="例如：核心研发频道"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        </div>
      )}
    </SettingsDialog>
  );
}

export function TeamCollection({
  project,
  roomId,
  viewMode = 'chat',
  createRoomToken,
  onOpenRoom,
  onOpenBoard,
  onOpenTask,
  onRoomsSync,
  onDefaultViewModeSync,
}: {
  project: { cwd: string; name: string };
  roomId?: string;
  viewMode?: TeamRoomViewMode;
  createRoomToken?: number;
  onOpenRoom: (id?: string) => void;
  onOpenBoard?: () => void;
  onOpenTask?: (cwd: string, taskId: string, openWorkbench?: boolean) => void;
  onRoomsSync?: (rooms: TeamRoom[]) => void;
  onDefaultViewModeSync?: (mode: TeamRoomViewMode) => void;
}) {
  const [state, setState] = useState<TeamProjectState | null>(null);
  const [editor, setEditor] = useState<TeamEditor | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const cwd = project.cwd;

  useEffect(() => {
    if (createRoomToken) {
      setEditor({ kind: 'room' });
    }
  }, [createRoomToken]);

  useEffect(() => {
    let active = true;
    let reloadTimer: ReturnType<typeof setTimeout> | undefined;

    async function load(silent = false) {
      try {
        const overview = typeof window.piApi.teamOverview === 'function'
          ? await window.piApi.teamOverview(cwd)
          : null;
        const result = overview
          ? { bots: overview.bots, rooms: overview.rooms }
          : await window.piApi.teamProject(cwd);
        if (active) {
          setState(result);
          if (overview?.settings?.defaultRoomViewMode) {
            onDefaultViewModeSync?.(overview.settings.defaultRoomViewMode);
          }
        }
      } catch (cause) {
        if (active && !silent) setError(errorText(cause));
      }
    }

    function scheduleSilentReload() {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        void load(true);
      }, 60);
    }

    void load(false);

    const unsubTeam = typeof window.piApi.onTeamStateChanged === 'function'
      ? window.piApi.onTeamStateChanged((event) => {
          if (event?.kind === 'bot' || event?.kind === 'squad') {
            scheduleSilentReload();
            return;
          }
          if (event?.kind === 'room' && event.meta && (!event.workspace || event.workspace === cwd)) {
            if (event.deleted && event.id) {
              setState((current) => current && {
                ...current,
                rooms: current.rooms.filter((item) => item.id !== event.id),
              });
            }
            scheduleSilentReload();
          }
        })
      : undefined;

    const unsubList = typeof window.piApi.onConversationListChanged === 'function'
      ? window.piApi.onConversationListChanged(() => {
          scheduleSilentReload();
        })
      : undefined;

    return () => {
      active = false;
      if (reloadTimer) clearTimeout(reloadTimer);
      unsubTeam?.();
      unsubList?.();
    };
  }, [cwd, attempt]);

  useEffect(() => {
    if (state) onRoomsSync?.(state.rooms);
  }, [state, onRoomsSync]);

  useEffect(() => {
    if (!state || !roomId) return;
    if (!state.rooms.some((item) => item.id === roomId)) {
      onOpenRoom(state.rooms[0]?.id);
    }
  }, [state, roomId, onOpenRoom]);

  async function save(name: string, botIds: string[]) {
    if (editor?.kind === 'room') {
      const room = await window.piApi.teamCreateRoom(cwd, name);
      setState((current) => current && { ...current, rooms: [...current.rooms, room] });
      onOpenRoom(room.id);
    } else if (editor?.kind === 'members') {
      const room = await window.piApi.teamSetRoomBots(cwd, editor.room.id, botIds);
      setState((current) => current && {
        ...current,
        rooms: current.rooms.map((item) => (item.id === room.id ? room : item)),
      });
    }
  }

  if (error) {
    return (
      <div className="tr-stage">
        <div className="tr-no-rooms">
          <div role="alert" className="team-notice">
            <span>{error}</span>
            <button
              className="secondary-button"
              onClick={() => {
                setError('');
                setAttempt((n) => n + 1);
              }}
            >
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="tr-stage">
        <LoadingState variant="section">正在读取项目群聊与成员资料…</LoadingState>
      </div>
    );
  }

  return (
    <div className="tr-stage">
      <TeamProjectRooms
        projectCwd={project.cwd}
        projectName={project.name}
        rooms={state.rooms}
        bots={state.bots}
        roomId={roomId}
        viewMode={viewMode}
        onOpenRoom={onOpenRoom}
        onOpenBoard={onOpenBoard}
        onCreateRoom={() => setEditor({ kind: 'room' })}
        onManageMembers={(room) => setEditor({ kind: 'members', room })}
        onOpenTask={onOpenTask}
      />
      {editor && (
        <TeamEditDialog
          editor={editor}
          bots={state.bots}
          onSave={save}
          onClose={() => setEditor(null)}
        />
      )}
    </div>
  );
}
