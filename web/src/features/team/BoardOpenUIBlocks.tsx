import { useId, useState, type ReactNode } from 'react';
import { defineComponent, useIsStreaming, useTriggerAction, type ComponentRenderProps } from '@openuidev/react-lang';
import { ArrowDown, ArrowUp, ArrowUpDown, ArrowUpRight, ChartLine, ChevronLeft, ChevronRight, Columns2, GitFork, Maximize2, PanelTop, Search } from 'lucide-react';
import { z } from 'zod/v4';
import { Markdown } from '../../shared/markdown/Markdown';
import { orderedRows, type BoardColumn } from './board-table';
import { BoardTrend } from './BoardTrend';
import type { ChartSeries } from './board-trend';

export const BranchItem = defineComponent({
  name: 'BranchItem',
  props: z.object({ label: z.string(), detail: z.string() }),
  description: 'One branch and its explanation.',
  component: () => null,
});

export const BranchMap = defineComponent({
  name: 'BranchMap',
  props: z.object({ title: z.string(), items: z.array(BranchItem.ref) }),
  description: 'Explore outcomes branching from a common condition.',
  component: ({ props }) => {
    const [choice, select] = useState(0);
    const [overview, showOverview] = useState(false);
    const id = useId();
    // During streaming the title can arrive before any BranchItem resolves.
    const branches = Array.isArray(props.items) ? props.items.map(item => item?.props)
      .filter(item => typeof item?.label === 'string' && item.label.trim()) : [];
    const index = choice < branches.length ? choice : 0;
    const active = branches[index];
    const all = overview && branches.length > 1;
    const Mode = all ? PanelTop : Columns2;
    return <section className="answer-map" aria-label={props.title}>
      <div className="answer-map-head">
        <h4><GitFork aria-hidden="true" />{props.title}</h4>
        {branches.length > 1 && <button type="button" aria-controls={id}
          onClick={() => showOverview(!all)}>
          <Mode aria-hidden="true" />{all ? '单项查看' : '并排查看'}
        </button>}
      </div>
      <div id={id}>
        {all ? <div className="answer-map-grid" data-three={branches.length === 3 || undefined}>
          {branches.map(({ label, detail }, i) => <section key={i}>
            <button type="button" aria-label={'单独查看 · ' + label} onClick={() => {
              select(i);
              showOverview(false);
              requestAnimationFrame(() => document.getElementById(id)?.querySelectorAll<HTMLButtonElement>('.answer-map-paths button')[i]?.focus());
            }}>{label}<Maximize2 aria-hidden="true" /></button>
            {typeof detail === 'string' && <Markdown>{detail}</Markdown>}
          </section>)}
        </div> : <>
          {!!branches.length && <div className="answer-map-paths" data-many={branches.length > 5 || undefined}>
            {branches.map((branch, i) => <button type="button" key={i}
              aria-pressed={i === index} aria-controls={id + '-detail'} onClick={() => select(i)}
              onKeyDown={e => {
                const delta = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 0;
                if (!delta) return;
                e.preventDefault();
                e.stopPropagation();
                const next = (i + delta + branches.length) % branches.length;
                select(next);
                e.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
              }}>{branch.label}</button>)}
          </div>}
          <div id={id + '-detail'} className="answer-map-detail" aria-live="polite">
            {typeof active?.detail === 'string' && <Markdown>{active.detail}</Markdown>}
          </div>
        </>}
      </div>
    </section>;
  },
});

type FollowInput = { items?: { props?: { text?: string } }[] };

export function BoardFollowUps({ props }: ComponentRenderProps<FollowInput>) {
  const trigger = useTriggerAction();
  const streaming = useIsStreaming();
  const items = Array.isArray(props.items) ? props.items.map(i => i?.props?.text)
    .filter((t): t is string => typeof t === 'string' && !!t.trim()) : [];
  if (!items.length) return null;
  return <div className="answer-follow" role="group" aria-label="继续追问">
    {items.map((text, i) => <button type="button" key={i} disabled={streaming} onClick={() => trigger(text)}
      title="将追问填入输入框">{text}<ArrowUpRight aria-hidden="true" /></button>)}
  </div>;
}

const pageSize = 8;
type TableInput = { columns?: { props?: BoardColumn }[] };

export function BoardTable({ props, renderNode }: ComponentRenderProps<TableInput>) {
  const [sort, setSort] = useState<{ column: number; descending: boolean }>();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const columns = Array.isArray(props.columns) ? props.columns.map(c => c?.props)
    .filter((c): c is BoardColumn => !!c && Array.isArray(c.data)) : [];
  if (!columns.length) return null;
  const rows = orderedRows(columns, search, sort);
  const pages = Math.ceil(rows.length / pageSize);
  const at = Math.min(page, Math.max(0, pages - 1));
  const start = at * pageSize;
  return <section className="answer-table">
    {columns.some(c => c.data.length > pageSize) && <label>
      <Search aria-hidden="true" /><input type="search" aria-label="筛选表格" placeholder="筛选表格" value={search}
        onChange={e => { setSearch(e.target.value); setPage(0); }} />
      <span>{rows.length} 行</span>
    </label>}
    <div className="answer-table-scroll">
      <table>
        <thead><tr>{columns.map((column, i) => {
          const selected = sort?.column === i;
          const Icon = !selected ? ArrowUpDown : sort.descending ? ArrowDown : ArrowUp;
          const sortable = column.type !== 'action' && !column.data.some(v => v != null && typeof v === 'object');
          return <th key={i} data-type={column.type}
            aria-sort={selected ? sort.descending ? 'descending' : 'ascending' : undefined}>
            {sortable ? <button type="button" title="升序、降序、恢复原序" onClick={() => {
              setSort(selected && sort.descending ? undefined : { column: i, descending: selected });
              setPage(0);
            }}>{column.label}<Icon aria-hidden="true" /></button> : column.label}
          </th>;
        })}</tr></thead>
        <tbody>{rows.slice(start, start + pageSize).map(row => <tr key={row}>
          {columns.map((c, i) => {
            const value = c.data[row];
            return <td key={i} data-type={c.type}>{value == null ? '—'
              : typeof value === 'object' ? renderNode(value) : String(value)}</td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {!rows.length && search && <p role="status">没有匹配的行</p>}
    {pages > 1 && <footer>
      <button type="button" aria-label="上一页" disabled={at === 0} onClick={() => setPage(at - 1)}><ChevronLeft /></button>
      <span aria-live="polite">{at + 1} / {pages}</span>
      <button type="button" aria-label="下一页" disabled={at + 1 >= pages} onClick={() => setPage(at + 1)}><ChevronRight /></button>
    </footer>}
  </section>;
}

type ChartProps = {
  labels?: string[];
  series?: { props?: { category?: string; values?: (number | null)[] } }[];
  values?: number[];
  xLabel?: string;
  yLabel?: string;
  height?: number;
  variant?: string;
};

// Reuse the chart's own values. Never ask the model to transcribe a second
// copy of the data, and leave incomplete or alternative SDK formats alone.
export function ChartViews({ props, renderNode, children, chartType }: ComponentRenderProps<ChartProps> & { children: ReactNode; chartType: string }) {
  const [data, setData] = useState(false);
  const [selection, select] = useState<number>();
  const streaming = useIsStreaming();
  const { labels, series, values } = props;
  const datasets = Array.isArray(values) ? [{ category: props.yLabel || '数值', values }]
    : Array.isArray(series) ? series.map(s => s?.props) : [];
  if (!Array.isArray(labels) || !labels.length || !datasets.length || !datasets.every((s): s is ChartSeries =>
    typeof s?.category === 'string' && Array.isArray(s.values))) {
    return children;
  }
  const columns = [
    { props: { label: props.xLabel || '类别', data: labels } },
    ...datasets.map(s => ({ props: { label: s.category, data: s.values, type: 'number' as const } })),
  ];
  const table = <BoardTable props={{ columns }} renderNode={renderNode} />;
  const mismatched = datasets.some(s => s.values.length !== labels.length);
  // The SDK flattens a series name into a row key. Duplicate keys would
  // silently hide one series, or replace the category axis.
  const names = datasets.map(s => s.category);
  const collision = Array.isArray(series) && new Set(['category', ...names]).size !== names.length + 1;
  const overlapping = chartType === 'LineChart' && new Set(labels).size !== labels.length;
  if (mismatched || collision || overlapping) {
    if (streaming) return children;
    const issue = mismatched ? '标签与数据数量不一致' : collision ? '序列名称有冲突' : '横轴标签重复';
    return <section className="answer-chart">
      <p role="status">{issue}，已保留原始数据。</p>
      {table}
    </section>;
  }
  const inspect = chartType === 'LineChart' && !streaming && labels.length > 1
    && labels.every(label => typeof label === 'string' && label.trim())
    && datasets.every(s => s.values.every(v => v === null || Number.isFinite(v)));
  return <section className="answer-chart">
    <div className="answer-chart-tools">
      {inspect && <span><ChartLine aria-hidden="true" />{[props.xLabel, props.yLabel].filter(Boolean).join(' · ') || '相邻变化'}</span>}
      <div role="group" aria-label="图表视图">
        <button type="button" aria-pressed={!data} onClick={() => setData(false)}>图表</button>
        <button type="button" aria-pressed={data} onClick={() => setData(true)}>数据</button>
      </div>
    </div>
    {data ? table : inspect ? <BoardTrend selection={selection} select={select} labels={labels} series={datasets}
      height={props.height} variant={props.variant === 'natural' || props.variant === 'step' ? props.variant : 'linear'} /> : children}
  </section>;
}
