/**
 * 上下文窗口指示器：输入区内置的“已用 / 窗口”百分比与构成面板。
 *
 * 读取会话最新的真实用量读数（`contextUsage`）、主进程返回的模型窗口与全局自动压缩策略
 * （`pi:context-policy`）、最近请求的分区统计（`latestTrace.stats`）以及共享会话指标中的
 * 压缩次数。真正的压缩发生在 Durable，界面只负责展示当前窗口容量与手动触发压缩。
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Minimize2 } from 'lucide-react';
import { LoadingIndicator } from '../../../shared/ui/LoadingState';
import type { RequestTrace } from '../../../types/chat-types';
import { useSessionMetrics } from '../../usage/use-session-metrics';
import {
  buildContextBreakdown,
  compactTokens,
  contextUsagePresentation,
  type ContextPolicy,
  type ContextUsage,
} from './context-usage';
export type { ContextPolicy } from './context-usage';
import { InfoHint } from '../../../shared/ui/InfoHint';
import { computeAnchoredPopoverPlacement, PopoverSurface } from '../../../shared/ui/PopoverSurface';
import '../styles/context-usage.css';

const RING_RADIUS = 7;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

function formatPct(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0.0%';
  if (value >= 99.95) return '100%';
  return `${value.toFixed(1)}%`;
}

export function ContextUsageChip({
  sessionId,
  usage,
  policy,
  latestTrace,
  compacting,
  disabled,
  compact = false,
  align = 'left',
  onCompact,
  onOpenPolicySettings,
}: {
  sessionId?: string;
  usage: ContextUsage | null;
  policy: ContextPolicy | null;
  latestTrace?: Pick<RequestTrace, 'stats'>;
  compacting: boolean;
  disabled: boolean;
  compact?: boolean;
  align?: 'left' | 'right';
  onCompact: () => void;
  onOpenPolicySettings?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ below: false, maxHeight: 560 });
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const prevCompacting = useRef(compacting);
  const panelId = useId();
  const headingId = useId();

  const { summary: metricsSummary, refresh: refreshMetrics } = useSessionMetrics(sessionId, {
    active: open && Boolean(sessionId),
  });
  const compactionCount = metricsSummary && Number.isFinite(metricsSummary.compactionCount)
    ? metricsSummary.compactionCount
    : 0;

  function close(restore = false) {
    setOpen(false);
    if (restore && host.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      if (!trigger.current) return;
      setPlacement(computeAnchoredPopoverPlacement(trigger.current, {
        prefer: 'above',
        gap: 8,
        edgePadding: 12,
        maxHeight: 560,
        minPreferredHeight: 300,
      }));
    };
    update();
    heading.current?.focus({ preventScroll: true });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!host.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  useEffect(() => {
    const wasCompacting = prevCompacting.current;
    prevCompacting.current = compacting;
    if (open && sessionId && wasCompacting && !compacting) {
      void refreshMetrics(true);
    }
  }, [open, sessionId, compacting, refreshMetrics]);

  const { known, used, percent, tone, label, detail, compactionHint, compactionSummary } = contextUsagePresentation(usage, policy);
  const effectiveWindow = policy ? policy.contextWindow : (usage?.contextWindow ?? 0);
  const exactPercent = known && effectiveWindow > 0 ? Math.min(100, (used / effectiveWindow) * 100) : 0;

  const breakdownRows = useMemo(
    () => buildContextBreakdown(used, effectiveWindow, latestTrace?.stats),
    [used, effectiveWindow, latestTrace?.stats],
  );
  const usedBarRows = useMemo(
    () => breakdownRows.filter((row) => row.key !== 'remaining' && row.percent > 0),
    [breakdownRows],
  );

  return <div className="context-usage" ref={host}>
    <button
      ref={trigger}
      type="button"
      className={`context-usage-trigger is-${tone}${compact ? ' is-compact' : ''}${open ? ' is-open' : ''}`}
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      title={usage ? `${label}：${detail}` : label}
      onClick={() => setOpen((value) => !value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); }
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(true); }
      }}
    >
      <svg className="context-usage-ring" viewBox="0 0 18 18" aria-hidden="true">
        <circle className="context-usage-ring-track" cx="9" cy="9" r={RING_RADIUS} />
        <circle
          className="context-usage-ring-value"
          cx="9"
          cy="9"
          r={RING_RADIUS}
          strokeDasharray={`${Math.max(0, Math.min(100, percent)) / 100 * RING_LENGTH} ${RING_LENGTH}`}
        />
      </svg>
      {!compact && <span>{known ? `${percent}%` : '—'}</span>}
    </button>

    {open && <PopoverSurface
      ref={panel}
      id={panelId}
      className={`context-usage-panel${placement.below ? ' is-below' : ''}${align === 'right' ? ' is-align-right' : ''}`}
      style={{ maxHeight: placement.maxHeight }}
      role="dialog"
      aria-labelledby={headingId}
      heading={
        <>
          <span id={headingId} ref={heading} tabIndex={-1}>上下文窗口</span>
          <InfoHint label={compactionHint} />
          {compactionCount > 0 && (
            <span className="context-usage-compacted-chip">已压缩 {compactionCount} 次</span>
          )}
        </>
      }
      closeLabel="关闭上下文窗口"
      onClose={() => close(true)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); close(true); return;
        }
        if (event.key !== 'Tab') return;
        const buttons = [...panel.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const active = document.activeElement;
        if (event.shiftKey && (active === heading.current || active === buttons[0])) {
          event.preventDefault(); event.stopPropagation(); close(true);
        } else if (!event.shiftKey && active === buttons.at(-1)) {
          event.stopPropagation(); close(true);
        } else if (!event.shiftKey && active === heading.current) {
          event.preventDefault(); buttons[0]?.focus();
        }
      }}
    >
      <div className="context-usage-scroll">
        {usage ? (
          <>
            <div className="context-usage-hero">
              <strong className={`context-usage-hero-pct is-${tone}`}>
                {known ? `已使用 ${formatPct(exactPercent)}` : `已用 ${compactTokens(used)}`}
              </strong>
              <span className="context-usage-hero-ratio">
                {known
                  ? `${compactTokens(used)} / ${compactTokens(effectiveWindow)}`
                  : '窗口未知'}
              </span>
            </div>

            {usedBarRows.length > 0 && (
              <div className="context-stacked-bar" aria-label="最近请求上下文构成">
                {usedBarRows.map((row) => (
                  <i
                    key={row.key}
                    className={`context-tone-${row.key}`}
                    style={{ width: `${Math.max(0.4, row.percent)}%` }}
                    title={`${row.label}：${compactTokens(row.tokens)} (${formatPct(row.percent)})`}
                  />
                ))}
              </div>
            )}

            {breakdownRows.length > 0 ? (
              <ul className="context-breakdown-list" aria-label="上下文分类明细">
                {breakdownRows.map((row) => (
                  <li className="context-breakdown-row" key={row.key}>
                    <span className={`context-breakdown-swatch context-tone-${row.key}`} aria-hidden="true" />
                    <span className="context-breakdown-label">
                      <span>{row.label}</span>
                      {row.count ? <small>({row.count})</small> : null}
                    </span>
                    <span className="context-breakdown-tokens">{compactTokens(row.tokens)}</span>
                    <span className="context-breakdown-pct">{formatPct(row.percent)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="context-usage-empty">{detail}</div>
            )}
          </>
        ) : (
          <div className="context-usage-empty">尚无上下文读数，发送消息后将展示实时窗口占用与分区构成。</div>
        )}
      </div>

      <footer className="context-usage-footer">
        <button
          type="button"
          className="settings-outline"
          disabled={compacting || disabled}
          onClick={() => { close(true); onCompact(); }}
        >
          {compacting ? <LoadingIndicator /> : <Minimize2 aria-hidden="true" />}
          立即压缩
        </button>
        {compactionSummary && (
          onOpenPolicySettings ? (
            <button
              type="button"
              className="context-usage-policy-btn"
              title={`${compactionHint} 点击前往「提示词与运行」调整压缩阈值`}
              onClick={() => { close(false); onOpenPolicySettings(); }}
            >
              {compactionSummary}
            </button>
          ) : (
            <span className="context-usage-policy-note" title={compactionHint}>
              {compactionSummary}
            </span>
          )
        )}
      </footer>
    </PopoverSurface>}
  </div>;
}
