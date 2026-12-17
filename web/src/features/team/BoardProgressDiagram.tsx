import { useState } from 'react';
import {
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  FileCode2,
  LoaderCircle,
  Pause,
  Search,
  Terminal,
} from 'lucide-react';
import { progressSteps, summarizeBoardTools, type ProgressTodo } from './board-progress';
import type { ReadingToolActivity } from './board-reading';
import './styles/board-progress.css';

const statusIcons = { done: Check, running: LoaderCircle, idle: Circle, failed: CircleAlert, stopped: Pause };
const statusLabels = { done: '已完成', running: '进行中', idle: '待处理', failed: '失败', stopped: '已停止' };

export function BoardProgressDiagram({ todos, tools, live, activity, activityFile }: {
  todos?: ProgressTodo[];
  tools: ReadingToolActivity[];
  live: boolean;
  activity?: string;
  activityFile?: string;
}) {
  const { taskSteps } = progressSteps(todos, tools, live);
  const summary = summarizeBoardTools(tools);
  const [expanded, setExpanded] = useState(false);

  const hasTasks = taskSteps.length > 0;
  const hasTools = summary.totalCalls > 0;
  if (!hasTasks && !hasTools && !activity) return null;

  const done = taskSteps.filter(s => s.state === 'done').length;
  const currentTask = taskSteps.find(s => s.state === 'running');
  const failedTask = taskSteps.some(s => s.state === 'failed');
  const stopped = !live && (activity === '执行中断' || activity === '已停止' || activity === '已取消');
  const isError = !stopped && (failedTask || activity === '执行失败');
  const allTasksDone = hasTasks && done === taskSteps.length;
  const tone = stopped
    ? 'stopped'
    : isError
      ? 'issue'
      : live
        ? 'running'
        : allTasksDone || (!hasTasks && summary.failedCount === 0)
          ? 'complete'
          : 'neutral';

  const activeForm = live ? currentTask?.activeForm : undefined;
  const primaryTitle = activeForm
    || (live && currentTask ? currentTask.label : undefined)
    || (stopped ? (activity || '已停止') : undefined)
    || (isError ? (activity || '执行失败') : undefined)
    || (allTasksDone ? `已完成全部 ${taskSteps.length} 项任务` : undefined)
    || (hasTasks ? `任务进度 ${done}/${taskSteps.length}` : undefined)
    || (live && activity ? activity : undefined)
    || (summary.summaryLine || activity || '执行记录');

  const subtitle = (live && activeFileOrSummary(activeForm ? undefined : activityFile, summary.summaryLine))
    || (!live && hasTasks && summary.summaryLine ? summary.summaryLine : undefined);

  const canExpand = hasTasks || hasTools;
  const HeaderIcon = live
    ? LoaderCircle
    : tone === 'stopped'
      ? Pause
      : tone === 'issue'
        ? CircleAlert
        : Check;

  return (
    <section
      className="progress-diagram"
      data-tone={tone}
      data-live={live || undefined}
      data-expanded={expanded || undefined}
      aria-label="执行进度"
    >
      <div className="progress-root">
        <span className="progress-symbol" aria-hidden="true">
          <HeaderIcon size={14} className={live ? 'progress-spin' : undefined} />
        </span>
        <div className="progress-heading" title={[primaryTitle, subtitle].filter(Boolean).join(' · ')}>
          <span className="progress-title">{primaryTitle}</span>
          {subtitle && <span className="progress-subtitle">{subtitle}</span>}
        </div>
        <div className="progress-badges">
          {hasTasks && (
            <span className="progress-chip">
              任务 {done}/{taskSteps.length}
            </span>
          )}
          {summary.failedCount > 0 && (
            <span className="progress-chip is-danger" title={`执行过程中有 ${summary.failedCount} 次调用失败`}>
              <CircleAlert size={11} aria-hidden="true" />
              {summary.failedCount} 失败
            </span>
          )}
          {canExpand && (
            <button
              type="button"
              className="progress-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded(v => !v)}
            >
              <span>{expanded ? '收起' : '详情'}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {expanded && canExpand && (
        <div className="progress-drawer">
          {hasTasks && (
            <ol className="progress-task-list" aria-label="任务清单">
              {taskSteps.map(step => {
                const StatusIcon = statusIcons[step.state];
                return (
                  <li key={step.key} data-state={step.state}>
                    <StatusIcon size={13} className={step.state === 'running' ? 'progress-spin' : undefined} aria-hidden="true" />
                    <span className="progress-task-label">{step.label}</span>
                    <span className="progress-task-state">{statusLabels[step.state]}</span>
                  </li>
                );
              })}
            </ol>
          )}

          {summary.failedItems.length > 0 && (
            <div className="progress-failures">
              <div className="progress-section-label">失败记录（{summary.failedCount}）</div>
              <ul>
                {summary.failedItems.map(item => (
                  <li key={item.key}>
                    <CircleAlert size={12} aria-hidden="true" />
                    <span>{item.label}</span>
                    {item.target && <code>{item.target}</code>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {hasTools && (
            <div className="progress-buckets">
              {summary.editCount > 0 && (
                <div className="progress-bucket">
                  <FileCode2 size={13} aria-hidden="true" />
                  <strong>改动 {summary.editedFiles.length || summary.editCount}</strong>
                  {summary.editedFiles.length > 0 && (
                    <span className="progress-bucket-files" title={summary.editedFiles.join(', ')}>
                      {summary.editedFiles.slice(0, 5).join('、')}
                      {summary.editedFiles.length > 5 ? ` 等 ${summary.editedFiles.length} 个文件` : ''}
                    </span>
                  )}
                </div>
              )}
              {summary.checkCount > 0 && (
                <div className="progress-bucket">
                  <Terminal size={13} aria-hidden="true" />
                  <strong>命令 {summary.checkCount} 次</strong>
                  {summary.checkFailedCount > 0 && (
                    <span className="progress-bucket-warn">（{summary.checkFailedCount} 次失败）</span>
                  )}
                </div>
              )}
              {summary.readCount > 0 && (
                <div className="progress-bucket">
                  <Search size={13} aria-hidden="true" />
                  <strong>查阅与检索 {summary.readCount} 次</strong>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function activeFileOrSummary(file?: string, summaryLine?: string): string | undefined {
  if (file) return file;
  return summaryLine || undefined;
}
