import { useState } from 'react';
import { BookOpen, Check, ChevronDown, Circle, CircleAlert, Cog, FileText, FlaskConical, Lightbulb, LoaderCircle, Pause } from 'lucide-react';
import { ProgressLinks } from './ProgressLinks';
import { progressSteps, progressStart, type ProgressTodo } from './board-progress';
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
  const { taskSteps, callSteps } = progressSteps(todos, tools, live);
  const [calls, showCalls] = useState(false);
  const both = taskSteps.length > 0 && callSteps.length > 0;
  const tasks = taskSteps.length > 0 && (!both || !calls);
  const steps = tasks ? taskSteps : callSteps;
  const [focused, focusStep] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  if (!steps.length && !activity) return null;
  const failed = steps.findIndex(s => s.state === 'failed');
  const done = taskSteps.filter(s => s.state === 'done').length;
  const failures = callSteps.reduce((n, s) => n + (s.state === 'failed' ? s.count : 0), 0);
  const failedTask = taskSteps.some(s => s.state === 'failed');
  const checking = !tasks && steps.some(s => ['运行测试', '检查与构建'].includes(s.label));
  const editing = tools.some(t => ['edit', 'write', 'patch'].includes(t.name));
  const complete = steps.length > 0 && steps.every(s => s.state === 'done');
  const current = steps.find(s => s.state === 'running');
  const stopped = !live && (activity === '执行中断' || activity === '已停止' || activity === '已取消');
  const tone = stopped ? 'stopped' : failed >= 0 || activity === '执行失败' ? 'issue'
    : complete && !live ? 'complete' : checking ? 'check'
    : tasks || editing ? 'work' : steps.length ? 'read' : 'idea';
  const Icon = { stopped: Pause, complete: Check, read: BookOpen, issue: CircleAlert, check: FlaskConical, work: Cog, idea: Lightbulb }[tone];
  const fallback = tasks ? '任务进展' : checking ? '执行与检查' : '执行过程';
  const activeForm = live ? current?.activeForm : undefined;
  const title = activeForm || (activity && activity !== '正在处理' ? activity
    : live && current && tasks ? current.label
    : !steps.length ? activity : complete ? (tasks ? '任务已完成' : '工具调用已完成') : fallback);
  const count = steps.length;
  const start = expanded ? 0 : progressStart(steps);
  const shown = expanded ? steps : steps.slice(start, start + 5);
  const selected = shown.find(step => step.key === focused);
  const switchView = (next: boolean) => {
    if (next === calls) return;
    showCalls(next);
    setExpanded(false);
    focusStep(undefined);
  };
  const files = selected?.callIndex != null ? [...new Set(tools
    .slice(selected.callIndex, selected.callIndex + selected.count).map(t => t.file).filter(Boolean))] : [];
  const invocation = selected?.callIndex == null ? undefined
    : selected.count > 1 ? selected.count + ' 次调用' : '第 ' + (selected.callIndex + 1) + ' 次调用';
  const titleFile = activeForm ? undefined : activityFile;
  const compact = !live && count === 1;
  const summary = tone === 'complete' && !failedTask && !failures && count >= 2 && count <= 4;
  return <section className="progress-diagram" data-tone={tone} data-live={live || undefined}
    data-calls={!tasks || undefined} data-expanded={expanded || undefined}
    data-single={compact || undefined} data-summary={summary || undefined} aria-label="执行进度">
    <div className="progress-root">
      <span className="progress-symbol" aria-hidden="true">
        <Icon />
        {tasks && <svg className="progress-dial" viewBox="0 0 48 48">
          <circle cx="24" cy="24" r="22" />
          <circle cx="24" cy="24" r="22" pathLength="1" strokeDasharray="1"
            strokeDashoffset={1 - done / count} />
        </svg>}
      </span>
      <h4 aria-live={live ? 'polite' : 'off'} title={[title, titleFile].filter(Boolean).join(' · ')}>
        <span>{title}</span>
        {titleFile && <code>{titleFile}</code>}
      </h4>
      {both ? <div className="progress-switch" role="group" aria-label="进度视图">
        <button type="button" aria-pressed={tasks} onClick={() => switchView(false)}>
          任务 {done}/{taskSteps.length}{failedTask && <CircleAlert aria-label="有失败任务" />}
        </button>
        <button type="button" aria-pressed={!tasks} onClick={() => switchView(true)}>
          {tools.length} 次调用{failures > 0 && <span>· {failures} 次失败</span>}
        </button>
      </div> : tasks ? <span>{done} / {count} 项完成</span> : tools.length > 0 && <span>{tools.length} 次调用</span>}
      {count > 5 && (
        <button type="button" aria-expanded={expanded} onClick={() => { focusStep(undefined); setExpanded(v => !v); }}>
          {expanded ? '收起' : '展开全部'}<ChevronDown aria-hidden="true" />
          {!expanded && steps.some((step, i) => step.state === 'failed' && (i < start || i >= start + 5))
            && <CircleAlert aria-label="有未显示的失败记录" />}
        </button>)}
    </div>
    {!compact && <ProgressLinks key={tasks ? 'tasks' : 'calls'} steps={shown} all={steps} live={live} />}
    {count > 0 && <ol className="progress-leaves">
      {shown.map(({ key, label, state, count, callIndex }) => {
        const StatusIcon = statusIcons[state];
        const file = callIndex != null && count === 1 ? tools[callIndex]?.file : undefined;
        const description = [label, file, statusLabels[state], count > 1 && count + ' 次调用'].filter(Boolean).join(' · ');
        return <li key={key} data-state={state}>
          <button type="button" title={description} aria-label={description}
            aria-expanded={focused === key}
            onClick={() => focusStep(focused === key ? undefined : key)}>
            <StatusIcon aria-hidden="true" />
            <span className="progress-label">{label}</span>
            {count > 1 && <small>×{count}</small>}
          </button>
        </li>;
      })}
    </ol>}
    {selected && <div className="progress-inspect" role="status">
      {files.length ? <div className="progress-files">
        {files.map(file => <code key={file}><FileText aria-hidden="true" />{file}</code>)}
      </div> : <strong>{selected.label}</strong>}
      <span>{[invocation, statusLabels[selected.state]].filter(Boolean).join(' · ')}</span>
    </div>}
  </section>;
}
