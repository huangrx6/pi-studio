import type { ExtensionHostItem, ExtensionSummarySlot, ExtensionUiItem, ExtensionUiSlot } from '../../types/extension-types';
import type { ExtensionPlacement } from '../../shared/lib/preferences';
import type { StatusPanel } from '../../shared/lib/extension-appearance';

const summaryPositions = {
  'session.header': 'header',
  'status.chip': 'statusbar',
  'composer.above': 'above',
  'composer.below': 'below',
} as const satisfies Record<ExtensionSummarySlot, ExtensionPlacement>;

export type ConfigurablePanel = StatusPanel & {
  title: string;
  slots: ExtensionSummarySlot[];
};

const placementOptions: Array<{ value: ExtensionPlacement; label: string }> = [
  { value: 'header', label: '会话顶栏' },
  { value: 'above', label: '输入框上方' },
  { value: 'below', label: '输入框下方' },
  { value: 'statusbar', label: '底部状态栏' },
  { value: 'hidden', label: '隐藏摘要' },
];

export function isSummarySlot(slot: ExtensionUiSlot): slot is ExtensionSummarySlot {
  return Object.hasOwn(summaryPositions, slot);
}

export function placementOptionsFor(slots: readonly ExtensionUiSlot[]) {
  const positions = new Set<ExtensionPlacement>(['hidden']);
  for (const slot of slots) {
    if (isSummarySlot(slot)) positions.add(summaryPositions[slot]);
  }
  return placementOptions.filter(option => positions.has(option.value));
}

export function panelContributionId(scope: string, extensionId: string, panelId: string): string {
  return `${scope}:${extensionId}/${panelId}`;
}

export function configurablePanels(item: ExtensionHostItem): ConfigurablePanel[] {
  const manifest = item.manifest;
  if (!manifest) return [];
  return (manifest.contributes?.panels ?? []).flatMap(panel => {
    const slots = (panel.slots ?? [panel.slot]).filter(isSummarySlot);
    if (!slots.length && panel.slot !== 'tool.view' && panel.slot !== 'status.detail') return [];
    return [{
      id: panelContributionId(item.scope, manifest.id, panel.id),
      title: panel.title,
      slot: panel.slot,
      slots,
      icon: panel.icon,
      color: panel.color,
      ...(panel.slot === 'tool.view' && item.iconDataUrl ? { iconDataUrl: item.iconDataUrl } : {}),
    }];
  });
}

export function placementFor(
  placements: Readonly<Record<string, ExtensionPlacement>> | undefined,
  id: string,
  slots: readonly ExtensionUiSlot[],
): ExtensionPlacement {
  const stored = placements?.[id];
  const options = placementOptionsFor(slots);
  if (stored && options.some(option => option.value === stored)) return stored;
  if (slots.includes('session.header')) {
    return 'header';
  }
  if (slots.includes('status.chip')) {
    return 'statusbar';
  }
  return options[0].value;
}

export function placementForItem(
  placements: Readonly<Record<string, ExtensionPlacement>> | undefined,
  item: ExtensionUiItem,
): ExtensionPlacement {
  return placementFor(placements, item.id, item.slots ?? [item.slot]);
}

/**
 * A summary that opens a global-scope detail view has no conversation to depend
 * on, so the host keeps it visible before a conversation and outside chat
 * sections. Everything else stays scoped to the selected conversation.
 */
export function isGlobalStatusSummary(
  item: ExtensionUiItem,
  items: readonly ExtensionUiItem[],
): boolean {
  if (!item.details) return false;
  const detail = items.find(candidate => candidate.extensionId === item.extensionId
    && candidate.slot === 'status.detail'
    && candidate.contributionId === item.details);
  return detail?.view?.scope === 'global';
}

/** Resolve each contribution once for the selected conversation and its model source. */
export function conversationExtensionPositions(
  items: readonly ExtensionUiItem[],
  placements: Readonly<Record<string, ExtensionPlacement>>,
  sessionId: string | undefined,
  turnActive: boolean,
) {
  const inline: Record<'header' | 'above' | 'below' | 'statusbar', ExtensionUiItem[]> = {
    header: [], above: [], below: [], statusbar: [],
  };
  for (const item of items) {
    if (!(item.slots ?? [item.slot]).some(isSummarySlot)) continue;
    if (!sessionId && !isGlobalStatusSummary(item, items)) continue;
    if (item.visibility === 'while-active' && !turnActive) continue;
    const position = placementForItem(placements, item);
    if (position !== 'hidden') inline[position].push(item);
  }
  return {
    headerItems: inline.header,
    aboveItems: inline.above,
    belowItems: inline.below,
    statusBarItems: inline.statusbar,
    globalStatusBarItems: inline.statusbar.filter(item => isGlobalStatusSummary(item, items)),
  };
}
