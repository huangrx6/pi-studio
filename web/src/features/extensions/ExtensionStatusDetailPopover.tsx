/**
 * 统一的扩展状态详情弹层。
 *
 * 会话顶栏（`session.header`，向下右对齐展开）与底部状态栏（`status.chip`，向上左对齐展开）
 * 共用同一套焦点恢复、外点关闭与内置/声明式/沙箱视图分发逻辑，避免两处重复维护特判。
 */
import { useLayoutEffect, useRef } from 'react';
import { StudioMetricsPanel } from '../usage/StudioMetricsPanel';
import { restoreDismissedFocus } from '../../shared/lib/keyboard-navigation';
import { PopoverSurface, resolveContentCanvasBounds } from '../../shared/ui/PopoverSurface';
import { useStatusBarPopover } from '../../shared/ui/useStatusBarPopover';
import type { ChatMessage } from '../../types/chat-types';
import type { ExtensionUiItem } from '../../types/extension-types';
import { ExtensionSlot } from './ExtensionSlot';
import { ExtensionStatusIcon } from './ExtensionStatusIcon';
import type { ExtensionSummaryContext } from './ExtensionSummaries';
import {
  ExtensionViewPanel,
  type ExtensionViewSize,
  type ExtensionViewWorkspace,
  type OpenTemporaryChatOptions,
} from './ExtensionViewPanel';

export type ExtensionStatusDetailPopoverProps = {
  placement: 'header' | 'statusbar';
  panel?: ExtensionUiItem;
  context: ExtensionSummaryContext;
  workspaces: ExtensionViewWorkspace[];
  sessionMessages?: readonly ChatMessage[];
  turnActive?: boolean;
  onOpenRequestEvents?: (conversationId?: string) => void;
  onOpenTemporaryChat: (options?: OpenTemporaryChatOptions) => void;
  onClose: () => void;
};

function detailTitle(panel?: ExtensionUiItem, sessionId?: string): string {
  if (!panel) return '';
  if (panel.extensionId === 'builtin:studio-metrics') {
    return sessionId?.startsWith('thread:') ? '线程统计' : '会话统计';
  }
  return panel.title || '';
}

export function ExtensionStatusDetailPopover({
  placement,
  panel: current,
  context,
  workspaces,
  sessionMessages,
  turnActive,
  onOpenRequestEvents,
  onOpenTemporaryChat,
  onClose,
}: ExtensionStatusDetailPopoverProps) {
  const { surface, rendered: panel, phase } = useStatusBarPopover(current);
  const returnFocus = useRef<HTMLElement | null>(null);
  const compactSize = useRef<ExtensionViewSize>();
  const panelId = current?.id;

  function closeAndRestoreFocus() {
    onClose();
    restoreDismissedFocus(returnFocus.current);
  }

  useLayoutEffect(() => {
    if (!panelId || !surface.current) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const popover = surface.current;
    const container = popover.closest(placement === 'header' ? 'header' : 'footer');
    const findTrigger = () => {
      if (returnFocus.current && container?.contains(returnFocus.current)) return returnFocus.current;
      if (!container) return null;
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(panelId) : panelId.replace(/"/g, '\\"');
      return container.querySelector<HTMLElement>(`[data-extension-detail="${escaped}"]`);
    };
    const alignWithTrigger = () => {
      const trigger = findTrigger();
      if (!container || !trigger || !container.contains(trigger)) return;
      const containerRect = container.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      if (placement === 'header') {
        const inset = 10;
        const canvasBounds = resolveContentCanvasBounds(container, inset);
        const rightOffset = Math.max(inset, containerRect.right - triggerRect.right);
        const maxRight = Math.max(inset, container.clientWidth - popover.offsetWidth - inset);
        popover.style.right = `${Math.min(rightOffset, maxRight)}px`;
        const availableHeight = Math.floor(canvasBounds.bottom - canvasBounds.top);
        if (availableHeight >= 180) {
          popover.style.maxHeight = `${Math.min(560, availableHeight)}px`;
        }
      } else {
        const left = triggerRect.left - containerRect.left;
        popover.style.left = `${Math.max(8, Math.min(left, container.clientWidth - popover.offsetWidth - 8))}px`;
      }
    };
    alignWithTrigger();
    window.addEventListener('resize', alignWithTrigger);
    popover.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (!(event.target instanceof Element) || surface.current?.contains(event.target)) return;
      if (event.target.closest<HTMLElement>('[data-extension-detail]')?.dataset.extensionDetail === panelId) return;
      onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      closeAndRestoreFocus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', alignWithTrigger);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [panelId, placement, onClose, surface]);

  if (!panel) return null;

  const panelTitle = detailTitle(panel, context.sessionId);

  return (
    <PopoverSurface
      ref={surface}
      role="dialog"
      aria-label={panelTitle}
      tabIndex={-1}
      className={placement === 'header' ? 'studio-status-details is-header-popover' : 'studio-status-details'}
      data-status-popover={phase}
      data-size={panel.size}
      heading={<><ExtensionStatusIcon item={panel} />{panelTitle}</>}
      onClose={closeAndRestoreFocus}
    >
      {panel.extensionId === 'builtin:studio-metrics' ? (
        <StudioMetricsPanel
          sessionId={context.sessionId}
          messages={sessionMessages}
          turnActive={turnActive}
          onOpenRequestEvents={onOpenRequestEvents ? (cid) => {
            onClose();
            onOpenRequestEvents(cid);
          } : undefined}
        />
      ) : panel.view ? (
        <ExtensionViewPanel
          {...context}
          title={panel.title}
          view={panel.view}
          compactSize={panel.size === 'compact' ? compactSize : undefined}
          workspaces={workspaces}
          generation={context.surface.syncedAt}
          onOpenTemporaryChat={onOpenTemporaryChat}
          onClose={closeAndRestoreFocus}
        />
      ) : (
        <div className="studio-status-details-body">
          <ExtensionSlot
            {...context}
            slot="status.detail"
            selectedItemId={panel.id}
            presentation="page"
            showHeading={false}
            snapshot={context.surface}
          />
        </div>
      )}
    </PopoverSurface>
  );
}
