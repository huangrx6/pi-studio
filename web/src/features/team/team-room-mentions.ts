import type { TeamBot } from '../../types/team';

export interface RoomMentionTrigger {
  kind: 'mention' | 'command';
  start: number;
  end: number;
  query: string;
}

export interface RoomSlashCommand {
  command: string;
  label: string;
  description: string;
}

export const ROOM_SLASH_COMMANDS: RoomSlashCommand[] = [
  {
    command: '/plan',
    label: '拆解 DAG 编排计划',
    description: '让负责人调研项目并提交并行子任务依赖图审批',
  },
  {
    command: '/task',
    label: '快速建卡并派发',
    description: '一句话创建看板任务并在独立 Git Worktree 中开跑',
  },
];

export function detectRoomComposerTrigger(
  text: string,
  cursorPos: number,
  memberNames: string[],
): RoomMentionTrigger | null {
  const pos = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, pos);

  const slashMatch = /^\/([^\s\n]*)$/.exec(before);
  if (slashMatch) {
    return {
      kind: 'command',
      start: 0,
      end: pos,
      query: slashMatch[1],
    };
  }

  const atMatch = /(?:^|\s)(@[^\n@]*)$/.exec(before);
  if (!atMatch) return null;

  const token = atMatch[1];
  const start = pos - token.length;
  const query = token.slice(1);

  if (query.includes(' ')) {
    const queryLower = query.toLowerCase();
    const trimmedLower = query.trim().toLowerCase();
    const hasLongerPrefixMatch = memberNames.some((name) => {
      const lower = name.toLowerCase();
      return lower.startsWith(queryLower) && lower !== trimmedLower;
    });
    const exactWithoutTrailingSpace = !query.endsWith(' ')
      && memberNames.some((name) => name.toLowerCase() === trimmedLower);
    if (!hasLongerPrefixMatch && !exactWithoutTrailingSpace) {
      return null;
    }
  }

  return {
    kind: 'mention',
    start,
    end: pos,
    query,
  };
}

export function filterRoomMentionBots(members: TeamBot[], query: string): TeamBot[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return members;
  const prefixMatches: TeamBot[] = [];
  const otherMatches: TeamBot[] = [];
  for (const bot of members) {
    const nameLower = bot.name.toLowerCase();
    const haystack = `${nameLower} ${(bot.title || '').toLowerCase()} ${(bot.engineId || '').toLowerCase()} ${(bot.roleKind || '').toLowerCase()}`;
    if (nameLower.startsWith(clean)) {
      prefixMatches.push(bot);
    } else if (haystack.includes(clean)) {
      otherMatches.push(bot);
    }
  }
  return [...prefixMatches, ...otherMatches];
}

export function filterRoomSlashCommands(query: string): RoomSlashCommand[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return ROOM_SLASH_COMMANDS;
  return ROOM_SLASH_COMMANDS.filter((item) => (
    item.command.slice(1).toLowerCase().includes(clean)
    || item.label.toLowerCase().includes(clean)
  ));
}

export function applyRoomComposerTrigger(
  text: string,
  trigger: RoomMentionTrigger,
  insertion: string,
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, trigger.start);
  const after = text.slice(trigger.end);
  const needsSpace = !after.startsWith(' ');
  const inserted = needsSpace ? `${insertion} ` : insertion;
  return {
    nextText: `${before}${inserted}${after}`,
    nextCursor: before.length + inserted.length,
  };
}
