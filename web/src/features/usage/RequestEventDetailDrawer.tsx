import { useEffect, useId, useRef, useState } from 'react';
import {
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
import { Select } from '../../shared/ui/Select';
import { DrawerTools, SideDrawer } from '../../shared/ui/SideDrawer';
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
    <div className="req-pricing-editor" ref={editorRef}>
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

function TokenBreakdown({ event, totalTokens }: { event: RequestEventItem; totalTokens: number }) {
  const share = (count: number) => (totalTokens > 0 ? (count / totalTokens) * 100 : 0);

  const breakdown = event.costBreakdown;
  const rates = breakdown?.rates;
  const parts = breakdown?.parts;
  const rateCurrency: UsageCurrency = breakdown?.currency || event.costCurrency || 'USD';

  const tokenRows = [
    { key: 'input', tone: 'input', label: '未命中输入', count: event.inputTokens },
    { key: 'cacheRead', tone: 'cache-read', label: '缓存读取', count: event.cacheReadTokens },
    { key: 'cacheWrite', tone: 'cache-write', label: '缓存写入', count: event.cacheWriteTokens },
    { key: 'output', tone: 'output', label: '输出（含思考）', count: event.outputTokens },
  ] as const;
  const visibleRows = tokenRows.filter(row => row.key !== 'cacheWrite' || row.count > 0 || rates?.cacheWrite);
  const showShare = !rates && !parts && totalTokens > 0;

  return (
    <>
      {totalTokens > 0 && (
        <div className="req-token-bar" aria-hidden="true">
          {visibleRows.map(row => row.count > 0 && (
            <i key={row.key} className={`is-${row.tone}`} style={{ width: `${share(row.count)}%` }} />
          ))}
        </div>
      )}
      <table className="req-cost-table">
        <thead>
          <tr>
            <th scope="col">构成</th>
            <th scope="col">Token</th>
            {rates && <th scope="col" className="req-rate">单价 / 百万</th>}
            {parts && <th scope="col">小计</th>}
            {showShare && <th scope="col">占比</th>}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map(({ key, tone, label, count }) => {
            const rate = rates && `${currencySymbol(rateCurrency)}${rates[key]}`;
            return (
              <tr key={key}>
                <th scope="row">
                  <i className={`req-dot is-${tone}`} />{label}
                  {key === 'cacheWrite' && event.cacheWrite1hTokens > 0 && (
                    <small>含 1h {formatExactTokens(event.cacheWrite1hTokens)}</small>
                  )}
                  {rate && <small className="req-rate-inline">{rate} / 百万</small>}
                </th>
                <td>{formatExactTokens(count)}</td>
                {rate && <td className="req-rate">{rate}</td>}
                {parts && <td>{formatCurrencyAmount(parts[key], rateCurrency, true)}</td>}
                {showShare && <td>{share(count).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%</td>}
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
            {showShare && <td>100%</td>}
          </tr>
        </tfoot>
      </table>
    </>
  );
}

export function RequestEventDetailBody({
  event,
  displayCurrency,
  usdToCnyRate,
  initialTab = 'overview',
  onPricingUpdated,
}: {
  event: RequestEventItem;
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
              ? '此类型请求（如自动命名或后台任务）不保存完整发送载荷。'
              : '该请求的指标与费用记录完整保留，但脱敏发送载荷快照已超出最近 200 条存储配额自动清理或未记录。',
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
  const hit = formatCacheHitRate(event.cacheHitRatio);
  const diagnostics = buildEventDiagnostics(event);
  const pricingNote = event.usageIncomplete ? '未收到完整用量，无法列出 Token 明细。'
    : event.pricingStatus === 'plan' || event.pricingStatus === 'free' ? cost.title
    : event.pricingStatus === 'unpriced' ? '未匹配到模型价格，可为此模型配置单价。'
    : event.pricingStatus === 'provider_reported' ? '费用由供应商返回。'
    : '按 Token 用量与单价估算，不含按次附加费。实际费用以供应商账单为准。';

  const totalDuration = Math.max(0, event.durationMs || 0);
  const ttft = event.ttftMs !== null && event.ttftMs >= 0 ? Math.min(event.ttftMs, totalDuration) : null;
  const generationMs = ttft !== null ? totalDuration - ttft : null;
  const ttftPercent = ttft !== null && totalDuration > 0 ? (ttft / totalDuration) * 100 : 0;

  const totalTokens = event.inputTokens + event.cacheReadTokens + event.cacheWriteTokens + event.outputTokens;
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
      <div className="req-detail-tabs" role="tablist" aria-label="请求详情视图"
        onKeyDown={e => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
          e.preventDefault();
          const next = e.key === 'Home' ? 'overview' : e.key === 'End' ? 'payload' : tab === 'overview' ? 'payload' : 'overview';
          setTab(next);
          document.getElementById(`${tabId}-${next}`)?.focus();
        }}
      >
        {([['overview', '概览与计费'], ['payload', '发送载荷']] as const).map(([value, label]) => (
          <button key={value} id={`${tabId}-${value}`} type="button" role="tab"
            aria-selected={tab === value} aria-controls={`${tabId}-panel`} tabIndex={tab === value ? 0 : -1}
            onClick={() => setTab(value)}>
            {label}
          </button>
        ))}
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

          <dl className="req-metrics-grid">
            <div><dt>总耗时</dt><dd>{formatLatency(totalDuration)}</dd></div>
            <div><dt>生成速度</dt><dd>{formatSpeed(event.tps, event.outputTokens, event.usageIncomplete)}</dd></div>
            <div><dt>Token 总量</dt><dd>{tokenTotal}</dd></div>
            <div><dt>本次费用</dt><dd title={cost.title}>{cost.label}</dd></div>
          </dl>

          <section className="req-detail-section">
            <h4>响应详情</h4>
            {ttft !== null && totalDuration > 0 && (
              <div className="req-timing-waterfall" aria-hidden="true">
                <i className="is-ttft" style={{ width: `${ttftPercent}%` }} />
                <i className="is-gen" style={{ width: `${100 - ttftPercent}%` }} />
              </div>
            )}
            <dl className="req-timing-legend">
              <div><dt><i className="req-dot is-ttft" />首字等待 (TTFT)</dt><dd>{formatLatency(ttft)}</dd></div>
              <div><dt><i className="req-dot is-gen" />生成阶段</dt><dd>{formatLatency(generationMs)}</dd></div>
              <div><dt>缓存命中率</dt><dd>{hit.label}</dd></div>
              <div><dt>结束原因</dt><dd>{event.stopReason || (event.status === 'failed' ? 'error' : '—')}</dd></div>
            </dl>
          </section>

          <section className="req-detail-section">
            <div className="req-detail-section-head">
              <h4>Token 与计费</h4>
              <span className={`req-pricing-badge is-${event.pricingStatus}`}>
                {formatPricingStatus(event.pricingStatus)}
              </span>
              {!pricingOpen && (
                <button type="button" className="text-button" onClick={() => setPricingOpen(true)}>
                  <SlidersHorizontal aria-hidden="true" />
                  {event.pricingStatus === 'unpriced' ? '配置单价' : '调整计费'}
                </button>
              )}
            </div>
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
            {!event.usageIncomplete && <TokenBreakdown event={event} totalTokens={totalTokens} />}
            <p className="req-detail-note">
              {pricingNote}
              {event.costBreakdown?.matchedRef && <span>参考模型 · {event.costBreakdown.matchedRef}</span>}
            </p>
          </section>

          <details
            className="req-detail-tech"
            onToggle={(e) => {
              if (e.currentTarget.open) {
                e.currentTarget.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
              }
            }}
          >
            <summary>
              <span>技术标识与归属</span>
              <ChevronDown aria-hidden="true" />
            </summary>
            <dl className="req-tech-facts">
              <dt>供应商</dt><dd>{event.providerName} ({event.providerId})</dd>
              <dt>模型 ID</dt><dd>{event.modelId}</dd>
              <dt>接口规范</dt><dd>{event.api || '—'}</dd>
              <dt>请求来源</dt><dd>{formatSourceKind(event.sourceKind)}</dd>
              <dt>请求 ID</dt><dd className="is-mono">{event.requestId}</dd>
              {event.providerResponseId && <><dt>上游 Response ID</dt><dd className="is-mono">{event.providerResponseId}</dd></>}
              {event.durableTaskId && <><dt>任务 / 重试</dt><dd className="is-mono">#{event.durableTaskId} · attempt {event.attempt}</dd></>}
              {event.workspace && <><dt>工作区</dt><dd className="is-mono">{event.workspace}</dd></>}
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
  const closeRef = useRef<HTMLButtonElement>(null);
  const outcome = formatOutcome(event.outcome);
  const canJumpConversation = Boolean(
    onOpenConversation
    && event.conversationExists
    && event.conversationPublicId
    && !event.conversationPublicId.startsWith('temp:'),
  );

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <SideDrawer customHeader
      label="调用记录详情"
      expandWidth="wide"
      className="req-detail-drawer"
      onClose={onClose}
    >
      {({ requestClose }) => (
        <>
          <header className="req-detail-header">
            <div className="req-detail-topbar" data-panel-bar>
              <strong title={formatModelHeading(event)}>{formatModelHeading(event)}</strong>
              <div className="req-detail-controls">
                <DrawerTools />
                <button
                  ref={closeRef}
                  type="button"
                  className="icon-button"
                  aria-label="关闭请求详情"
                  title="关闭（Esc）"
                  onClick={() => requestClose()}
                >
                  <X />
                </button>
              </div>
            </div>
            <div className="req-detail-meta">
              <span className={`req-outcome-pill is-${outcome.tone}`}>
                <i aria-hidden="true" />{outcome.label}
              </span>
              <span>{formatEventTime(event.startedAt)}</span>
              <span className="req-detail-source">
                {formatSourceKind(event.sourceKind)}
                {event.conversationTitle && (
                  <>
                    <span>·</span>
                    {canJumpConversation ? (
                      <button
                        type="button"
                        className="req-detail-jump"
                        onClick={() => requestClose(() => onOpenConversation?.(event.conversationPublicId))}
                        title={`跳转到会话「${event.conversationTitle}」`}
                      >
                        <span>{event.conversationTitle}</span>
                        <ArrowUpRight aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="req-detail-conv-name" title={event.conversationTitle}>
                        {event.conversationTitle}{!event.conversationExists && event.conversationPublicId ? '（已删除）' : ''}
                      </span>
                    )}
                  </>
                )}
              </span>
            </div>
          </header>

          <RequestEventDetailBody
            key={event.requestId}
            event={event}
            displayCurrency={displayCurrency}
            usdToCnyRate={usdToCnyRate}
            initialTab={initialTab}
            onPricingUpdated={onPricingUpdated}
          />

          {onMove && index !== undefined && count !== undefined && count > 1 && (
            <nav className="req-detail-nav" aria-label="切换请求记录">
              <button type="button" disabled={index <= 0} onClick={() => onMove(-1)}>
                <ChevronLeft aria-hidden="true" />上一条
              </button>
              <span>{index + 1} / {count}</span>
              <button type="button" disabled={index + 1 >= count} onClick={() => onMove(1)}>
                下一条<ChevronRight aria-hidden="true" />
              </button>
            </nav>
          )}
        </>
      )}
    </SideDrawer>
  );
}
