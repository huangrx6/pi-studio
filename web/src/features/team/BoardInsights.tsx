import { useState } from 'react';
import { defineComponent, useIsStreaming, useTriggerAction } from '@openuidev/react-lang';
import { ChartNoAxesColumn, CircleCheck, CircleDashed, CircleHelp, CircleSlash, CircleX, ClipboardCheck, MessageCirclePlus } from 'lucide-react';
import { z } from 'zod/v4';
import { metricBars, metricDifference } from './board-metrics';
import './styles/board-insights.css';

const checkStates = ['passed', 'failed', 'untested', 'blocked'] as const;
const badges = {
  passed: { label: '通过', Icon: CircleCheck },
  failed: { label: '失败', Icon: CircleX },
  untested: { label: '未测', Icon: CircleDashed },
  blocked: { label: '受阻', Icon: CircleSlash },
  unknown: { label: '待确认', Icon: CircleHelp },
};
type CheckState = keyof typeof badges;

export const CheckItem = defineComponent({
  name: 'CheckItem',
  props: z.object({ label: z.string(), status: z.enum(checkStates), evidence: z.string().optional() }),
  description: 'One reported verification outcome and its evidence.',
  component: () => null,
});

export const CheckReport = defineComponent({
  name: 'CheckReport',
  props: z.object({ title: z.string(), items: z.array(CheckItem.ref) }),
  description: 'Filter reported verification outcomes by status, separate from live task progress.',
  component: ({ props }) => {
    const streaming = useIsStreaming();
    const ask = useTriggerAction();
    const [selection, select] = useState<CheckState>();
    const items = (Array.isArray(props.items) ? props.items : []).flatMap((entry, index) => {
      const item = entry?.props;
      if (typeof item?.label !== 'string' || !item.label.trim()) return [];
      const evidence = typeof item.evidence === 'string' ? item.evidence.trim() : '';
      // A partial or unsupported state must never appear as a successful check.
      const status: CheckState = checkStates.includes(item.status) && evidence ? item.status : 'unknown';
      if (streaming && status === 'unknown') return [];
      return [{ label: item.label, status, evidence, index }];
    });
    const statuses = [...checkStates, 'unknown' as const].map(status => ({
      status, ...badges[status], count: items.filter(item => item.status === status).length,
    })).filter(group => group.count);
    const filter = statuses.length > 1 && statuses.some(s => s.status === selection) ? selection : undefined;
    if (!items.length) return null;
    return <section className="answer-insight answer-checks" aria-label={props.title || '验证结果'}>
      <header>
        <h4><ClipboardCheck aria-hidden="true" />{props.title || '验证结果'}</h4>
        <div role="group" aria-label="筛选验证状态">
          {statuses.length > 1 && <button type="button" aria-pressed={!filter} onClick={() => select(undefined)}>
            全部 <b>{items.length}</b>
          </button>}
          {statuses.map(({ status, Icon, label, count }) => <button type="button" key={status} data-state={status}
            disabled={statuses.length === 1} aria-pressed={filter === status}
            onClick={() => select(filter === status ? undefined : status)}>
            <Icon aria-hidden="true" />{label} <b>{count}</b>
          </button>)}
        </div>
      </header>
      <div className="answer-check-track" aria-hidden="true">
        {statuses.map(group => <span key={group.status} data-state={group.status}
          data-dim={!!filter && filter !== group.status || undefined} style={{ flex: group.count }} />)}
      </div>
      <div className="answer-insight-grid" aria-live="polite">
        {items.filter(item => !filter || item.status === filter).map(({ label, status, evidence, index }) => {
          const { Icon, label: state } = badges[status];
          return <article key={index} data-state={status}>
            <div><Icon aria-hidden="true" /><strong>{label}</strong><span>{state}</span>
              <button type="button" aria-label={'追问 · ' + label} disabled={streaming} title="将追问填入输入框"
                onClick={() => ask('关于「' + label + '」的验证结果（' + state + '），请详细解释依据和下一步建议。')}>
                <MessageCirclePlus aria-hidden="true" />
              </button>
            </div>
            <p>{evidence || '未提供依据'}</p>
          </article>;
        })}
      </div>
    </section>;
  },
});

export const MetricChange = defineComponent({
  name: 'MetricChange',
  // The positional parser drops an entire item for null in a required slot.
  // Mark both readings optional as well as nullable so the known side survives.
  props: z.object({ label: z.string(), before: z.number().nullish(), after: z.number().nullish(), unit: z.string() }),
  description: 'Two readings of one metric using the same unit. Missing readings are null.',
  component: () => null,
});

export const MetricCompare = defineComponent({
  name: 'MetricCompare',
  props: z.object({
    beforeLabel: z.string(),
    afterLabel: z.string(),
    items: z.array(MetricChange.ref),
    title: z.string().nullish(),
  }),
  description: 'Compare numeric measures across two versions or periods with calculated differences.',
  component: ({ props }) => {
    const [relative, setRelative] = useState(false);
    const streaming = useIsStreaming();
    const items = Array.isArray(props.items) ? props.items.map(item => item?.props)
      .filter(item => typeof item?.label === 'string' && item.label.trim() && (!streaming || typeof item.unit === 'string')) : [];
    if (!items.length) return null;
    const heading = typeof props.title === 'string' && props.title.trim() ? props.title.trim() : '指标对比';
    return <section className="answer-insight answer-metrics" aria-label={heading}>
      <header>
        <h4><ChartNoAxesColumn aria-hidden="true" />{heading}<small>各项独立刻度</small></h4>
        <div role="group" aria-label="变化方式">
          <button type="button" aria-pressed={!relative} onClick={() => setRelative(false)}>差值</button>
          <button type="button" aria-pressed={relative} onClick={() => setRelative(true)}>变化率</button>
        </div>
      </header>
      <div className="answer-insight-grid" aria-live="polite">
        {items.map((item, index) => {
          const before = item.before != null && Number.isFinite(item.before) ? item.before : null;
          const after = item.after != null && Number.isFinite(item.after) ? item.after : null;
          const unit = typeof item.unit === 'string' ? item.unit.trim() : '';
          const bars = metricBars(before, after);
          const diffSign = before !== null && after !== null
            ? (after > before ? 'pos' : after < before ? 'neg' : 'zero')
            : undefined;
          return <article key={index}>
            <div><strong>{item.label}</strong><b data-sign={diffSign}>{metricDifference(before, after, unit, relative)}</b></div>
            <dl>{(['before', 'after'] as const).map(side => {
              const value = side === 'before' ? before : after;
              return <div key={side}>
                <dt>{side === 'before' ? props.beforeLabel : props.afterLabel}</dt>
                <dd>
                  <span aria-hidden="true">{value !== null && <><i style={{ left: bars.zero }} /><b style={bars[side]} /></>}</span>
                  <span>{value === null ? '缺测' : value + (unit && !/^[%％]/.test(unit) ? ' ' : '') + unit}</span>
                </dd>
              </div>;
            })}</dl>
          </article>;
        })}
      </div>
    </section>;
  },
});
