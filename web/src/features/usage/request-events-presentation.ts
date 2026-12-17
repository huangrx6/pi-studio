import type {
  BillingMode,
  PricingStatus,
  RequestEventItem,
  RequestEventOutcome,
  RequestEventSourceKind,
  RequestEventsSummary,
  UsageCurrency,
} from '../../types/usage-types';

const REASONING_LABELS: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

const SOURCE_KIND_LABELS: Record<RequestEventSourceKind, string> = {
  conversation: '项目线程',
  temporary: '临时对话',
  subagent: '子智能体',
  plan: '计划任务',
  compaction: '自动压缩',
  title: '自动命名',
  diagram: '画板图解',
  other: '其他',
};

const PRICING_STATUS_LABELS: Record<PricingStatus, string> = {
  provider_reported: '供应商实报',
  user_override: '自定义计价',
  catalog_exact: '目录估算',
  catalog_inferred: '参考基准模型',
  plan: '套餐内',
  free: '免费',
  unpriced: '未定价',
};

const OUTCOME_META: Record<RequestEventOutcome, { label: string; tone: 'success' | 'warning' | 'muted' | 'danger' }> = {
  done: { label: '成功', tone: 'success' },
  length: { label: '截断', tone: 'warning' },
  aborted: { label: '已中断', tone: 'muted' },
  failed: { label: '失败', tone: 'danger' },
};

function trimTrailingZeros(value: number, places: number): string {
  return value.toFixed(places).replace(/\.?0+$/, '');
}

export function formatEventTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—';
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  const second = String(date.getSeconds()).padStart(2, '0');
  return `${year}/${month}/${day} ${hour}:${minute}:${second}`;
}

export function formatCompactTokens(value: number, incomplete = false): string {
  if (incomplete) return '—';
  const amount = Math.max(0, Number(value) || 0);
  if (amount < 1_000) return String(Math.round(amount));
  if (amount < 1_000_000) return `${trimTrailingZeros(amount / 1_000, 2)}K`;
  if (amount < 1_000_000_000) return `${trimTrailingZeros(amount / 1_000_000, 2)}M`;
  return `${trimTrailingZeros(amount / 1_000_000_000, 2)}B`;
}

export function formatExactTokens(value: number): string {
  return new Intl.NumberFormat('zh-CN').format(Math.max(0, Math.round(Number(value) || 0)));
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatSpeed(tps: number, outputTokens: number, usageIncomplete = false): string {
  if (usageIncomplete || outputTokens <= 0 || !Number.isFinite(tps) || tps <= 0) return '—';
  if (tps >= 1_000) return `${trimTrailingZeros(tps / 1_000, 1)}K tok/s`;
  return `${tps.toFixed(1)} tok/s`;
}

export function formatCacheHitRate(ratio: number | null): { label: string; tone: 'good' | 'normal' | 'warn' | 'none' } {
  if (ratio === null || !Number.isFinite(ratio)) return { label: '—', tone: 'none' };
  const percent = Math.max(0, Math.min(100, ratio * 100));
  const label = percent >= 99.95 ? '100%' : percent === 0 ? '0%' : `${percent.toFixed(1)}%`;
  if (percent >= 80) return { label, tone: 'good' };
  if (percent >= 40) return { label, tone: 'normal' };
  return { label, tone: 'warn' };
}

export function currencySymbol(currency: UsageCurrency): string {
  return currency === 'CNY' ? '¥' : '$';
}

export function formatCurrencyAmount(amount: number, currency: UsageCurrency, exact = false): string {
  const value = Math.max(0, Number(amount) || 0);
  const symbol = currencySymbol(currency);
  if (value === 0) return `${symbol}0`;
  if (exact) {
    if (value < 0.000001) return `<${symbol}0.000001`;
    return `${symbol}${value.toFixed(value < 0.01 ? 6 : 4)}`;
  }
  if (value < 0.0001) return `<${symbol}0.0001`;
  if (value < 0.01) return `${symbol}${value.toFixed(4)}`;
  return `${symbol}${value.toFixed(2)}`;
}

export type FormattedEventCost = {
  label: string;
  title: string;
  tone: 'billed' | 'inferred' | 'plan' | 'free' | 'unpriced';
  amount: number;
};

export function formatEventCost(
  event: Pick<RequestEventItem, 'pricingStatus' | 'costUsd' | 'costNative' | 'costCurrency' | 'fxRateToUsd' | 'costBreakdown' | 'usageIncomplete'>,
  displayCurrency: UsageCurrency,
  usdToCnyRate: number,
): FormattedEventCost {
  const rate = Number.isFinite(usdToCnyRate) && usdToCnyRate > 0 ? usdToCnyRate : 7.2;

  if (event.pricingStatus === 'plan') {
    const refUsd = event.costBreakdown?.referenceCostUsd;
    const refText = refUsd && refUsd > 0
      ? `（等效参考价约 ${formatCurrencyAmount(displayCurrency === 'CNY' ? refUsd * rate : refUsd, displayCurrency)}）`
      : '';
    return {
      label: '套餐内',
      title: `该模型来源配置为套餐/订阅制，不计入按量账单${refText}`,
      tone: 'plan',
      amount: 0,
    };
  }

  if (event.pricingStatus === 'free') {
    return {
      label: '免费',
      title: '本地模型或免费层调用',
      tone: 'free',
      amount: 0,
    };
  }

  if (event.pricingStatus === 'unpriced' || event.usageIncomplete) {
    return {
      label: '—',
      title: event.usageIncomplete
        ? '上游流式响应未返回 Token 用量，无法估算费用'
        : '未匹配到该模型价格；点击行可在详情中配置自定义单价',
      tone: 'unpriced',
      amount: 0,
    };
  }

  // Exact zero-loss native CNY when displaying CNY, or convert using display rate
  let shownAmount: number;
  let secondaryHint = '';
  if (displayCurrency === 'CNY') {
    if (event.costCurrency === 'CNY') {
      shownAmount = event.costNative;
      secondaryHint = `原币种计价，按 ${event.fxRateToUsd} 折算 ${formatCurrencyAmount(event.costUsd, 'USD', true)}`;
    } else {
      shownAmount = event.costUsd * rate;
      secondaryHint = `原币种 ${formatCurrencyAmount(event.costUsd, 'USD', true)}（汇率 ${rate}）`;
    }
  } else {
    shownAmount = event.costUsd;
    if (event.costCurrency === 'CNY') {
      secondaryHint = `原币种 ${formatCurrencyAmount(event.costNative, 'CNY', true)}（冻结汇率 ${event.fxRateToUsd}）`;
    }
  }

  const baseLabel = formatCurrencyAmount(shownAmount, displayCurrency);
  const inferred = event.pricingStatus === 'catalog_inferred';
  const label = inferred && shownAmount > 0 ? `~${baseLabel}` : baseLabel;
  const statusLabel = PRICING_STATUS_LABELS[event.pricingStatus];
  const titleParts = [
    `${statusLabel}：${formatCurrencyAmount(shownAmount, displayCurrency, true)}`,
    secondaryHint,
  ].filter(Boolean);

  return {
    label,
    title: titleParts.join(' · '),
    tone: inferred ? 'inferred' : 'billed',
    amount: shownAmount,
  };
}

export function formatSummaryCost(
  summary: Pick<RequestEventsSummary, 'totalCostUsd' | 'totalNativeCny' | 'totalNativeUsd'>,
  displayCurrency: UsageCurrency,
  usdToCnyRate: number,
): string {
  const rate = Number.isFinite(usdToCnyRate) && usdToCnyRate > 0 ? usdToCnyRate : 7.2;
  if (displayCurrency === 'CNY') {
    const amount = summary.totalNativeCny + summary.totalNativeUsd * rate;
    return formatCurrencyAmount(amount, 'CNY');
  }
  return formatCurrencyAmount(summary.totalCostUsd, 'USD');
}

export function formatReasoningLabel(reasoning: string): string {
  const key = (reasoning || '').trim().toLowerCase();
  if (!key || key === 'off' || key === 'none') return '';
  return REASONING_LABELS[key] || reasoning;
}

export function formatModelHeading(event: Pick<RequestEventItem, 'displayName' | 'reasoning'>): string {
  const level = formatReasoningLabel(event.reasoning);
  return level ? `${event.displayName} (${level})` : event.displayName;
}

export function formatSourceKind(kind: RequestEventSourceKind): string {
  return SOURCE_KIND_LABELS[kind] || '其他';
}

export function formatPricingStatus(status: PricingStatus): string {
  return PRICING_STATUS_LABELS[status] || status;
}

export function formatBillingMode(mode: BillingMode): string {
  if (mode === 'plan') return '套餐 / 订阅制';
  if (mode === 'free') return '免费 / 本地';
  return '按量计费（自动）';
}

export function formatOutcome(outcome: RequestEventOutcome) {
  return OUTCOME_META[outcome] || OUTCOME_META.done;
}

/**
 * Adaptive 2nd line under model name:
 * - Cross-session view: show conversation title / non-conversation source tag / retry badge.
 * - Single-conversation locked view: hide redundant conversation title, show only subagent/compaction/retry.
 */
export function formatModelSubline(
  event: Pick<RequestEventItem, 'sourceKind' | 'conversationTitle' | 'attempt'>,
  lockedConversation: boolean,
): string {
  const parts: string[] = [];
  if (lockedConversation) {
    if (event.sourceKind !== 'conversation') {
      parts.push(formatSourceKind(event.sourceKind));
    }
  } else {
    if (event.sourceKind === 'conversation') {
      if (event.conversationTitle) parts.push(event.conversationTitle);
    } else if (event.sourceKind === 'compaction' || event.sourceKind === 'title') {
      parts.push(event.conversationTitle
        ? `${formatSourceKind(event.sourceKind)} · ${event.conversationTitle}`
        : formatSourceKind(event.sourceKind));
    } else {
      parts.push(event.conversationTitle
        ? `${formatSourceKind(event.sourceKind)} · ${event.conversationTitle}`
        : formatSourceKind(event.sourceKind));
    }
  }
  if (event.attempt > 1) {
    parts.push(`重试 #${event.attempt}`);
  }
  return parts.join(' · ');
}

export type EventDiagnostic = {
  tone: 'warning' | 'info' | 'danger';
  text: string;
};

export function buildEventDiagnostics(event: RequestEventItem): EventDiagnostic[] {
  const list: EventDiagnostic[] = [];
  if (event.usageIncomplete) {
    list.push({
      tone: 'warning',
      text: '上游流式响应未返回 Token 用量，速度与费用暂无法计算（部分兼容网关未实现 stream_options.include_usage）。',
    });
  }
  if (event.outcome === 'length') {
    list.push({
      tone: 'warning',
      text: '输出触达最大长度上限（stop_reason = length），回答可能已被截断。',
    });
  }
  if (event.attempt > 1) {
    list.push({
      tone: 'info',
      text: `本次为该任务第 ${event.attempt} 次重试请求。`,
    });
  }
  if (event.cacheHitRatio !== null && event.cacheHitRatio < 0.4) {
    list.push({
      tone: 'warning',
      text: `缓存命中率较低（${(event.cacheHitRatio * 100).toFixed(1)}%），可能由系统提示词/工具变更或缓存 TTL 过期导致。`,
    });
  }
  if (event.ttftMs !== null && event.ttftMs >= 10_000) {
    list.push({
      tone: 'info',
      text: `首字等待较长（TTFT ${formatLatency(event.ttftMs)}），可能受上游排队或深度思考前摇影响。`,
    });
  }
  if (event.costBreakdown?.tierAbove) {
    list.push({
      tone: 'info',
      text: `总输入超过 ${formatCompactTokens(event.costBreakdown.tierAbove)}，本次命中长上下文阶梯定价。`,
    });
  }
  if (event.costBreakdown?.serviceTierMultiplier && event.costBreakdown.serviceTierMultiplier !== 1) {
    list.push({
      tone: 'info',
      text: `服务档位 ${event.costBreakdown.serviceTier || ''} 倍率 ${event.costBreakdown.serviceTierMultiplier}x。`,
    });
  }
  if (event.costBreakdown?.modelMultiplier !== undefined) {
    list.push({
      tone: 'info',
      text: `本次使用模型倍率 ×${event.costBreakdown.modelMultiplier}，已替代来源默认倍率。`,
    });
  } else if (event.costBreakdown?.providerMultiplier && event.costBreakdown.providerMultiplier !== 1) {
    list.push({
      tone: 'info',
      text: `本次使用来源默认倍率 ×${event.costBreakdown.providerMultiplier}。`,
    });
  }
  return list;
}

export type PaginationToken = number | 'ellipsis';

/** Build compact 1-based page buttons (<= 7 slots) with ellipsis for large event tables. */
export function buildPaginationItems(currentPage: number, totalPages: number): PaginationToken[] {
  const total = Math.max(1, Math.floor(totalPages));
  const current = Math.min(total, Math.max(1, Math.floor(currentPage)));
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }
  if (current <= 3) {
    return [1, 2, 3, 4, 'ellipsis', total];
  }
  if (current >= total - 2) {
    return [1, 'ellipsis', total - 3, total - 2, total - 1, total];
  }
  return [1, 'ellipsis', current - 1, current, current + 1, 'ellipsis', total];
}
