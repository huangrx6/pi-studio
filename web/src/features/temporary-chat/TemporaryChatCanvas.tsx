import { PageRegion } from '../../shared/ui/PageLoading';
import type { StepCollapse, StepDisplay } from '../../shared/lib/preferences';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import { TemporaryChat } from './TemporaryChat';

export function TemporaryChatCanvas({ id, tabs, layout, stepDisplay, stepCollapse, onExpandSidebar }: {
  layout: import('../../shell/right-panel/useAppWorkbench').SessionWorkbench;
  tabs?: import('react').ReactNode;
  id: string;
  stepDisplay?: StepDisplay;
  stepCollapse?: StepCollapse;
  onExpandSidebar?: () => void;
}) {
  return <>
    <ShellHeader className="chat-header" onExpandSidebar={onExpandSidebar}>
      {tabs}
    </ShellHeader>
    <main className="main shell-canvas temporary-main-canvas" aria-label="临时对话">
      <PageRegion>
        <TemporaryChat
          key={id}
          id={id}
          savedScroll={layout.layout.chatScroll}
          layoutReady={layout.ready}
          stepDisplay={stepDisplay}
          stepCollapse={stepCollapse}
          onScrollPosition={top => layout.scroll('chat', top)}
        />
      </PageRegion>
    </main>
  </>;
}
