import type {
  TeamBotRoleKind,
  TeamDeliveryMode,
  TeamEngineInfo,
  TeamTask,
  TeamTaskPriority,
  TeamTaskStatus,
} from '../../types/team';

export const ROLE_KIND_LABEL: Record<TeamBotRoleKind, string> = {
  lead: '负责人',
  worker: '执行成员',
  reviewer: '审阅官',
  researcher: '研究员',
};

export const PRIORITY_LABEL: Record<TeamTaskPriority, string> = {
  urgent: '紧急',
  high: '高',
  medium: '中',
  low: '低',
};

export const STATUS_LABEL: Record<TeamTaskStatus, string> = {
  backlog: '待分派',
  planning: '待批方案',
  queued: '排队中',
  in_progress: '运行中',
  blocked: '遇阻待决',
  auto_reviewing: '自动初审',
  in_review: '待验收',
  changes_requested: '待精修',
  done: '已完成',
  cancelled: '已取消',
};

export const DELIVERY_LABEL: Record<TeamDeliveryMode, string> = {
  merge: '合并到分支',
  apply: '应用到工作区',
  pr: '推送分支并准备 PR 文案',
};

export type BoardColumnId = 'backlog' | 'planning' | 'active' | 'in_review' | 'done';

export type BoardColumnDef = {
  id: BoardColumnId;
  label: string;
  targetStatus: TeamTaskStatus;
  statuses: TeamTaskStatus[];
  hideWhenEmpty?: boolean;
};

export const BOARD_COLUMNS: BoardColumnDef[] = [
  { id: 'backlog', label: '待分派', targetStatus: 'backlog', statuses: ['backlog'] },
  { id: 'planning', label: '待批方案', targetStatus: 'planning', statuses: ['planning'], hideWhenEmpty: true },
  {
    id: 'active',
    label: '进行中',
    targetStatus: 'queued',
    statuses: ['queued', 'in_progress', 'blocked', 'changes_requested', 'auto_reviewing'],
  },
  { id: 'in_review', label: '待验收', targetStatus: 'in_review', statuses: ['in_review'] },
  { id: 'done', label: '已完成', targetStatus: 'done', statuses: ['done'] },
];

export type BoardFilters = {
  query?: string;
  botId?: string;
  priority?: TeamTaskPriority | '';
};

export function filterBoardTasks(tasks: TeamTask[], filters: BoardFilters = {}): TeamTask[] {
  const query = (filters.query || '').trim().toLocaleLowerCase();
  return tasks.filter((task) => {
    if (task.status === 'cancelled') return false;
    if (filters.botId && task.assigneeBotId !== filters.botId) return false;
    if (filters.priority && task.priority !== filters.priority) return false;
    if (query) {
      const haystack = `#${task.seqNo} ${task.title} ${task.description} ${task.branchName}`.toLocaleLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export function groupBoardTasks(tasks: TeamTask[], filters: BoardFilters = {}): Array<BoardColumnDef & { tasks: TeamTask[] }> {
  const filtered = filterBoardTasks(tasks, filters);
  return BOARD_COLUMNS
    .map((column) => ({
      ...column,
      tasks: filtered.filter((task) => column.statuses.includes(task.status)),
    }))
    .filter((column) => !column.hideWhenEmpty || column.tasks.length > 0);
}

/** Simplified 5 user-facing Run states mapped from the 10 internal task statuses. */
export type RunStageId = 'needs_you' | 'running' | 'in_review' | 'pending' | 'done';

export const RUN_STAGE_ORDER: readonly RunStageId[] = ['needs_you', 'running', 'in_review', 'pending', 'done'];

export const RUN_STAGE_META: Record<
  RunStageId,
  { label: string; tone: 'warning' | 'accent' | 'success' | 'neutral' }
> = {
  needs_you: { label: '需要你', tone: 'warning' },
  running: { label: '运行中', tone: 'accent' },
  in_review: { label: '待验收', tone: 'success' },
  pending: { label: '待处理', tone: 'neutral' },
  done: { label: '已完成', tone: 'neutral' },
};

export function runStageOfStatus(status: TeamTaskStatus): RunStageId | null {
  switch (status) {
    case 'blocked':
    case 'changes_requested':
      return 'needs_you';
    case 'in_progress':
    case 'auto_reviewing':
    case 'planning':
      return 'running';
    case 'in_review':
      return 'in_review';
    case 'backlog':
    case 'queued':
      return 'pending';
    case 'done':
      return 'done';
    default:
      return null;
  }
}

export function groupRoomRuns(tasks: TeamTask[]): Array<{
  stage: RunStageId;
  label: string;
  tone: 'warning' | 'accent' | 'success' | 'neutral';
  tasks: TeamTask[];
}> {
  const buckets: Record<RunStageId, TeamTask[]> = {
    needs_you: [],
    running: [],
    in_review: [],
    pending: [],
    done: [],
  };
  for (const task of tasks) {
    const stage = runStageOfStatus(task.status);
    if (stage) buckets[stage].push(task);
  }
  return RUN_STAGE_ORDER
    .filter((stage) => buckets[stage].length > 0)
    .map((stage) => ({
      stage,
      ...RUN_STAGE_META[stage],
      tasks: buckets[stage],
    }));
}

function readGitPathToken(input: string, start: number): { raw: string; end: number } | null {
  let index = start;
  while (index < input.length && input[index] === ' ') index += 1;
  if (index >= input.length) return null;
  if (input[index] === '"') {
    const begin = index;
    index += 1;
    let escaped = false;
    while (index < input.length) {
      const char = input[index];
      if (!escaped && char === '\\') {
        escaped = true;
        index += 1;
        continue;
      }
      if (!escaped && char === '"') {
        index += 1;
        return { raw: input.slice(begin, index), end: index };
      }
      escaped = false;
      index += 1;
    }
    return null;
  }
  const begin = index;
  while (index < input.length && input[index] !== ' ') index += 1;
  return { raw: input.slice(begin, index), end: index };
}

function decodeGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char === '\\') {
      const next = inner[index + 1];
      index += 1;
      if (next === undefined) break;
      switch (next) {
        case 'n': bytes.push(0x0a); break;
        case 'r': bytes.push(0x0d); break;
        case 't': bytes.push(0x09); break;
        case 'a': bytes.push(0x07); break;
        case 'b': bytes.push(0x08); break;
        case 'f': bytes.push(0x0c); break;
        case 'v': bytes.push(0x0b); break;
        case '\\': bytes.push(0x5c); break;
        case '"': bytes.push(0x22); break;
        default:
          if (next >= '0' && next <= '7') {
            let octal = next;
            while (octal.length < 3 && inner[index + 1] >= '0' && inner[index + 1] <= '7') {
              octal += inner[index + 1];
              index += 1;
            }
            bytes.push(Number.parseInt(octal, 8) & 0xff);
          } else {
            bytes.push(...encoder.encode(next));
          }
      }
      continue;
    }
    const codePoint = inner.codePointAt(index) ?? 0;
    const literal = codePoint > 0xffff ? inner.slice(index, index + 2) : char;
    bytes.push(...encoder.encode(literal));
    if (codePoint > 0xffff) index += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function parseGitDiffFilePath(headerLine: string): string | null {
  if (!headerLine.startsWith('diff --git ')) return null;
  const rest = headerLine.slice('diff --git '.length);
  const first = readGitPathToken(rest, 0);
  if (!first) return null;
  const second = readGitPathToken(rest, first.end);
  if (!second) return null;
  const decoded = decodeGitPath(second.raw);
  return decoded.startsWith('b/') || decoded.startsWith('a/') ? decoded.slice(2) : decoded;
}

export function splitUnifiedPatchByFile(patch: string): Record<string, string> {
  if (!patch) return {};
  const result: Record<string, string> = {};
  const chunks = patch.split(/^diff --git /m).slice(1);
  for (const chunk of chunks) {
    const headerLine = chunk.split(/\r?\n/, 1)[0] ?? '';
    const filePath = parseGitDiffFilePath(`diff --git ${headerLine}`);
    if (!filePath) continue;
    result[filePath] = `diff --git ${chunk}`;
  }
  return result;
}

export function formatDurationMs(ms?: number): string {
  if (!ms || ms < 1000) return '<1s';
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
}

export function formatCostUsd(cost?: number): string {
  if (!cost) return '$0.00';
  return cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`;
}

export type EngineInstallAction =
  | { kind: 'command'; command: string; hint: string }
  | { kind: 'note'; hint: string }
  | { kind: 'none' };

const SHELL_INSTALL_COMMAND_RE = /^(?:npm|pnpm|yarn|bun|npx|uv|pip|pip3|pipx|brew|curl|wget|cargo|go|winget|scoop|choco)\s+\S+/;

export function resolveEngineInstallAction(
  engine?: Pick<TeamEngineInfo, 'installCommand' | 'installHint'> | null,
): EngineInstallAction {
  const explicitCommand = String(engine?.installCommand || '').trim();
  const hint = String(engine?.installHint || '').trim();
  if (explicitCommand) {
    return { kind: 'command', command: explicitCommand, hint: hint || explicitCommand };
  }
  if (
    engine?.installCommand === undefined
    && hint
    && !/[\u4e00-\u9fff]/.test(hint)
    && SHELL_INSTALL_COMMAND_RE.test(hint)
  ) {
    return { kind: 'command', command: hint, hint };
  }
  if (hint) {
    return { kind: 'note', hint };
  }
  return { kind: 'none' };
}

export async function copyTeamText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof window !== 'undefined' && window.piApi?.writeClipboardText) {
    try {
      const ok = await window.piApi.writeClipboardText(text);
      if (ok) return true;
    } catch {
      // Fall through to Web Clipboard API.
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
