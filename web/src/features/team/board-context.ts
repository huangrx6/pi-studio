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

export function contextEntries(rounds: readonly BoardRound[], completed: readonly BoardRound[]) {
  const numbers = new Map(rounds.map((r, i) => [r.id, i + 1]));
  return completed.map(round => {
    const number = numbers.get(round.id)!;
    const prompt = readableComposerReferences(round.prompt).replace(/\s+/g, ' ').trim() || '第 ' + number + ' 轮';
    const answer = round.source.replace(/^[#>*\s-]+/, '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
    return { id: round.id, number, prompt, answer };
  }).reverse();
}

export function matchContextEntry(entry: ReturnType<typeof contextEntries>[number], query: string) {
  if (/^#\d+$/.test(query)) return entry.number === Number(query.slice(1));
  const term = query.toLowerCase();
  return entry.prompt.toLowerCase().includes(term) || entry.answer.toLowerCase().includes(term);
}
