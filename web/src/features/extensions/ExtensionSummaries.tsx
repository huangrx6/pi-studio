import type { ExtensionSettingsPage, ExtensionSummarySlot, ExtensionUiItem, ExtensionUiSnapshot } from '../../types/extension-types';
import { ExtensionSlot, type ExtensionNotice } from './ExtensionSlot';
import { ExtensionStatusIcon } from './ExtensionStatusIcon';
import { isGlobalStatusSummary } from './extension-placement';

export type ExtensionSurfaceContext = {
  surface: ExtensionUiSnapshot;
  cwd?: string;
  sessionId?: string;
  modelRef?: string;
  onOpenSettings?: (page?: ExtensionSettingsPage) => void;
  onSendPrompt?: (text: string, submit: boolean) => void;
  onNotify?: (notice: ExtensionNotice) => void;
};

export type ExtensionSummaryContext = ExtensionSurfaceContext & {
  onOpenPanel: (panelId: string) => void;
};

const labels: Record<ExtensionSummarySlot, string> = {
  'session.header': '会话顶栏扩展状态',
  'status.chip': '底部扩展状态',
  'composer.above': '输入框上方扩展状态',
  'composer.below': '输入框下方扩展状态',
};

export function ExtensionSummaries({
  items, slot, placement, onOpenPanel, openPanelId, turnActive = false, surface, ...context
}: ExtensionSummaryContext & {
  items: ExtensionUiItem[];
  placement?: 'statusbar' | 'header';
  slot: ExtensionSummarySlot;
  openPanelId?: string;
  turnActive?: boolean;
}) {
  if (!items.length) return null;
  const ariaLabel = placement === 'statusbar'
    ? '底部扩展状态'
    : placement === 'header'
      ? '会话顶栏扩展状态'
      : labels[slot];
  return <div className={`extension-summaries is-${placement ?? slot.replace('.', '-')}`} role="group" aria-label={ariaLabel}>
    {items.map(item => {
      const target = surface.items.find(panel => (panel.slot === 'status.detail' || panel.slot === 'tool.view')
        && panel.extensionId === item.extensionId && panel.contributionId === item.details);
      const global = isGlobalStatusSummary(item, surface.items);
      const opensPopover = target?.slot === 'status.detail';
      // 会话统计在顶栏空闲态仅展示安静图标按钮，不发起后台订阅；仅运行中展开实时速率。
      const isMetricsItem = item.extensionId === 'builtin:studio-metrics';
      const isThreadMetrics = isMetricsItem && Boolean(context.sessionId?.startsWith('thread:'));
      const quietMetricsIcon = placement === 'header'
        && isMetricsItem
        && !turnActive;
      const displayTitle = isMetricsItem
        ? (isThreadMetrics ? '统计' : '会话统计')
        : item.title;
      const hoverTitle = isThreadMetrics
        ? '线程实时统计（吞吐、缓存、耗时与费用）'
        : displayTitle;
      const content = <>
        <ExtensionStatusIcon item={item} />
        {!quietMetricsIcon && (
          <span className="extension-summary-content">
            {item.content.length > 0 && !isThreadMetrics ? <ExtensionSlot
              {...context} {...(global && { cwd: undefined, sessionId: undefined, modelRef: undefined })}
              slot={slot} snapshot={surface} selectedItemId={item.id} presentation="compact"
            /> : displayTitle}
          </span>
        )}
      </>;
      return target
        ? <button key={item.id} type="button" className={`extension-summary-item${quietMetricsIcon ? ' is-icon-only' : ''}`} title={hoverTitle}
            data-global-status={global || isThreadMetrics || undefined} data-extension-detail={target.id} aria-haspopup={opensPopover ? 'dialog' : undefined}
            aria-expanded={opensPopover ? target.id === openPanelId : undefined}
            aria-label={`打开 ${hoverTitle} 详情`} onClick={() => onOpenPanel(target.id)}>{content}</button>
        : <div key={item.id} className="extension-summary-item" aria-label={displayTitle}>{content}</div>;
    })}
  </div>;
}
