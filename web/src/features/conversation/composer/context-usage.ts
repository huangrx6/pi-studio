/**
 * 上下文占用估算：把会话里最新的用量读数换算成“已用 tokens / 窗口百分比”。
 *
 * 数据来源只有两类，都来自 Durable 投影：
 *  - assistant / toolResult 消息上的 `usage`（该次请求的 token 消耗，含缓存读写）；
 *  - 当前模型在模型目录里的 `contextWindow`。
 *
 * 一次请求的 `input + cacheRead + cacheWrite + output` 就是那次请求结束时的上下文
 * 大小，和 Durable 判断压缩阈值时用的估算同一量级。之后新增的消息尚未计入，因此
 * 界面上把它当作“已用（近似）”，宁可低估也不虚构精度。
 */

export type ContextUsage = {
  /** 已用 tokens（最近一次请求的输入 + 缓存 + 输出）。 */
  usedTokens: number;
  /** 上下文窗口；未知时为 0。 */
  contextWindow: number;
  /** 0–100 的整数百分比；窗口未知时为 0。 */
  percent: number;
  /** 该读数来自哪条消息的时间戳，便于界面提示数据新鲜度。 */
  at?: number;
};

type UsageLike = {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  totalTokens?: unknown;
};

type MessageLike = {
  role?: string;
  timestamp?: number;
  usage?: unknown;
};

function positive(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

/** 一次请求的上下文大小：四项相加；缺失时退回提供方给出的 totalTokens。 */
export function usageTokens(usage: unknown): number {
  if (!usage || typeof usage !== 'object') return 0;
  const value = usage as UsageLike;
  const sum = positive(value.input)
    + positive(value.output)
    + positive(value.cacheRead)
    + positive(value.cacheWrite);
  return sum > 0 ? sum : positive(value.totalTokens);
}

/**
 * 取最新一条带用量读数的消息。流式输出时正在生成的消息也在其中，因此百分比会随
 * 回合推进刷新；没有任何读数（新会话或提供方不回传用量）时返回 null。
 */
export function contextUsage(
  messages: readonly MessageLike[] | undefined,
  contextWindow: number,
): ContextUsage | null {
  const window = positive(contextWindow);
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    if (!message || typeof message !== 'object') continue;
    const tokens = usageTokens(message.usage);
    if (tokens <= 0) continue;
    return {
      usedTokens: tokens,
      contextWindow: window,
      percent: window > 0 ? Math.min(100, Math.round((tokens / window) * 100)) : 0,
      ...(Number.isFinite(Number(message.timestamp)) ? { at: Number(message.timestamp) } : {}),
    };
  }
  return null;
}

/** 紧凑的 token 文案：12.4k / 1.2M，界面标题与提示共用。 */
export function compactTokens(value: number): string {
  const tokens = Math.max(0, Math.round(Number(value) || 0));
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${millions >= 10 ? Math.round(millions) : millions.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const thousands = tokens / 1_000;
    return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1)}k`;
  }
  return String(tokens);
}

export type ContextPolicy = {
  modelRef: string;
  contextWindow: number;
  autoCompactPercent: number;
  compactAtTokens: number | null;
};

const nonnegative = (value: number) => Number.isFinite(value) ? Math.max(0, value) : 0;

/** Display the same denominator in the ring, percentage and token count. */
export function contextUsagePresentation(usage: ContextUsage | null, policy: ContextPolicy | null) {
  const window = nonnegative(policy ? policy.contextWindow : usage?.contextWindow ?? 0);
  const used = nonnegative(usage?.usedTokens ?? 0);
  const known = Boolean(usage) && window > 0;
  const percent = known ? Math.min(100, Math.round(used / window * 100)) : 0;
  const compactAt = policy?.compactAtTokens;
  const activeThreshold = window > 0 && typeof compactAt === 'number' && Number.isFinite(compactAt) && compactAt > 0;
  const effectivePercent = activeThreshold ? compactAt / window * 100 : 0;
  const actualPercent = known ? used / window * 100 : 0;
  const tone = !known || !activeThreshold ? 'neutral'
    : used >= compactAt ? 'critical'
      : actualPercent >= Math.max(0, effectivePercent - 10) ? 'warning' : 'neutral';
  const label = !usage ? '上下文用量尚未统计'
    : known ? `上下文估算已用 ${percent}%` : `上下文估算已用 ${compactTokens(used)} tokens`;
  const detail = known
    ? `${compactTokens(used)} / ${compactTokens(window)} tokens · 估算剩余 ${compactTokens(Math.max(0, window - used))}`
    : usage ? `已用约 ${compactTokens(used)} tokens · 窗口未知` : '尚无上下文读数';
  const compactionHint = !policy ? '自动压缩策略尚未读取。'
    : activeThreshold ? `约用到 ${compactTokens(compactAt)} tokens（窗口的 ${Math.round(effectivePercent)}%）时自动压缩；压缩期间当前请求暂停，完成后继续。`
      : policy.autoCompactPercent === 0 || window > 0 ? '自动按比例压缩未启用。'
        : '当前模型窗口未知，无法计算按比例压缩阈值；实际压缩以运行时配置为准。';
  return { known, used, percent, tone, label, detail, compactionHint };
}

export type ContextCacheUsage = {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  /** 本步新增输入（未命中输入 + 缓存写入）。 */
  newInputTokens: number;
  /** 本步总输入（缓存复用 + 新增输入）。 */
  promptTokens: number;
  cacheReusePercent: number;
  newInputPercent: number;
};

/** 提取最近一条带用量读数消息的缓存复用与新增输入拆分。 */
export function contextCacheUsage(
  messages: readonly MessageLike[] | undefined,
): ContextCacheUsage | null {
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    if (!message || typeof message !== 'object' || !message.usage || typeof message.usage !== 'object') continue;
    const raw = message.usage as UsageLike;
    const inputTokens = positive(raw.input);
    const cacheReadTokens = positive(raw.cacheRead);
    const cacheWriteTokens = positive(raw.cacheWrite);
    const outputTokens = positive(raw.output);
    const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
    if (promptTokens <= 0) continue;
    const newInputTokens = inputTokens + cacheWriteTokens;
    const cacheReusePercent = Math.min(100, Math.max(0, (cacheReadTokens / promptTokens) * 100));
    const newInputPercent = Math.max(0, 100 - cacheReusePercent);
    return {
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      newInputTokens,
      promptTokens,
      cacheReusePercent,
      newInputPercent,
    };
  }
  return null;
}

export type ContextBreakdownKey =
  | 'messages'
  | 'toolResults'
  | 'systemPrompt'
  | 'systemTools'
  | 'rules'
  | 'subagents'
  | 'skills'
  | 'plugins'
  | 'mcpTools'
  | 'other'
  | 'remaining';

export type ContextBreakdownRow = {
  key: ContextBreakdownKey;
  label: string;
  tokens: number;
  percent: number;
  count?: number;
};

type TraceStatsLike = {
  systemChars?: number;
  userChars?: number;
  assistantChars?: number;
  toolResultChars?: number;
  toolDefinitionCount?: number;
  estimatedChars?: number;
  breakdown?: {
    systemPromptChars?: number;
    rulesChars?: number;
    skillsChars?: number;
    subagentsChars?: number;
    systemToolsChars?: number;
    systemToolCount?: number;
    mcpToolsChars?: number;
    mcpToolCount?: number;
    extensionToolsChars?: number;
    extensionToolCount?: number;
    otherOverheadChars?: number;
  };
};

/**
 * 把最近请求的真实字符分布按实际上下文用量（或字符/4 估算）折算成各项 token 与窗口占比。
 * 仅展示实际存在的非零分类，不虚构未采集数据。
 */
export function buildContextBreakdown(
  usedTokens: number,
  contextWindow: number,
  stats?: TraceStatsLike,
): ContextBreakdownRow[] {
  if (!stats || !Number.isFinite(stats.estimatedChars) || (stats.estimatedChars || 0) <= 0) {
    return [];
  }
  const totalChars = Math.max(1, stats.estimatedChars || 0);
  const effectiveUsed = usedTokens > 0 ? usedTokens : Math.round(totalChars / 4);
  const denominator = contextWindow > 0 ? contextWindow : effectiveUsed;
  const toTokens = (chars: number) => Math.round((Math.max(0, chars) / totalChars) * effectiveUsed);
  const toPercent = (tokens: number) => (denominator > 0 ? Math.min(100, (tokens / denominator) * 100) : 0);

  const rawRows: Array<{ key: ContextBreakdownKey; label: string; chars: number; count?: number }> = [];
  const chatChars = positive(stats.userChars) + positive(stats.assistantChars);
  const toolResultChars = positive(stats.toolResultChars);

  if (stats.breakdown) {
    const b = stats.breakdown;
    const messageTotalChars = chatChars + toolResultChars;
    if (messageTotalChars > 0) {
      rawRows.push({ key: 'messages', label: '消息', chars: messageTotalChars });
    }
    if (positive(b.systemPromptChars) > 0) {
      rawRows.push({ key: 'systemPrompt', label: '系统提示', chars: positive(b.systemPromptChars) });
    }
    if (positive(b.systemToolsChars) > 0) {
      rawRows.push({
        key: 'systemTools',
        label: '系统工具',
        chars: positive(b.systemToolsChars),
        count: positive(b.systemToolCount) || undefined,
      });
    }
    if (positive(b.rulesChars) > 0) {
      rawRows.push({ key: 'rules', label: '规则', chars: positive(b.rulesChars) });
    }
    if (positive(b.subagentsChars) > 0) {
      rawRows.push({ key: 'subagents', label: '子智能体', chars: positive(b.subagentsChars) });
    }
    if (positive(b.skillsChars) > 0) {
      rawRows.push({ key: 'skills', label: '技能', chars: positive(b.skillsChars) });
    }
    if (positive(b.extensionToolsChars) > 0) {
      rawRows.push({
        key: 'plugins',
        label: '插件与扩展',
        chars: positive(b.extensionToolsChars),
        count: positive(b.extensionToolCount) || undefined,
      });
    }
    if (positive(b.mcpToolsChars) > 0) {
      rawRows.push({
        key: 'mcpTools',
        label: 'MCP 工具',
        chars: positive(b.mcpToolsChars),
        count: positive(b.mcpToolCount) || undefined,
      });
    }
    if (positive(b.otherOverheadChars) > 0) {
      rawRows.push({ key: 'other', label: '其他开销', chars: positive(b.otherOverheadChars) });
    }
  } else {
    const systemChars = positive(stats.systemChars);
    const toolDefChars = Math.max(0, totalChars - systemChars - chatChars - toolResultChars);
    if (chatChars > 0) rawRows.push({ key: 'messages', label: '消息', chars: chatChars });
    if (toolResultChars > 0) rawRows.push({ key: 'toolResults', label: '工具返回', chars: toolResultChars });
    if (systemChars > 0) rawRows.push({ key: 'systemPrompt', label: '系统提示', chars: systemChars });
    if (toolDefChars > 0) {
      rawRows.push({
        key: 'systemTools',
        label: '工具定义',
        chars: toolDefChars,
        count: positive(stats.toolDefinitionCount) || undefined,
      });
    }
  }

  const rows: ContextBreakdownRow[] = rawRows
    .map((item) => {
      const tokens = toTokens(item.chars);
      return {
        key: item.key,
        label: item.label,
        tokens,
        percent: toPercent(tokens),
        ...(item.count ? { count: item.count } : {}),
      };
    })
    .filter((item) => item.tokens > 0);

  if (contextWindow > 0) {
    const remaining = Math.max(0, contextWindow - effectiveUsed);
    rows.push({
      key: 'remaining',
      label: '剩余空间',
      tokens: remaining,
      percent: toPercent(remaining),
    });
  }

  return rows;
}
