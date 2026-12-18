import { TabIndicator } from '../../shared/ui/TabIndicator';
import { changePanelSelection } from '../../shared/lib/studio-transition';
import { ResponseTimeline, TokenComposition } from './RequestCharts';
import { useEffect, useId, useRef, useState } from 'react';
import {
  Clock3,
  Gauge,
  Layers,
  Receipt,
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Info,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { PathLabel } from '../../shared/files/PathLabel';
import { Select } from '../../shared/ui/Select';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { ModelPricingFields } from '../models/ModelPricingFields';
import { modelPricingDraft, modelPricingPayload, type ModelPricingDraft } from '../models/model-pricing-draft';
import { errorText } from '../../shared/lib/error-text';
import type { RequestTrace } from '../../types/chat-types';
import type {
  BillingMode,
  RequestEventItem,
  UsageCurrency,
} from '../../types/usage-types';
import { RequestInspector } from '../../shared/ui/ModelRequestTrace';
import './styles/request-events.css';
import {
  buildEventDiagnostics,
  currencySymbol,
  formatCacheHitRate,
  formatCurrencyAmount,
  formatEventCost,
  formatEventTime,
  formatExactTokens,
  formatLatency,
  formatModelHeading,
  formatOutcome,
  formatPricingStatus,
  formatSourceKind,
  formatSpeed,
} from './request-events-presentation';

export type RequestEventDetailTab = 'overview' | 'payload';

function InlinePricingEditor({
  event,
  onSaved,
  onCancel,
}: {
  event: RequestEventItem;
  onSaved: (recalculatedCount: number) => void;
  onCancel: () => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<ModelPricingDraft | null>(null);
  const [source, setSource] = useState<{ billingMode: BillingMode; pricingMultiplier: number; unpriced: boolean }>();
  const [scaleFactor, setScaleFactor] = useState(1);
  const [recalculate, setRecalculate] = useState<'unpriced' | 'all' | 'none'>('none');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    // An event may reflect a historical rate or a long-context tier. Edit the live settings.
    void window.piApi.providerModels(event.providerId).then(result => {
      if (!active) return;
      const model = result.models.find(item => item.model === event.modelId);
      setSource({
        billingMode: result.billingMode,
        pricingMultiplier: result.pricingMultiplier,
        unpriced: model?.effectivePricing?.pricingStatus === 'unpriced',
      });
      setDraft(modelPricingDraft(model?.pricing, model?.effectivePricing, result.pricingMultiplier, event.costCurrency));
    }).catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [event.providerId, event.modelId, event.costCurrency]);

  const ready = Boolean(draft || error);
  useEffect(() => {
    if (ready) editorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [ready]);

  function changeUnit(next: number) {
    if (!draft || scaleFactor === next) return;
    const convert = (raw: string) => raw ? String(Number((Number(raw) * scaleFactor / next).toPrecision(14))) : '';
    setDraft({ ...draft, input: convert(draft.input), output: convert(draft.output),
      cacheRead: convert(draft.cacheRead), cacheWrite: convert(draft.cacheWrite) });
    setScaleFactor(next);
  }

  async function handleSave() {
    if (saving || !draft) return;
    setSaving(true);
    setError('');
    try {
      const pricing = modelPricingPayload(draft, scaleFactor);
      const result = await window.piApi.saveModelPricing({
        providerId: event.providerId,
        modelId: event.modelId,
        pricing,
        recalculate,
      });
      onSaved(result.recalculatedCount);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="req-pricing-editor panel-block" ref={editorRef}>
      <div className="req-pricing-editor-head">
        <strong>配置模型计费 · {event.displayName}</strong>
        <button type="button" className="icon-button" disabled={saving} aria-label="取消配置单价" onClick={onCancel}><X /></button>
      </div>
      {!draft && !error && <LoadingState variant="section">正在读取当前计费设置…</LoadingState>}
      {draft && <>
        {draft.mode === 'auto' && source?.billingMode === 'auto' && (
          <div className="req-pricing-pill-group" role="group" aria-label="单价单位">
            <button type="button" disabled={saving} aria-pressed={scaleFactor === 1} onClick={() => changeUnit(1)}>每百万 Token</button>
            <button type="button" disabled={saving} aria-pressed={scaleFactor === 1000} onClick={() => changeUnit(1000)}>每千 Token</button>
          </div>
        )}
        <div className="req-pricing-grid">
          <ModelPricingFields draft={draft} onChange={change => setDraft({ ...draft, ...change })}
            sourceMode={source?.billingMode} sourceMultiplier={source?.pricingMultiplier}
            unpriced={source?.unpriced} unitScale={scaleFactor} disabled={saving} />
        </div>
      </>}
      <div className="req-pricing-recalc">
        <span>历史记录处理</span>
        <Select
          label="历史记录处理方式"
          disabled={saving || !draft}
          value={recalculate}
          onChange={(val) => setRecalculate(val as 'none' | 'unpriced' | 'all')}
          options={[
            { value: 'unpriced', label: '重算该模型历史未定价 / 参考估算记录' },
            { value: 'all', label: '重算该模型全部非实报历史记录' },
            { value: 'none', label: '仅对后续新请求生效' },
          ]}
        />
      </div>
      {error && <p className="req-pricing-error" role="alert">{error}</p>}
      <div className="req-pricing-actions">
        <button type="button" className="settings-outline" disabled={saving} onClick={onCancel}>取消</button>
        <button type="button" className="primary-button" disabled={saving || !draft} onClick={() => void handleSave()}>
          {saving ? '正在保存…' : '保存单价'}
        </button>
      </div>
    </div>
  );
}

function tokenBreakdown(event: RequestEventItem) {
  const breakdown = event.costBreakdown;
  const rates = breakdown?.rates;
  const parts = breakdown?.parts;
  const rateCurrency: UsageCurrency = breakdown?.currency || event.costCurrency || 'USD';

  const tokenRows = [
    { key: 'input', label: '未命中输入', count: event.inputTokens },
    { key: 'cacheRead', label: '缓存读取', count: event.cacheReadTokens },
    { key: 'cacheWrite', label: '缓存写入', count: event.cacheWriteTokens },
    { key: 'output', label: '输出（含思考）', count: event.outputTokens },
  ] as const;
  const visibleRows = tokenRows
    .filter(row => row.key !== 'cacheWrite' || row.count > 0 || rates?.cacheWrite || parts?.cacheWrite)
    .map(row => ({ ...row, cost: parts?.[row.key] }));

  return { visibleRows, rates, parts, rateCurrency };
}

function CostTable({ event, totalTokens, breakdown }: {
  event: RequestEventItem;
  totalTokens: number;
  breakdown: ReturnType<typeof tokenBreakdown>;
}) {
  const { visibleRows, rates, parts, rateCurrency } = breakdown;
  if (!rates && !parts && !event.cacheWrite1hTokens) return null;
  return (
    <section className="req-breakdown panel-block">
      <h4>计费明细</h4>
      <table className="req-cost-table">
        <thead>
          <tr>
            <th scope="col">构成</th>
            <th scope="col">Token</th>
            {rates && <th scope="col" className="req-rate">单价 / 百万</th>}
            {parts && <th scope="col">小计</th>}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map(({ key, label, count }) => {
            const rate = rates && `${currencySymbol(rateCurrency)}${rates[key]}`;
            return (
              <tr key={key}>
                <th scope="row">
                  {label}
                  {key === 'cacheWrite' && event.cacheWrite1hTokens > 0 && (
                    <small>含 1h {formatExactTokens(event.cacheWrite1hTokens)}</small>
                  )}
                  {rate && <small className="req-rate-inline">{rate} / 百万</small>}
                </th>
                <td>{formatExactTokens(count)}</td>
                {rate && <td className="req-rate">{rate}</td>}
                {parts && <td>{formatCurrencyAmount(parts[key], rateCurrency, true)}</td>}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">合计</th>
            <td>{formatExactTokens(totalTokens)}</td>
            {rates && <td className="req-rate" />}
            {parts && <td>{formatCurrencyAmount(event.costNative, rateCurrency, true)}</td>}
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

type RequestNavigation = {
  index: number;
  count: number;
  onMove: (direction: -1 | 1) => void;
};

function RequestPager({ index, count, onMove }: RequestNavigation) {
  if (count < 2) return null;
  return (
    <nav className="req-detail-nav" aria-label="切换请求记录">
      <button type="button" aria-label="上一条" title="上一条" disabled={index <= 0} onClick={() => onMove(-1)}>
        <ChevronLeft aria-hidden="true" />
      </button>
      <span>{index + 1} / {count}</span>
      <button type="button" aria-label="下一条" title="下一条" disabled={index + 1 >= count} onClick={() => onMove(1)}>
        <ChevronRight aria-hidden="true" />
      </button>
    </nav>
  );
}

function TechnicalFact({ label, value, mono = false }: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  // Reserve the final 8 monospace characters for long, opaque IDs.
  const suffix = mono && /^[!-~]{17,}$/.test(value) ? value.slice(-8) : '';
  return <>
    <dt>{label}</dt>
    <dd className={mono ? 'is-mono' : undefined} data-overflow-hint="" title={suffix ? value : undefined}>
      <span data-hint-text="">{suffix ? value.slice(0, -suffix.length) : value}</span>
      {suffix && <span>{suffix}</span>}
    </dd>
  </>;
}

export function RequestEventDetailBody({
  event,
  navigation,
  displayCurrency,
  usdToCnyRate,
  initialTab = 'overview',
  onPricingUpdated,
}: {
  event: RequestEventItem;
  navigation?: RequestNavigation;
  displayCurrency: UsageCurrency;
  usdToCnyRate: number;
  initialTab?: RequestEventDetailTab;
  onPricingUpdated?: (recalculatedCount: number) => void;
}) {
  const [tab, setTab] = useState<RequestEventDetailTab>(initialTab);
  const [trace, setTrace] = useState<RequestTrace | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceUnavailable, setTraceUnavailable] = useState<string>('');
  const [traceError, setTraceError] = useState<string>('');
  const [retryCount, setRetryCount] = useState(0);
  const [pricingOpen, setPricingOpen] = useState(false);
  const [techOpen, setTechOpen] = useState(true);
  const [copiedError, setCopiedError] = useState(false);
  const tabId = useId();

  useEffect(() => {
    if (tab !== 'payload' || trace || traceUnavailable) return;
    let active = true;
    setTraceLoading(true);
    setTraceError('');
    window.piApi.usageRequestEventDetail({ requestId: event.requestId, includeTrace: true })
      .then((res) => {
        if (!active) return;
        if (res?.trace) {
          setTrace(res.trace);
        } else {
          const reason = res?.traceUnavailableReason;
          setTraceUnavailable(
            event.sourceKind === 'diagram'
              ? '画板图解仅记录模型、耗时、用量和调用状态，不保存发送给模型的正文。'
              : reason === 'not_captured'
              ? '此类请求不保存载荷。'
              : '载荷未记录或已清理。',
          );
        }
      })
      .catch((cause) => {
        if (active) setTraceError(errorText(cause));
      })
      .finally(() => {
        if (active) setTraceLoading(false);
      });
    return () => { active = false; };
  }, [tab, event.requestId, event.sourceKind, trace, traceUnavailable, retryCount]);

  const cost = formatEventCost(event, displayCurrency, usdToCnyRate);
  const pricingSource = formatPricingStatus(event.pricingStatus);
  const hit = formatCacheHitRate(event.cacheHitRatio);
  const diagnostics = buildEventDiagnostics(event);
  const reason = event.stopReason || (event.status === 'failed' ? 'error' : '');
  const reasons: Record<string, string> = {
    stop: '正常完成', toolUse: '调用工具', tool_calls: '调用工具', length: '长度上限', error: '请求失败', aborted: '已取消',
  };
  const totalDuration = Math.max(0, event.durationMs || 0);
  const ttft = event.ttftMs !== null && event.ttftMs >= 0 && event.ttftMs <= totalDuration ? event.ttftMs : null;

  const totalTokens = event.inputTokens + event.cacheReadTokens + event.cacheWriteTokens + event.outputTokens;
  const breakdown = tokenBreakdown(event);
  const tokenTotal = event.usageIncomplete ? '—' : formatExactTokens(totalTokens);

  async function copyError() {
    if (!event.errorMessage) return;
    try {
      await navigator.clipboard.writeText(event.errorMessage);
      setCopiedError(true);
      window.setTimeout(() => setCopiedError(false), 1800);
    } catch { /* best effort */ }
  }

  return (
    <div className="req-detail-body">
      <div className="req-detail-tools">
        <div className="req-detail-tabs panel-tabs" role="tablist" aria-label="请求详情视图"
          onKeyDown={e => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            const next = e.key === 'Home' ? 'overview' : e.key === 'End' ? 'payload' : tab === 'overview' ? 'payload' : 'overview';
            changePanelSelection(tab, next, setTab);
            document.getElementById(`${tabId}-${next}`)?.focus();
          }}
        >
          {([['overview', '概览'], ['payload', '发送载荷']] as const).map(([value, label]) => (
            <button key={value} id={`${tabId}-${value}`} type="button" role="tab"
              aria-selected={tab === value} aria-controls={`${tabId}-panel`} tabIndex={tab === value ? 0 : -1}
              onClick={() => changePanelSelection(tab, value, setTab)}>
              {label}
            </button>
          ))}
          <TabIndicator />
        </div>
        {navigation && <RequestPager {...navigation} />}
      </div>

      {tab === 'overview' && (
        <div className="req-detail-scroll" role="tabpanel" id={`${tabId}-panel`} tabIndex={0} aria-labelledby={`${tabId}-overview`}>
          {event.errorMessage && (
            <section className="req-detail-error-card" role="alert">
              <header>
                <span><AlertTriangle aria-hidden="true" />失败详情</span>
                <button type="button" className="text-button" onClick={() => void copyError()}>
                  {copiedError ? <><Check />已复制</> : <><Copy />复制</>}
                </button>
              </header>
              <pre>{event.errorMessage}</pre>
            </section>
          )}

          <dl className="req-metrics-grid panel-block">
            <div><dt><Clock3 aria-hidden="true" />总耗时</dt><dd>{formatLatency(totalDuration)}</dd></div>
            <div><dt><Gauge aria-hidden="true" />生成速度</dt><dd>{formatSpeed(event.tps, event.outputTokens, event.usageIncomplete)}</dd></div>
            <div><dt><Layers aria-hidden="true" />Token 总量</dt><dd>{tokenTotal}</dd></div>
            <div><dt><Receipt aria-hidden="true" />本次费用</dt><dd title={cost.title}>{cost.label}</dd></div>
          </dl>

          <section className="req-detail-section panel-block">
            <h4>响应分析</h4>
            <ResponseTimeline duration={totalDuration} first={ttft} />
            <dl className="req-timing-legend">
              {ttft === null && <div><dt>首字等待</dt><dd>未记录</dd></div>}
              <div><dt>缓存命中率</dt><dd>{hit.label}</dd>
                {hit.tone !== 'none' && <meter aria-label="缓存命中率" min={0} max={1} value={event.cacheHitRatio ?? 0} />}
              </div>
              {reason && <div><dt>结束原因</dt><dd title={reason}>{reasons[reason] ?? reason}</dd></div>}
            </dl>
          </section>

          <section className="req-detail-section panel-block">
            <div className="req-detail-section-head">
              <h4>Token 与计费</h4>
              {pricingSource !== cost.label && <span className="req-pricing-badge">{pricingSource}</span>}
              {!pricingOpen && (
                <button type="button" className="text-button" onClick={() => setPricingOpen(true)}>
                  <SlidersHorizontal aria-hidden="true" />
                  {event.pricingStatus === 'unpriced' ? '配置单价' : '调整计费'}
                </button>
              )}
            </div>
            {event.usageIncomplete || !totalTokens
              ? <p className="req-detail-note">{event.usageIncomplete ? '未返回用量' : '无 Token 消耗'}</p>
              : <TokenComposition rows={breakdown.visibleRows} currency={breakdown.rateCurrency} />}
          </section>

          {pricingOpen && (
            <InlinePricingEditor
              event={event}
              onCancel={() => setPricingOpen(false)}
              onSaved={(count) => {
                setPricingOpen(false);
                onPricingUpdated?.(count);
              }}
            />
          )}
          {!event.usageIncomplete && <CostTable event={event} totalTokens={totalTokens} breakdown={breakdown} />}
          {diagnostics.length > 0 && (
            <div className="req-detail-diagnostics">
              {diagnostics.map((item, idx) => (
                <div key={idx} className={`req-diagnostic is-${item.tone}`}>
                  {item.tone === 'warning' ? <AlertTriangle aria-hidden="true" /> : <Info aria-hidden="true" />}
                  <span>{item.text}</span>
                </div>
              ))}
            </div>
          )}

          <details
            className="req-detail-tech panel-block is-flush"
            open={techOpen}
            onToggle={({ currentTarget }) => {
              // The initial open also fires toggle. Only scroll on manual expansion.
              if (currentTarget.open && !techOpen) currentTarget.scrollIntoView({ block: 'nearest' });
              setTechOpen(currentTarget.open);
            }}
          >
            <summary>
              <span>技术信息</span>
              <ChevronDown aria-hidden="true" />
            </summary>
            <dl className="req-tech-facts">
              <TechnicalFact label="供应商" value={`${event.providerName} (${event.providerId})`} />
              <TechnicalFact label="模型 ID" value={event.modelId} />
              {event.api && <TechnicalFact label="接口" value={event.api} />}
              {event.costBreakdown?.matchedRef && <TechnicalFact label="参考模型" value={event.costBreakdown.matchedRef} />}
              {event.costBreakdown?.referenceCostUsd != null && <TechnicalFact label="参考费用"
                value={formatCurrencyAmount(event.costBreakdown.referenceCostUsd, 'USD', true)} />}
              <TechnicalFact label="请求来源" value={formatSourceKind(event.sourceKind)} />
              <TechnicalFact label="请求 ID" value={event.requestId} mono />
              {event.providerResponseId && <TechnicalFact label="上游 Response ID" value={event.providerResponseId} mono />}
              {event.durableTaskId && <TechnicalFact label="任务 / 重试" value={`#${event.durableTaskId} · attempt ${event.attempt}`} mono />}
              {event.workspace && <><dt>工作区</dt><dd className="is-mono"><PathLabel path={event.workspace} /></dd></>}
            </dl>
          </details>
        </div>
      )}

      {tab === 'payload' && (
        <div className="req-detail-payload" role="tabpanel" id={`${tabId}-panel`} tabIndex={0} aria-labelledby={`${tabId}-payload`}>
          {traceLoading && <LoadingState variant="section">正在读取脱敏请求快照…</LoadingState>}
          {traceError && (
            <div className="req-detail-payload-empty" role="alert">
              <p>{traceError}</p>
              <button type="button" className="text-button" onClick={() => setRetryCount((v) => v + 1)}>重试读取</button>
            </div>
          )}
          {!traceLoading && !traceError && traceUnavailable && (
            <div className="req-detail-payload-empty">
              <Info aria-hidden="true" />
              <p>{traceUnavailable}</p>
            </div>
          )}
          {!traceLoading && !traceError && trace && <RequestInspector trace={trace} fillHeight />}
        </div>
      )}
    </div>
  );
}

export function RequestEventDetailDrawer({
  event,
  displayCurrency,
  usdToCnyRate,
  index,
  count,
  initialTab = 'overview',
  onMove,
  onClose,
  onOpenConversation,
  onPricingUpdated,
}: {
  event: RequestEventItem;
  displayCurrency: UsageCurrency;
  usdToCnyRate: number;
  index?: number;
  count?: number;
  initialTab?: RequestEventDetailTab;
  onMove?: (direction: -1 | 1) => void;
  onClose: () => void;
  onOpenConversation?: (conversationId: string) => void;
  onPricingUpdated?: (recalculatedCount: number) => void;
}) {
  const outcome = formatOutcome(event.outcome);
  const canJumpConversation = Boolean(
    onOpenConversation
    && event.conversationExists
    && event.conversationPublicId
    && !event.conversationPublicId.startsWith('temp:'),
  );

  const heading = formatModelHeading(event);
  return (
    <SideDrawer closeLabel="关闭请求详情" itemKey={event.requestId} layout="list"
      label="调用记录详情"
      className="req-detail-drawer"
      onClose={onClose}
      title={heading}
    >
      {({ requestClose }) => (
        <>
          <div className="req-detail-meta">
            <span className={`req-outcome-pill is-${outcome.tone}`}>
              <i aria-hidden="true" />{outcome.label}
            </span>
            <time>{formatEventTime(event.startedAt)}</time>
            <span className="req-detail-source">
              {event.conversationTitle && canJumpConversation ? (
                <button type="button" className="req-detail-jump"
                  onClick={() => requestClose(() => onOpenConversation?.(event.conversationPublicId))}
                  title={`跳转到${formatSourceKind(event.sourceKind)}「${event.conversationTitle}」`}>
                  <span>{event.conversationTitle}</span>
                  <ArrowUpRight aria-hidden="true" />
                </button>
              ) : (
                <span className="req-detail-conv-name" title={event.conversationTitle}>
                  {event.conversationTitle || formatSourceKind(event.sourceKind)}
                  {event.conversationTitle && !event.conversationExists && event.conversationPublicId ? '（已删除）' : ''}
                </span>
              )}
            </span>
          </div>
          <RequestEventDetailBody
            key={event.requestId}
            event={event}
            displayCurrency={displayCurrency}
            usdToCnyRate={usdToCnyRate}
            initialTab={initialTab}
            navigation={onMove && index !== undefined && count !== undefined ? { onMove, index, count } : undefined}
            onPricingUpdated={onPricingUpdated}
          />
        </>
      )}
    </SideDrawer>
  );
}
