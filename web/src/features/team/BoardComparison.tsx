import { useState } from 'react';
import { defineComponent, useIsStreaming, useTriggerAction } from '@openuidev/react-lang';
import { ArrowLeftRight, Eye, EyeOff, MessageCirclePlus } from 'lucide-react';
import { z } from 'zod/v4';
import './styles/board-comparison.css';

export const CompareRow = defineComponent({
  name: 'CompareRow',
  props: z.object({ label: z.string(), left: z.string(), right: z.string() }),
  description: 'A criterion and two short, directly comparable readings.',
  component: () => null,
});

export const PairCompare = defineComponent({
  name: 'PairCompare',
  props: z.object({ left: z.string(), right: z.string(), rows: z.array(CompareRow.ref) }),
  description: 'Compare two alternatives on shared criteria with matching rows.',
  component: ({ props }) => {
    const [swapped, swap] = useState(false);
    const [differences, filter] = useState(false);
    const streaming = useIsStreaming();
    const trigger = useTriggerAction();
    const first = swapped ? 'right' : 'left';
    const second = swapped ? 'left' : 'right';
    const rows = Array.isArray(props.rows) ? props.rows.map(row => row?.props)
      .filter(row => typeof row?.label === 'string' && row.label.trim()) : [];
    // Compare only literal non-empty values. Missing information is not agreement.
    const matches = rows.map(row => typeof row.left === 'string' && !!row.left.trim()
      && !/^(?:[-–—…]+|未知|未提供|未说明|未提及|不详|待确认|n\/?a|unknown)$/i.test(row.left.trim())
      && typeof row.right === 'string' && row.left.trim() === row.right.trim());
    const count = matches.filter(Boolean).length;
    const canFilter = !streaming && count > 0 && count < rows.length;
    const filtered = canFilter && differences;
    const comparable = !!props.left && !!props.right;
    const Visibility = filtered ? Eye : EyeOff;

    return <section className="answer-compare" data-swapped={swapped || undefined} aria-label="双栏对比">
      <table>
        <thead><tr>
          <th scope="col"><span>{props[first]}</span></th>
          <th scope="col"><button type="button" aria-label="交换左右两栏" title="交换左右两栏"
            disabled={!comparable} onClick={() => swap(v => !v)}><ArrowLeftRight aria-hidden="true" /></button></th>
          <th scope="col"><span>{props[second]}</span></th>
        </tr></thead>
        <tbody>{rows.map((row, i) => filtered && matches[i] ? null :
          <tr key={i} data-same={matches[i] || undefined}>
            <td>{row[first] || '—'}</td>
            <th scope="row">
              <button type="button" disabled={streaming || !comparable} title={'将关于「' + row.label + '」的追问填入输入框'}
                aria-label={'追问 · ' + row.label}
                onClick={() => trigger('请从「' + row.label + '」的角度，进一步比较「' + props[first] + '」和「' + props[second] + '」。')}>
                {row.label}<MessageCirclePlus aria-hidden="true" />
              </button>
            </th>
            <td>{row[second] || '—'}</td>
          </tr>)}</tbody>
      </table>
      {!streaming && rows.length > 0 && <footer>
        <span aria-live="polite">{filtered ? '显示 ' + (rows.length - count) + ' / ' + rows.length + ' 项' : rows.length + ' 个对比项'}</span>
        {canFilter && <button type="button" aria-pressed={filtered} onClick={() => filter(v => !v)}>
          <Visibility aria-hidden="true" />{filtered ? '显示全部' : '隐藏相同项 · ' + count}
        </button>}
      </footer>}
    </section>;
  },
});
