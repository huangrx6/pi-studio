import { LoadingState } from '../../shared/ui/LoadingState';
import { useEffect, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { Select } from '../../shared/ui/Select';
import type { BrowserBatchCondition, BrowserBatchRun, BrowserBatchStatus, BrowserBatchStep } from '../../types/browser-timeline';
import './styles/browser-batch-timeline.css';

type TimelineState = {
  tabId: string;
  webContentsId: number;
  batches?: BrowserBatchRun[];
  latest?: BrowserBatchStatus;
  error?: boolean;
};

export function useBrowserBatchTimeline(tabId: string, webContentsId: number | null, visible: boolean, open: boolean) {
  const [state, setState] = useState<TimelineState>();
  useEffect(() => {
    const read = window.piApi.browserBatchTimeline;
    if (!visible || !webContentsId || !read) return;
    let active = true;
    let inFlight = false;
    let invalidated = false;
    let receivedStatus = false;
    const identity = { tabId, webContentsId };
    const refresh = () => {
      if (inFlight) {
        invalidated = true;
        return;
      }
      inFlight = true;
      const request = read(tabId);
      void request.then(snapshot => {
        if (!active || (snapshot && snapshot.webContentsId !== webContentsId)) return;
        const batches = snapshot?.batches ?? [];
        setState(previous => ({
          ...identity,
          batches,
          latest: receivedStatus && !open ? previous?.latest : batches[0]?.status,
        }));
      }).catch(() => {
        if (active && open) setState({ ...identity, error: true });
      }).finally(() => {
        inFlight = false;
        if (active && invalidated) {
          invalidated = false;
          refresh();
        }
      });
    };
    const stop = window.piApi.onBrowserEvent(event => {
      if (event.type !== 'batch-timeline' || event.tabId !== tabId || event.webContentsId !== webContentsId) return;
      receivedStatus = true;
      setState(previous => ({
        ...(previous?.webContentsId === webContentsId && previous.tabId === tabId ? previous : identity),
        latest: event.batchStatus,
      }));
      if (open) refresh();
    });
    refresh();
    return () => { active = false; stop(); };
  }, [tabId, webContentsId, visible, open]);
  return state?.tabId === tabId && state.webContentsId === webContentsId ? state : undefined;
}

const batchLabels: Record<BrowserBatchStatus, string> = {
  running: '进行中', completed: '已完成', failed: '有失败', unconfirmed: '结果未确认',
};
const stepLabels: Record<BrowserBatchStep['status'], string> = {
  running: '进行中', ok: '已完成', confirmed: '结果已确认', failed: '失败', unconfirmed: '结果未确认',
};
const actionLabels: Record<BrowserBatchStep['action'], string> = {
  click: '点击', hover: '悬停', type: '输入', select: '选择', press: '按键', scroll: '滚动', wait: '等待', viewport: '调整视口',
};
const phaseLabels: Record<BrowserBatchStep['phases'][number]['phase'], string> = {
  preflight: '权限与页面预检',
  wait: '定位与等待',
  baseline: '结果基线检查',
  recheck: '文档复核',
  action: '执行动作',
  probe: '点击命中检查',
  verify: '结果验证',
};
const targetLabels: Record<BrowserBatchStep['target']['kind'], string> = {
  semantic: '语义定位', ref: '元素编号', fields: '表单字段', selector: '选择器', focused: '当前焦点', page: '当前页面',
};
const inputLabels: Record<BrowserBatchStep['input'], string> = {
  not_applicable: '无需输入', not_dispatched: '未发送', dispatched: '已发送', unknown: '可能已发送',
};
const checkLabels: Record<BrowserBatchCondition['checks'][number], string> = {
  selector: '元素匹配', textIncludes: '文本出现', textGone: '文本消失', urlIncludes: '网址匹配',
  ref: '元素编号可用', networkIdle: '网络空闲',
};
const errorLabels: Record<string, string> = {
  browser_target_blocked: '目标被遮挡或无法接收点击',
  browser_target_not_visible: '目标不可见或不在视口内',
  browser_target_unavailable: '控件不可操作',
  browser_ref_stale: '元素编号已失效',
  browser_ref_required: '缺少元素编号',
  browser_locator_ambiguous: '匹配了多个目标',
  browser_locator_invalid: '定位条件无效',
  browser_condition_invalid: '观察条件无效',
  browser_precondition_timeout: '等待就绪超时',
  browser_wait_timeout: '等待超时',
  browser_baseline_timeout: '等待结果基线超时',
  browser_confirmation_timeout: '等待结果超时',
  browser_confirmation_required: '需要设置结果验证条件',
  browser_condition_already_met: '执行前结果条件已经成立',
  browser_document_changed: '页面已导航',
  browser_frame_focus_changed: '框内焦点已经变化',
  browser_frame_scope_mismatch: '字段不在同一框内文档',
  browser_selection_unconfirmed: '控件未保留所选值',
  browser_key_unsupported: '按键不受支持',
  paused_by_user: '用户已接管',
  site_policy_ask: '需要站点授权',
  site_policy_deny: '站点策略已拒绝',
};
const waitReasons: Record<string, string> = {
  selector_missing: '匹配元素尚未出现',
  url_not_matched: '网址尚未匹配',
  text_missing: '期望文本尚未出现',
  text_still_present: '文本尚未消失',
  page_loading: '页面仍在加载',
  page_navigating: '页面正在导航',
  target_missing: '目标尚未出现',
  target_hidden: '目标尚不可见',
  target_disabled: '目标尚未启用',
};
const timeLabel = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false,
});

function describeError(code?: string, reason?: string) {
  if (!code) return '';
  return [errorLabels[code] ?? '动作执行失败', reason && waitReasons[reason]].filter(Boolean).join(' · ');
}

function describeCondition(condition: BrowserBatchCondition | undefined, fallback: string) {
  if (!condition) return fallback;
  const checks = condition.checks.map(check => checkLabels[check]).join('、') || '目标就绪';
  return `${checks} · 最长 ${condition.timeoutMs / 1000} 秒`;
}

function TimelineStep({ step }: { step: BrowserBatchStep }) {
  // Probe is nested inside action; use the more specific failure for the row.
  const failed = step.phases.filter(phase => phase.status === 'failed').at(-1);
  const running = step.phases.filter(phase => phase.status === 'running').at(-1);
  const activePhase = failed ?? running;
  const issue = failed ? describeError(failed.code, failed.reason) : describeError(step.code);
  return <li>
    <details className="browser-timeline-step" data-status={step.status}>
      <summary>
        <ChevronRight className="browser-timeline-chevron" aria-hidden="true" />
        <span className="browser-timeline-step-main">
          <strong>第 {step.step} 步 · {actionLabels[step.action]}</strong>
          {(activePhase || issue) && <small data-testid="browser-timeline-blocker">
            {[activePhase && phaseLabels[activePhase.phase], issue].filter(Boolean).join(' · ')}
          </small>}
        </span>
        <span className="browser-timeline-status" data-status={step.status}>{stepLabels[step.status]}</span>
      </summary>
      <div className="browser-timeline-step-body">
        <dl className="browser-timeline-facts">
          <dt>定位</dt><dd>{targetLabels[step.target.kind]}{step.target.ref && <> · <code>{step.target.ref}</code></>}</dd>
          <dt>范围</dt><dd>{step.scope === 'frame' ? 'iframe 内' : '当前页面'}</dd>
          <dt>等待</dt><dd>{describeCondition(step.wait, step.action === 'wait' ? '等待动作' : '无单独等待条件')}</dd>
          <dt>输入</dt><dd>{inputLabels[step.input]}</dd>
          <dt>验证</dt><dd>{describeCondition(step.expect, '未设置结果条件')}</dd>
          <dt>总耗时</dt><dd>{step.status === 'running' ? '计时中' : `${step.durationMs} ms`}</dd>
        </dl>
        {step.phases.length > 0 && <ol className="browser-timeline-phases" aria-label="动作阶段">
          {step.phases.map((phase, index) => <li key={`${phase.phase}:${index}`} data-status={phase.status}>
            <span>{phaseLabels[phase.phase]}</span>
            <small>{phase.status === 'running' ? '进行中' : `${phase.status === 'failed' ? '失败' : '完成'} · ${phase.durationMs} ms`}</small>
            {phase.code && <span className="browser-timeline-phase-error">
              {describeError(phase.code, phase.reason)} <code>{phase.code}</code>
            </span>}
          </li>)}
        </ol>}
        {step.code && !failed && <p className="browser-timeline-phase-error">{issue} <code>{step.code}</code></p>}
      </div>
    </details>
  </li>;
}

export function BrowserBatchTimeline({ id, state, loading, onClose }: {
  id: string;
  state?: TimelineState;
  loading: boolean;
  onClose: () => void;
}) {
  const [selection, select] = useState<number>();
  const batches = state?.batches ?? [];
  const current = batches.find(batch => batch.id === selection) ?? batches[0];
  return <aside id={id} className="browser-timeline" aria-labelledby={`${id}-title`} onKeyDown={(event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    }
  }}>
    <header className="browser-timeline-header">
      <h2 id={`${id}-title`}>操作时间线</h2>
      <button type="button" className="icon-button" aria-label="关闭操作时间线" title="关闭" onClick={onClose}><X aria-hidden="true" /></button>
    </header>
    {current ? <>
      <div className="browser-timeline-picker">
        <span>操作批次</span>
        <Select label="操作批次" menuClassName="browser-timeline-picker-menu"
          value={String(current.id)} onChange={value => select(Number(value))}
          options={batches.map(batch => ({
            value: String(batch.id),
            label: timeLabel.format(batch.startedAt),
            description: batchLabels[batch.status],
          }))} />
      </div>
      <div className="browser-timeline-run" role="status">
        <span className="browser-timeline-status" data-status={current.status}>{batchLabels[current.status]}</span>
        <span>{current.steps.length}/{current.total} 步{current.status !== 'running' && current.steps.length < current.total
          ? ` · ${current.total - current.steps.length} 步已跳过` : ''}</span>
      </div>
      {current.status === 'unconfirmed' && <p className="browser-timeline-notice">批次已停止。请先在页面核对结果，避免重复提交。</p>}
      <ol className="browser-timeline-steps" aria-label="操作步骤" key={current.id}>
        {current.steps.map(step => <TimelineStep key={step.step} step={step} />)}
      </ol>
    </> : loading && !state?.error ? <LoadingState className="browser-timeline-empty" variant="section">正在读取操作记录…</LoadingState>
      : <p className="browser-timeline-empty" role="status">
      {state?.error ? '暂时无法读取操作记录' : '此标签页暂无批量操作'}
    </p>}
  </aside>;
}
