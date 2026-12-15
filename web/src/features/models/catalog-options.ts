import type { ModelOption } from '../../types/model-types';

/** A filter narrows the directory. Only selecting a row can replace the staged ID. */
export function catalogOptions(models: ModelOption[], provider: string, query: string, current: string,
  executor?: { inherited?: string; external: boolean }) {
  const input = query.trim();
  const search = input.toLowerCase();
  const matches = models.filter(item => (!provider || item.provider === provider) &&
    [item.id, item.name, item.providerName].some(value => value.toLowerCase().includes(search)));
  const unfiltered = !provider && !input;
  const showDefault = !!executor && unfiltered;
  const following = showDefault && !current;
  const selectedId = following ? executor?.inherited : current;
  const selected = matches.find(item => item.id === selectedId);
  // Keep effort-specific CLI IDs searchable, but show a single model row.
  // Prefer the selected variant so the checkmark stays on that row.
  const families = new Set<string>();
  const visible = executor?.external ? matches.filter(item => {
    if (!item.thinkingModelIds) return true;
    const ids = Object.values(item.thinkingModelIds);
    if (selected && ids.includes(selected.id)) return item === selected;
    const first = ids[0];
    if (!first) return true;
    if (families.has(first)) return false;
    families.add(first);
    return true;
  }) : matches;
  const offerId = executor && !provider && input && !/\s/.test(input) && !models.some(item => item.id === input)
    && (executor.external || !visible.length || input.includes('/'));
  const customId = offerId ? input : showDefault && !selected ? current : '';
  const canConfirm = following || !!selected || (!!customId && customId === current);
  return { matches, visible, selected, selectedId, customId, showDefault, following, canConfirm };
}
