import type { Inspection } from './session-inspection';
import { lazy, memo, Suspense, type ReactNode } from 'react';
import { LoadingState } from '../../shared/ui/LoadingState';
import type { Preferences } from '../../shared/lib/preferences';
import type { InspectorTab } from '../layout/app-types';
import type { ModelSelection } from '../../types/model-types';
import type { SessionStateForPersistence } from '../../features/conversation/hooks/useMessageDelivery';
import type { useSubagentWorkspace } from '../../features/subagents/useSubagentWorkspace';
import { TodoHistory } from '../../features/conversation/tasks/TodoHistory';

const ConversationTasksPage = lazy(() => import('../../features/conversation/tasks/ConversationTasksPage'));
const SubagentOverview = lazy(async () => {
  const { SubagentOverview } = await import('../../features/subagents/SubagentViews');
  return { default: SubagentOverview };
});
const SubagentTranscriptView = lazy(async () => {
  const { SubagentTranscriptView } = await import('../../features/subagents/SubagentViews');
  return { default: SubagentTranscriptView };
});

export type SessionInspectorPanelProps = {
  view: Inspection;
  session: NonNullable<SessionStateForPersistence>;
  preferences: Preferences;
  modelSelection: ModelSelection;
  progress: ReactNode;
  subagents: ReturnType<typeof useSubagentWorkspace>;
  onSelectTab: (next: InspectorTab) => void;
  onOpenProgress: (page?: Inspection['progressPage']) => void;
  onOpenFile: (path: string) => void;
  onFocusConversation: () => void;
};

export const SessionInspectorPanel = memo(function SessionInspectorPanel({
  view,
  session,
  preferences,
  modelSelection,
  progress,
  subagents,
  onSelectTab,
  onOpenProgress,
  onOpenFile,
  onFocusConversation,
}: SessionInspectorPanelProps) {
  const activeTab: InspectorTab = view.tab === 'subagents' ? 'subagents' : 'progress';

  return (
    <div className="session-inspector">
      <div className="session-inspector-body">
        {activeTab === 'progress' && (() => {
          if (!view.progressPage || view.progressPage === 'summary') return progress;
          const detail = {
            sessionId: session.id,
            goalUpdatedAt: session.longTask?.updatedAt,
            onBack: () => onOpenProgress('summary'),
          };
          return view.progressPage === 'tasks' ? (
            <Suspense fallback={<LoadingState variant="panel">正在读取任务…</LoadingState>}>
              <ConversationTasksPage {...detail} />
            </Suspense>
          ) : (
            <TodoHistory {...detail} />
          );
        })()}

        {activeTab === 'subagents' && (() => {
          const child = subagents.activeChild;
          return (
            <div className="agent-workspace">
              <Suspense fallback={<LoadingState variant="panel">正在加载子智能体…</LoadingState>}>
                <SubagentOverview
                  hidden={Boolean(child)}
                  children={subagents.subagentChildren}
                  budget={subagents.subagentBudget}
                  selection={modelSelection}
                  refreshing={subagents.subagentRefreshing}
                  error={subagents.subagentListError}
                  onBack={() => onSelectTab('progress')}
                  onRefresh={() => void subagents.refreshSubagentChildren(true)}
                  onOpenChild={subagents.openAgentTranscript}
                  onDeleteChild={(target) => void subagents.deleteSubagent(target)}
                  onReplyChild={subagents.replySubagentSupervisor}
                  deletingChildKey={subagents.subagentDeletingKey || undefined}
                  replyingChildKey={subagents.subagentReplyingKey || undefined}
                  onReturnMain={onFocusConversation}
                  mode={subagents.subagentOverviewMode}
                  onModeChange={subagents.setSubagentOverviewMode}
                />
                {child && (
                  <SubagentTranscriptView
                    key={child.key}
                    child={child}
                    transcript={subagents.subagentTranscript}
                    loading={subagents.subagentLoading}
                    error={subagents.subagentError}
                    onRetry={() => subagents.openAgentTranscript(child)}
                    stepDisplay={preferences.stepDisplay}
                    stepCollapse={preferences.stepCollapse}
                    showCodeView={preferences.showCodeView}
                    onBackMain={onFocusConversation}
                    onOverview={subagents.openAgentOverview}
                    onOpenFile={onOpenFile}
                  />
                )}
              </Suspense>
            </div>
          );
        })()}
      </div>
    </div>
  );
});
