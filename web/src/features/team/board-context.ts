import type { BoardRound } from './board';
import { readableComposerReferences } from '../conversation/composer/references.ts';

// Mirrors readContextAnswerIds in team-turn-context.cjs. Automatic lineage
// doesn't send an explicit list, so the manual limit doesn't apply to it.
export const MAX_CUSTOM_CONTEXT_TURNS = 24;

/** Only change the visible results. Offer a clearly labelled smaller batch
 * when the other selections leave too little room for all matches. */
export function contextBatch(visible: readonly { id: string }[], selected: ReadonlySet<string>) {
  const missing = visible.filter(e => !selected.has(e.id));
  if (!missing.length) return { ids: visible.map(e => e.id), include: false, limited: false };
  const room = Math.max(0, MAX_CUSTOM_CONTEXT_TURNS - selected.size);
  return { ids: missing.slice(0, room).map(e => e.id), include: true, limited: missing.length > room };
}

export function changeContextSelection(
  completed: readonly BoardRound[], path: readonly string[], current: readonly string[] | null,
  ids: readonly string[], include: boolean,
) {
  const next = new Set(current ?? path);
  for (const id of ids) {
    if (include) next.add(id);
    else next.delete(id);
  }
  const ordered = completed.map(r => r.id).filter(id => next.has(id));
  return ordered.length && ordered.length === path.length && ordered.every((id, i) => id === path[i])
    ? null : ordered;
}

const STATUS_BADGE: Partial<Record<BoardRound['status'], { label: string; tone: 'stopped' | 'error' | 'running' }>> = {
  stopped: { label: '已停止', tone: 'stopped' },
  interrupted: { label: '已中断', tone: 'stopped' },
  cancelled: { label: '已取消', tone: 'stopped' },
  failed: { label: '失败', tone: 'error' },
  empty: { label: '无正文', tone: 'stopped' },
  preparing: { label: '准备中', tone: 'running' },
  submitted: { label: '已提交', tone: 'running' },
  thinking: { label: '思考中', tone: 'running' },
  working: { label: '执行中', tone: 'running' },
  writing: { label: '输出中', tone: 'running' },
  running: { label: '运行中', tone: 'running' },
};

function summarizeIncompleteRound(round: BoardRound): string {
  const parts: string[] = [];
  const latest = round.attempts?.at(-1);
  const rawTodos = Array.isArray(latest?.payload?.todos) ? latest.payload.todos : [];
  if (rawTodos.length > 0) {
    const visible = rawTodos.filter((t: Record<string, unknown>) => t && t.status !== 'deleted');
    const done = visible.filter((t: Record<string, unknown>) => t.status === 'completed' || t.status === 'done').length;
    if (visible.length > 0) parts.push(`任务 ${done}/${visible.length}`);
  }
  const activity = Array.isArray(latest?.payload?.activity) ? latest.payload.activity : [];
  if (activity.length > 0) parts.push(`${activity.length} 次工具调用`);
  if (round.diff) parts.push(round.diff);
  const cleanSource = round.source.replace(/^[#>*\s-]+/, '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
  if (cleanSource) parts.push(cleanSource);
  if (parts.length > 0) return parts.join(' · ');
  return STATUS_BADGE[round.status]?.label ? `${STATUS_BADGE[round.status]!.label}（可引用当前执行现场）` : '可引用当前执行现场';
}

export function contextEntries(rounds: readonly BoardRound[], referenceable: readonly BoardRound[]) {
  const numbers = new Map(rounds.map((r, i) => [r.id, i + 1]));
  return referenceable.map(round => {
    const number = numbers.get(round.id)!;
    const prompt = readableComposerReferences(round.prompt).replace(/\s+/g, ' ').trim() || '第 ' + number + ' 轮';
    const badge = round.status === 'answered' ? undefined : STATUS_BADGE[round.status];
    const cleanAnswer = round.source.replace(/^[#>*\s-]+/, '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
    const answer = round.status === 'answered' && cleanAnswer ? cleanAnswer : summarizeIncompleteRound(round);
    return {
      id: round.id,
      number,
      prompt,
      answer,
      status: round.status,
      statusLabel: badge?.label,
      statusTone: badge?.tone,
    };
  }).reverse();
}

export function matchContextEntry(entry: ReturnType<typeof contextEntries>[number], query: string) {
  if (/^#\d+$/.test(query)) return entry.number === Number(query.slice(1));
  const term = query.toLowerCase();
  return entry.prompt.toLowerCase().includes(term) || entry.answer.toLowerCase().includes(term);
}
