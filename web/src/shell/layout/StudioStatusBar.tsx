import { memo, type ReactNode } from 'react';
import { ExtensionStatusDetailPopover } from '../../features/extensions/ExtensionStatusDetailPopover';
import { ExtensionSummaries, type ExtensionSummaryContext } from '../../features/extensions/ExtensionSummaries';
import type { ExtensionViewWorkspace, OpenTemporaryChatOptions } from '../../features/extensions/ExtensionViewPanel';
import { RuntimeServicesStatus } from '../../features/runtime-services/RuntimeServicesStatus';
import { RemoteControlStatusChip } from '../../features/mobile/RemoteControlStatusChip';
import { TeamFleetStatusChip } from '../../features/team/TeamFleetStatusChip';
import { FloatingWorkspaceFab, ToolPanelLauncher } from './ToolPanelLauncher';
import type { ChatMessage } from '../../types/chat-types';
import type { ExtensionUiItem } from '../../types/extension-types';
import '../styles/studio-statusbar.css';

type StatusBarProps = {
  gitControls?: ReactNode;
  extensions: ExtensionSummaryContext;
  items: ExtensionUiItem[];
  panel?: ExtensionUiItem;
  workspace?: string;
  workspaces: ExtensionViewWorkspace[];
  sessionMessages?: readonly ChatMessage[];
  turnActive?: boolean;
  onOpenRemoteControl?: () => void;
  onOpenTeamInbox?: () => void;
  onOpenRequestEvents?: (conversationId?: string) => void;
  onOpenTemporaryChat: (options?: OpenTemporaryChatOptions) => void;
  onClose: () => void;
};

function StudioStatusBarComponent({
  gitControls,
  extensions,
  items,
  panel,
  workspace,
  workspaces,
  sessionMessages,
  turnActive,
  onOpenRemoteControl,
  onOpenTeamInbox,
  onOpenRequestEvents,
  onOpenTemporaryChat,
  onClose,
}: StatusBarProps) {
  return <footer className="studio-statusbar" aria-label="状态栏">
    <div className="studio-statusbar-controls">
      {gitControls}
      <ExtensionSummaries {...extensions} items={items} slot="status.chip" placement="statusbar" openPanelId={panel?.id} />
      <TeamFleetStatusChip onOpen={onOpenTeamInbox} />
      <RemoteControlStatusChip onOpen={onOpenRemoteControl} />
      <RuntimeServicesStatus cwd={extensions.cwd} workspace={workspace} />
      <ToolPanelLauncher />
    </div>
    <FloatingWorkspaceFab />
    <ExtensionStatusDetailPopover
      placement="statusbar"
      panel={panel}
      context={extensions}
      workspaces={workspaces}
      sessionMessages={sessionMessages}
      turnActive={turnActive}
      onOpenRequestEvents={onOpenRequestEvents}
      onOpenTemporaryChat={onOpenTemporaryChat}
      onClose={onClose}
    />
  </footer>;
}

export const StudioStatusBar = memo(StudioStatusBarComponent);
