import { memo, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Download } from 'lucide-react';
import { ExtensionStatusDetailPopover } from '../../features/extensions/ExtensionStatusDetailPopover';
import { ExtensionSummaries, type ExtensionSummaryContext } from '../../features/extensions/ExtensionSummaries';
import type { ExtensionViewWorkspace, OpenTemporaryChatOptions } from '../../features/extensions/ExtensionViewPanel';
import type { ChatMessage } from '../../types/chat-types';
import type { ExtensionUiItem } from '../../types/extension-types';
import { ShellHeader } from '../layout/ShellLayout';

export type UpdateEntryState = 'available' | 'downloading' | 'downloaded';

export type ConversationHeaderExtensions = {
  context: ExtensionSummaryContext;
  items: ExtensionUiItem[];
  panel?: ExtensionUiItem;
  workspaces: ExtensionViewWorkspace[];
  sessionMessages?: readonly ChatMessage[];
  turnActive?: boolean;
  onOpenRequestEvents?: (conversationId?: string) => void;
  onOpenTemporaryChat: (options?: OpenTemporaryChatOptions) => void;
  onClose: () => void;
};

type ConversationHeaderProps = {
  tabs?: ReactNode;
  gitControls?: ReactNode;
  headerExtensions?: ConversationHeaderExtensions;
  update?: {
    state: UpdateEntryState;
    latestVersion?: string;
    /** 0–100；下载中用于环形进度。未知时不传。 */
    progress?: number | null;
    onOpen: () => void;
  } | null;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  isNewConversation: boolean;
  title: string;
};

function ConversationHeaderComponent({
  tabs,
  gitControls,
  headerExtensions,
  sidebarCollapsed,
  onExpandSidebar,
  isNewConversation,
  title,
  update,
}: ConversationHeaderProps) {
  const panelId = headerExtensions?.panel?.id;

  return (
      <ShellHeader className="chat-header" onExpandSidebar={sidebarCollapsed ? onExpandSidebar : undefined}>
        {(tabs || !isNewConversation) && <div className="chat-heading">
          {tabs ?? <h1 title={title}>{title}</h1>}
        </div>}
        <div className="chat-actions">
          {gitControls}
          {headerExtensions && headerExtensions.items.length > 0 && (
            <ExtensionSummaries
              {...headerExtensions.context}
              items={headerExtensions.items}
              slot="session.header"
              placement="header"
              openPanelId={panelId}
              turnActive={headerExtensions.turnActive}
            />
          )}
          {update && <button
            type="button"
            className={`icon-button update-entry is-${update.state}`}
            aria-label={update.state === 'downloaded'
              ? '更新已下载，点击安装'
              : update.state === 'downloading'
                ? '正在下载更新，点击查看进度'
                : `有新版本${update.latestVersion ? ` v${update.latestVersion}` : ''}，点击查看`}
            title={update.state === 'downloaded'
              ? '更新已下载，点击安装'
              : update.state === 'downloading'
                ? '正在下载更新'
                : `发现新版本${update.latestVersion ? ` v${update.latestVersion}` : ''}`}
            onClick={update.onOpen}
          >
            {update.state === 'downloading' && (
              <svg
                className={`update-entry-ring${update.progress == null ? ' is-indeterminate' : ''}`}
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <circle className="update-entry-ring-track" cx="12" cy="12" r="9.5" />
                <circle
                  className="update-entry-ring-value"
                  cx="12"
                  cy="12"
                  r="9.5"
                  style={{
                    strokeDasharray: `${2 * Math.PI * 9.5}`,
                    strokeDashoffset: `${2 * Math.PI * 9.5 * (1 - Math.min(1, Math.max(0.08, (update.progress ?? 28) / 100)))}`,
                  }}
                />
              </svg>
            )}
            {update.state === 'downloading' ? (
              <ArrowDown className="update-entry-glyph" aria-hidden="true" />
            ) : update.state === 'downloaded' ? (
              <ArrowUp aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
          </button>}
        </div>
        {headerExtensions && (
          <ExtensionStatusDetailPopover
            placement="header"
            panel={headerExtensions.panel}
            context={headerExtensions.context}
            workspaces={headerExtensions.workspaces}
            sessionMessages={headerExtensions.sessionMessages}
            turnActive={headerExtensions.turnActive}
            onOpenRequestEvents={headerExtensions.onOpenRequestEvents}
            onOpenTemporaryChat={headerExtensions.onOpenTemporaryChat}
            onClose={headerExtensions.onClose}
          />
        )}
      </ShellHeader>
  );
}

/** Stable chrome while only the composer or transcript updates underneath. */
export const ConversationHeader = memo(ConversationHeaderComponent);
