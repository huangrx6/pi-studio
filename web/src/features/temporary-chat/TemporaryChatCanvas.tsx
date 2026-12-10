import type { StepCollapse, StepDisplay } from '../../shared/lib/preferences';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import type { QuotaProviderItem } from '../models/ProviderQuotaView';
import { TemporaryChat } from './TemporaryChat';

export function TemporaryChatCanvas({ id, tabs, layout, stepDisplay, stepCollapse, quotaProviders, onManage, onExpandSidebar }: {
  layout: import('../../shell/right-panel/useAppWorkbench').SessionWorkbench;
  tabs?: import('react').ReactNode;
  id: string;
  stepDisplay?: StepDisplay;
  stepCollapse?: StepCollapse;
  quotaProviders?: QuotaProviderItem[];
  onManage: () => void;
  onExpandSidebar?: () => void;
}) {
  return <>
    <ShellHeader className="chat-header" onExpandSidebar={onExpandSidebar}>
      {tabs}
    </ShellHeader>
    <main className="main shell-canvas temporary-main-canvas" aria-label="临时对话">
      <TemporaryChat
        key={id}
        id={id}
        savedScroll={layout.layout.chatScroll}
        layoutReady={layout.ready}
        stepDisplay={stepDisplay}
        stepCollapse={stepCollapse}
        quotaProviders={quotaProviders}
        onScrollPosition={top => layout.scroll('chat', top)}
        onManage={onManage}
      />
    </main>
  </>;
}
