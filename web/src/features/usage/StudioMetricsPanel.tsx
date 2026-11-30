import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { compactTokens } from '../conversation/composer/context-usage';
import type { ChatMessage } from '../../types/chat-types';
import type { ConversationMetricsSummary, ConversationTpsPoint } from '../../types/usage-types';
import './styles/studio-metrics-panel.css';

function formatCurrency(usd: number, currency: 'USD' | 'CNY', rate: number): string {
  const value = currency === 'CNY' ? usd * rate : usd;
  const symbol = currency === 'CNY' ? '¥' : '$';
  if (!Number.isFinite(value) || value <= 0) return `${symbol}0.00`;
  if (value < 0.01) return `${symbol}${value.toFixed(4)}`;
  return `${symbol}${value.toFixed(2)}`;
}

function formatDurationZh(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1_000) return `${Math.round(ms)}毫秒`;
  const totalSeconds = Math.round(ms / 1_000);
  if (totalSeconds < 60) {
    return ms < 10_000 ? `${(ms / 1_000).toFixed(1)}秒` : `${totalSeconds}秒`;
  }
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}小时${minutes}分${seconds}秒`;
  return `${minutes}分${seconds}秒`;
}

function formatSpeed(tps: number): string {
  if (!Number.isFinite(tps) || tps <= 0) return '—';
  return `${tps.toFixed(1)} tok/s`;
}

function formatPercent(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—';
  const pct = ratio * 100;
  if (pct >= 99.95) return '100%';
  if (pct === 0) return '0%';
  return `${pct.toFixed(1)}%`;
}

/** 从历史消息的 toolCall -> toolResult 时间戳估算工具耗时，用于应用重启后兜底。 */
function estimateTranscriptToolDurationMs(messages: readonly ChatMessage[] | undefined): number {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  const callTimestamps = new Map<string, number>();
  let totalMs = 0;
  for (const msg of messages) {
    if (!msg) continue;
    if (msg.role === 'assistant' && Number.isFinite(msg.timestamp)) {
      for (const block of msg.content || []) {
        if (block.type === 'toolCall' && block.id) {
          callTimestamps.set(block.id, msg.timestamp);
        }
      }
    } else if (msg.role === 'toolResult' && msg.toolCallId && Number.isFinite(msg.timestamp)) {
      const started = callTimestamps.get(msg.toolCallId);
      if (started !== undefined && msg.timestamp >= started) {
        // 单次工具执行在历史重建时限制在合理上限内，避免跨暂停间隔虚高。
        const delta = msg.timestamp - started;
        if (delta <= 10 * 60_000) totalMs += delta;
      }
    }
  }
  return totalMs;
}

function buildSplinePath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  const d: string[] = [`M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`];
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d.push(`C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`);
  }
  return d.join(' ');
}

function ThroughputTrendCard({
  series,
  avgTps,
}: {
  series: ConversationTpsPoint[];
  avgTps: number;
}) {
  const gradientId = useId();
  const width = 264;
  const height = 74;
  const padX = 8;
  const padTop = 12;
  const padBottom = 10;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const geometry = useMemo(() => {
    if (series.length === 0) return null;
    const values = series.map((item) => item.tps);
    const minVal = Math.min(...values, avgTps > 0 ? avgTps : values[0]);
    const maxVal = Math.max(...values, avgTps > 0 ? avgTps : values[0]);
    const span = Math.max(maxVal - minVal, Math.max(10, maxVal * 0.25));
    const low = Math.max(0, minVal - span * 0.16);
    const high = maxVal + span * 0.16;
    const range = Math.max(1, high - low);

    const coords = series.map((point, index) => {
      const x = series.length === 1
        ? padX + plotW * 0.5
        : padX + (index / (series.length - 1)) * plotW;
      const y = padTop + (1 - (point.tps - low) / range) * plotH;
      return { x, y, point };
    });

    const avgY = avgTps > 0
      ? padTop + (1 - (Math.min(high, Math.max(low, avgTps)) - low) / range) * plotH
      : null;

    const linePath = buildSplinePath(coords);
    const first = coords[0];
    const last = coords[coords.length - 1];
    const baselineY = height - padBottom + 4;
    const areaPath = coords.length > 1
      ? `${linePath} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`
      : '';

    return { coords, avgY, linePath, areaPath, last };
  }, [series, avgTps, plotW, plotH]);

  return (
    <div className="studio-metrics-trend" aria-label="近期吞吐趋势">
      <div className="studio-metrics-trend-head">
        <span>近期吞吐趋势</span>
        <span className="studio-metrics-trend-meta">
          {series.length > 0
            ? `近 ${series.length} 次 · 均值 ${avgTps > 0 ? `${avgTps.toFixed(1)} tok/s` : '—'}`
            : '暂无采样'}
        </span>
      </div>
      {geometry ? (
        <svg
          className="studio-metrics-trend-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`近 ${series.length} 次请求吞吐趋势，均值 ${avgTps.toFixed(1)} tok/s`}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" className="studio-metrics-area-top" />
              <stop offset="100%" className="studio-metrics-area-bottom" />
            </linearGradient>
          </defs>
          {geometry.avgY !== null && (
            <line
              className="studio-metrics-avg-line"
              x1={padX}
              y1={geometry.avgY}
              x2={width - padX}
              y2={geometry.avgY}
            />
          )}
          {geometry.areaPath && (
            <path d={geometry.areaPath} fill={`url(#${gradientId})`} />
          )}
          {geometry.coords.length > 1 && (
            <path className="studio-metrics-spline" d={geometry.linePath} />
          )}
          <circle
            className="studio-metrics-dot-halo"
            cx={geometry.last.x}
            cy={geometry.last.y}
            r={6}
          />
          <circle
            className="studio-metrics-dot"
            cx={geometry.last.x}
            cy={geometry.last.y}
            r={3.2}
          >
            <title>
              最近速度：{geometry.last.point.tps.toFixed(1)} tok/s
              {geometry.last.point.modelId ? ` (${geometry.last.point.modelId})` : ''}
            </title>
          </circle>
        </svg>
      ) : (
        <div className="studio-metrics-trend-empty">发送消息后将在此展示请求吞吐曲线</div>
      )}
    </div>
  );
}

export function StudioMetricsPanel({
  sessionId,
  messages,
  turnActive,
  onOpenRequestEvents,
}: {
  sessionId?: string;
  messages?: readonly ChatMessage[];
  turnActive?: boolean;
  onOpenRequestEvents?: (conversationId?: string) => void;
}) {
  const [summary, setSummary] = useState<ConversationMetricsSummary | null>(null);
  const [loading, setLoading] = useState(Boolean(sessionId));
  const [moreOpen, setMoreOpen] = useState(false);
  const reqRef = useRef(0);

  const load = useCallback(async (silent = false) => {
    if (!sessionId) {
      setSummary(null);
      setLoading(false);
      return;
    }
    const rev = ++reqRef.current;
    if (!silent) setLoading(true);
    try {
      const data = await window.piApi.usageSessionMetrics({ conversationId: sessionId });
      if (rev === reqRef.current) setSummary(data);
    } catch {
      if (rev === reqRef.current && !silent) setSummary(null);
    } finally {
      if (rev === reqRef.current) setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (!sessionId) return;
    const unsub = window.piApi.onRequestEventRecorded((notice) => {
      if (!notice.conversationPublicId || notice.conversationPublicId === sessionId) {
        void load(true);
      }
    });
    return unsub;
  }, [sessionId, load]);

  const isLive = Boolean(turnActive || summary?.running);
  useEffect(() => {
    if (!sessionId || !isLive) return;
    const timer = window.setInterval(() => {
      void load(true);
    }, 1_200);
    return () => window.clearInterval(timer);
  }, [sessionId, isLive, load]);

  const turnCount = useMemo(
    () => (Array.isArray(messages) ? messages.filter((item) => item?.role === 'user').length : 0),
    [messages],
  );
  const transcriptToolMs = useMemo(
    () => estimateTranscriptToolDurationMs(messages),
    [messages],
  );

  const toolDurationMs = Math.max(summary?.toolDurationMs || 0, transcriptToolMs);
  const steps = summary?.steps || 0;
  const turnsDisplay = turnCount > 0 || steps > 0
    ? `${turnCount || (steps > 0 ? 1 : 0)} / ${steps}`
    : '—';
  const costDisplay = summary
    ? formatCurrency(
      summary.referenceCostUsd > 0 ? summary.referenceCostUsd : summary.billedCostUsd,
      summary.displayCurrency,
      summary.usdToCnyRate,
    )
    : '—';
  const tokenBreakdownTitle = summary
    ? `输入 ${compactTokens(summary.inputTokens)} · 缓存读 ${compactTokens(summary.cacheReadTokens)} · 缓存写 ${compactTokens(summary.cacheWriteTokens)} · 输出 ${compactTokens(summary.outputTokens)}`
    : undefined;

  return (
    <div className="studio-metrics-panel">
      <div className="studio-metrics-body">
        {!sessionId ? (
          <div className="studio-metrics-empty">打开一个会话后，这里会实时统计轮次、吞吐趋势与耗时。</div>
        ) : loading && !summary ? (
          <LoadingState variant="inline" className="studio-metrics-loading">正在读取会话统计</LoadingState>
        ) : !summary || !summary.hasData ? (
          <div className="studio-metrics-empty">当前会话还没有模型请求记录，发送消息后自动开始统计。</div>
        ) : (
          <>
            <dl className="studio-metrics-list">
              <div className="studio-metrics-row">
                <dt>轮次 / 步数</dt>
                <dd>{turnsDisplay}</dd>
              </div>
              <div className="studio-metrics-row" title={tokenBreakdownTitle}>
                <dt>累计 Token</dt>
                <dd>{compactTokens(summary.totalTokens)}</dd>
              </div>
              <div className="studio-metrics-row" title={summary.billedCostUsd === 0 && summary.referenceCostUsd > 0 ? '当前来源为套餐/订阅制，此处按市场标准价估算参考费用' : undefined}>
                <dt>API 参考费用</dt>
                <dd>{costDisplay}</dd>
              </div>
              <div className="studio-metrics-row">
                <dt>平均速度</dt>
                <dd>{formatSpeed(summary.avgTps)}</dd>
              </div>
              <div className="studio-metrics-row">
                <dt>峰值速度</dt>
                <dd>{formatSpeed(summary.peakTps)}</dd>
              </div>
              <div className="studio-metrics-row">
                <dt>
                  最近速度
                  {isLive && <span className="studio-metrics-live-badge">{summary.stage || '运行中'}</span>}
                </dt>
                <dd>{formatSpeed(summary.latestTps)}</dd>
              </div>
            </dl>

            <ThroughputTrendCard series={summary.tpsSeries} avgTps={summary.avgTps} />

            <dl className="studio-metrics-list studio-metrics-list--compact">
              <div className="studio-metrics-row">
                <dt>缓存命中</dt>
                <dd className={summary.cacheHitRatio !== null && summary.cacheHitRatio >= 0.5 ? 'is-positive' : undefined}>
                  {formatPercent(summary.cacheHitRatio)}
                </dd>
              </div>
            </dl>

            <div className="studio-metrics-more">
              <button
                type="button"
                className={`studio-metrics-more-toggle${moreOpen ? ' is-open' : ''}`}
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((prev) => !prev)}
              >
                <span>更多统计</span>
                <ChevronRight aria-hidden="true" />
              </button>
              {moreOpen && (
                <dl className="studio-metrics-list studio-metrics-list--more">
                  <div className="studio-metrics-row">
                    <dt>模型用时</dt>
                    <dd>{formatDurationZh(summary.modelDurationMs)}</dd>
                  </div>
                  <div className="studio-metrics-row">
                    <dt>工具用时</dt>
                    <dd>{formatDurationZh(toolDurationMs)}</dd>
                  </div>
                  <div
                    className="studio-metrics-row"
                    title={summary.avgTtftMs !== null ? `平均首 Token 延迟：${formatDurationZh(summary.avgTtftMs)}` : undefined}
                  >
                    <dt>首 Token 延迟</dt>
                    <dd>{formatDurationZh(summary.latestTtftMs)}</dd>
                  </div>
                </dl>
              )}
            </div>
          </>
        )}
      </div>

      {onOpenRequestEvents && (
        <footer className="studio-metrics-footer">
          <button
            type="button"
            className="text-button"
            onClick={() => onOpenRequestEvents(sessionId || undefined)}
          >
            <span>{sessionId ? '查看本会话请求事件' : '查看全部请求事件'}</span>
            <ArrowUpRight aria-hidden="true" />
          </button>
        </footer>
      )}
    </div>
  );
}
