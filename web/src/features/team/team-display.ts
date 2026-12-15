import type {
  TeamBotRoleKind,
  TeamDeliveryMode,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamEngineReasoning,
  TeamThread,
  TeamThreadDisplayState,
} from '../../types/team';

export const ROLE_KIND_LABEL: Record<TeamBotRoleKind, string> = {
  lead: '负责人',
  worker: '执行者',
  reviewer: '审查员',
  researcher: '研究员',
};

export const DISPLAY_STATE_LABEL: Record<TeamThreadDisplayState, string> = {
  pending: '待启动',
  running: '运行中',
  needs_you: '需你决策',
  ready: '待审阅',
  settled: '已归档',
};

export const SUBSTATE_LABEL: Record<string, string> = {
  draft: '草稿',
  queued: '排队中',
  waiting_deps: '等前置步骤',
  preparing_worktree: '准备副本',
  working: '运行中',
  orchestrating: '协作中',
  running: '运行中',
  stopped: '已停止',
  verifying: '验证中',
  auto_reviewing: 'AI 初审',
  awaiting_permission: '待授权',
  awaiting_answer: '待决定',
  awaiting_plan: '计划待审',
  awaiting_plan_approval: '计划待审',
  awaiting_human_reply: '等你回复',
  relay_cap: '已暂停，等你确认',
  interrupted: '已中断',
  failed: '执行失败',
  answered: '已回复',
  in_review: '待审阅',
  race_ready: '待选择',
  ready_for_review: '待审阅',
  merged: '已合并',
  applied: '已应用',
  pr_opened: '已建 PR',
  archived: '已归档',
  discarded: '已放弃',
};

export const DELIVERY_LABEL: Record<TeamDeliveryMode, string> = {
  merge: '合并到分支',
  apply: '应用到工作区',
  pr: '推送并生成 PR',
};

export const PERMISSION_MODE_LABEL: Record<TeamEnginePermissionMode, string> = {
  cli_default: '按需确认',
  workspace_auto: '工作区自动',
  full_auto: '全自动',
};

export const REASONING_LABEL: Record<TeamEngineReasoning, string> = {
  default: '默认推理',
  off: '关闭推理',
  minimal: 'Minimal',
  xhigh: 'XHigh',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max',
};

export type SidebarMetric = {
  text: string;
  tone: 'neutral' | 'accent' | 'warning' | 'danger' | 'success';
  diff?: { added: number; removed: number };
};

/**
 * Returns the SINGLE highest-priority right-hand metric for a sidebar thread row
 * following the v2.0 visual minimalism rule:
 * 1. needs_you  -> urgent decision label
 * 2. running    -> child progress (for orchestrator/race) or elapsed duration
 * 3. ready      -> diff +add -del (or 待审阅)
 * 4. pending    -> 等上游 / 排队中
 * 5. settled    -> 已合并 / 已归档
 */
export function resolveThreadSidebarMetric(
  thread: TeamThread,
  children: readonly TeamThread[] = [],
  now = Date.now(),
): SidebarMetric {
  if (thread.displayState === 'needs_you') {
    if (thread.internalSubstate === 'awaiting_permission') return { text: '待授权', tone: 'warning' };
    if (thread.internalSubstate === 'awaiting_plan' || thread.internalSubstate === 'awaiting_plan_approval') {
      return { text: '计划待审', tone: 'warning' };
    }
    if (thread.internalSubstate === 'awaiting_human_reply') return { text: '遇阻', tone: 'warning' };
    if (thread.internalSubstate === 'relay_cap') return { text: '接力暂停', tone: 'warning' };
    if (thread.internalSubstate === 'failed') return { text: '失败', tone: 'danger' };
    if (thread.internalSubstate === 'interrupted') return { text: '中断', tone: 'danger' };
    if (thread.internalSubstate === 'stopped') return { text: '已停止', tone: 'warning' };
    return { text: '需处理', tone: 'warning' };
  }
  if (thread.displayState === 'running') {
    if (children.length > 0) {
      const done = children.filter((c) => c.displayState === 'ready' || c.displayState === 'settled').length;
      return { text: `${done}/${children.length}`, tone: 'accent' };
    }
    const elapsed = Math.max(0, now - (thread.updatedAt || thread.createdAt || now));
    return { text: formatCompactDuration(elapsed), tone: 'accent' };
  }
  if (thread.displayState === 'ready') {
    if (!thread.changedFiles && thread.kind !== 'race_group') return { text: '已回复', tone: 'success' };
    if (thread.changedFiles > 0 && (thread.addedLines > 0 || thread.removedLines > 0)) {
      return {
        text: `+${thread.addedLines} -${thread.removedLines}`,
        tone: 'success',
        diff: { added: thread.addedLines, removed: thread.removedLines },
      };
    }
    return { text: thread.changedFiles ? '待审阅' : SUBSTATE_LABEL[thread.internalSubstate] || '已回复', tone: 'success' };
  }
  if (thread.displayState === 'pending') {
    if (thread.internalSubstate === 'waiting_deps' || (thread.dependsOnIds && thread.dependsOnIds.length > 0)) {
      return { text: '等上游', tone: 'neutral' };
    }
    return { text: '排队中', tone: 'neutral' };
  }
  if (thread.internalSubstate === 'merged') return { text: '已合并', tone: 'neutral' };
  if (thread.internalSubstate === 'applied') return { text: '已应用', tone: 'neutral' };
  if (thread.internalSubstate === 'pr_opened') return { text: 'PR', tone: 'neutral' };
  return { text: '已归档', tone: 'neutral' };
}

export function formatCompactDuration(ms?: number): string {
  if (!ms || ms < 1000) return '<1s';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  return `${hr}h`;
}

export function formatRelativeTime(timestamp?: number, now = Date.now()): string {
  if (!timestamp) return '';
  const diff = Math.max(0, now - timestamp);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const days = Math.floor(diff / 86_400_000);
  if (days < 7) return `${days} 天前`;
  return new Date(timestamp).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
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

export function workspaceLabel(cwd: string): string {
  if (!cwd) return '未指定项目';
  const clean = cwd.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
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
