import type { EffectiveModelPricing, UsageCurrency } from '../../types/usage-types';

const REASONING_LEVEL_LABELS: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

export function reasoningLevelPills(levels?: readonly string[]): string[] {
  if (!Array.isArray(levels) || levels.length === 0) return [];
  return levels
    .filter((level) => level && level !== 'off' && level !== 'default')
    .map((level) => REASONING_LEVEL_LABELS[level] || level);
}

export function convertUnitRate(
  rate: number,
  fromCurrency: UsageCurrency,
  toCurrency: UsageCurrency,
  fxRate: number,
): number {
  if (!Number.isFinite(rate) || rate < 0) return 0;
  if (fromCurrency === toCurrency) return rate;
  const safeFx = Number.isFinite(fxRate) && fxRate > 0 ? fxRate : 7.2;
  return fromCurrency === 'USD' ? rate * safeFx : rate / safeFx;
}

function formatCompactDecimal(value: number, minDecimals = 0): string {
  if (!Number.isFinite(value) || value <= 0) return minDecimals > 0 ? (0).toFixed(minDecimals) : '0';
  let raw: string;
  if (value >= 100) raw = Number(value.toFixed(1)).toString();
  else if (value >= 1) raw = Number(value.toFixed(3)).toString();
  else if (value >= 0.01) raw = Number(value.toFixed(4)).toString();
  else raw = Number(value.toFixed(5)).toString();
  if (minDecimals <= 0) return raw;
  const dotIndex = raw.indexOf('.');
  if (dotIndex === -1) return `${raw}.${'0'.repeat(minDecimals)}`;
  const decimals = raw.length - dotIndex - 1;
  return decimals < minDecimals ? `${raw}${'0'.repeat(minDecimals - decimals)}` : raw;
}

export function formatUnitRate(
  rate: number | undefined | null,
  fromCurrency: UsageCurrency,
  displayCurrency: UsageCurrency,
  fxRate: number,
  { zeroAsDash = false, minDecimals = 0, fixedDecimals }: { zeroAsDash?: boolean; minDecimals?: number; fixedDecimals?: number } = {},
): string {
  if (rate === undefined || rate === null || !Number.isFinite(rate)) return '-';
  if (rate <= 0) {
    if (zeroAsDash) return '-';
    const decimals = fixedDecimals ?? minDecimals;
    return `${displayCurrency === 'CNY' ? '¥' : '$'}${decimals > 0 ? (0).toFixed(decimals) : '0'}`;
  }
  const converted = convertUnitRate(rate, fromCurrency, displayCurrency, fxRate);
  const symbol = displayCurrency === 'CNY' ? '¥' : '$';
  if (fixedDecimals !== undefined && converted >= Math.pow(10, -fixedDecimals)) {
    return `${symbol}${converted.toFixed(fixedDecimals)}`;
  }
  return `${symbol}${formatCompactDecimal(converted, minDecimals)}`;
}

export function formatPricingStatusText(pricing: EffectiveModelPricing): string {
  if (pricing.rates && (pricing.modelMultiplier !== undefined || pricing.providerMultiplier !== 1)) {
    const basis = pricing.inferred || pricing.pricingStatus === 'catalog_inferred' ? '参考估算' : '目录价';
    return `${basis} · ${pricing.modelMultiplier !== undefined ? '模型' : '来源'} ×${pricing.modelMultiplier ?? pricing.providerMultiplier}`;
  }
  switch (pricing.pricingStatus) {
    case 'plan':
      return '套餐 / 订阅内计费';
    case 'free':
      return '免费 / 本地运行';
    case 'unpriced':
      return '未匹配目录价 · 点击设置';
    case 'user_override':
      return '自定义单价';
    case 'catalog_inferred':
      return '参考估算';
    case 'provider_reported':
      return '服务商实付账单';
    case 'catalog_exact':
    default:
      return '官方目录价';
  }
}

export function formatMultiplierPreview(
  standard: EffectiveModelPricing,
  multiplier: number,
  displayCurrency: UsageCurrency,
  fxRate: number,
) {
  if (!standard.rates || !Number.isFinite(multiplier) || multiplier < 0.0001 || multiplier > 1000) return '';
  const unit = (value: number) => formatUnitRate(value * multiplier, standard.currency, displayCurrency, fxRate);
  return `每百万 Token 预计输入 ${unit(standard.rates.input)}，输出 ${unit(standard.rates.output)}。`;
}

export function formatCompactRateGlance(
  pricing: EffectiveModelPricing | undefined,
  displayCurrency: UsageCurrency,
  fxRate: number,
): { text: string; tone: 'billed' | 'plan' | 'free' | 'unpriced'; title: string } {
  if (!pricing?.rates || ['unpriced', 'plan', 'free'].includes(pricing.pricingStatus)) {
    if (pricing?.pricingStatus === 'plan') {
      return { text: '套餐内', tone: 'plan', title: '套餐 / 订阅内计费，不计入按量账单（点击调整）' };
    }
    if (pricing?.pricingStatus === 'free') {
      return { text: '免费', tone: 'free', title: '免费 / 本地部署（点击调整）' };
    }
    return { text: '未定价', tone: 'unpriced', title: '未匹配到目录单价，点击快速设置每百万 Token 价格' };
  }
  const inputText = formatUnitRate(pricing.rates.input, pricing.currency, displayCurrency, fxRate);
  const outputText = formatUnitRate(pricing.rates.output, pricing.currency, displayCurrency, fxRate);
  const cacheReadText = pricing.rates.cacheRead > 0
    ? `，缓存读取 ${formatUnitRate(pricing.rates.cacheRead, pricing.currency, displayCurrency, fxRate)}`
    : '';
  const cacheWriteText = pricing.rates.cacheWrite > 0
    ? `，缓存写入 ${formatUnitRate(pricing.rates.cacheWrite, pricing.currency, displayCurrency, fxRate)}`
    : '';
  const sourceNote = formatPricingStatusText(pricing);
  return {
    text: `${inputText} / ${outputText}`,
    tone: 'billed',
    title: `${sourceNote}（每百万 Token）：输入 ${inputText}，输出 ${outputText}${cacheReadText}${cacheWriteText}。点击编辑单价`,
  };
}

export function formatCatalogUpdatedAt(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '尚未拉取远程价格目录';
  const diffMs = Math.max(0, Date.now() - ts);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return '价格目录更新于 刚刚';
  if (minutes < 60) return `价格目录更新于 ${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `价格目录更新于 ${hours} 小时前`;
  const date = new Date(ts);
  return `价格目录更新于 ${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
