import type { BillingMode, UsageCurrency } from '../../types/usage-types';

export type ProviderPresetGroup = 'international' | 'china' | 'gateway' | 'local';

export type ProviderProtocolVariant = {
  api: 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai';
  label: string;
  baseUrl: string;
  modelsUrl?: string;
  note?: string;
};

export type ProviderPreset = {
  id: string;
  name: string;
  shortName?: string;
  group: ProviderPresetGroup;
  description: string;
  defaultApi: ProviderProtocolVariant['api'];
  protocols: ProviderProtocolVariant[];
  billingMode: BillingMode;
  pricingCurrency: UsageCurrency | '';
  pricingMultiplier?: number;
  allowInferredPricing?: boolean;
  requiresKey?: boolean;
  keywords?: string[];
};

export const PROVIDER_PRESET_GROUPS: ReadonlyArray<{ id: ProviderPresetGroup; label: string }> = [
  { id: 'international', label: '国际官方' },
  { id: 'china', label: '国内官方' },
  { id: 'gateway', label: '聚合与中转' },
  { id: 'local', label: '本地与自定义' },
];

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  // ── 国际官方 ──
  {
    id: 'openai',
    name: 'OpenAI',
    group: 'international',
    description: 'GPT / o 系列官方接口，支持 Responses 与 Chat Completions 规范',
    defaultApi: 'openai-responses',
    protocols: [
      { api: 'openai-responses', label: 'OpenAI Responses', baseUrl: 'https://api.openai.com/v1', note: '推荐，支持最新推理与缓存特性' },
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://api.openai.com/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['gpt', 'o3', 'o4', 'codex', 'chatgpt'],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    group: 'international',
    description: 'Claude 官方 Messages 规范接口',
    defaultApi: 'anthropic-messages',
    protocols: [
      { api: 'anthropic-messages', label: 'Anthropic Messages', baseUrl: 'https://api.anthropic.com', modelsUrl: 'https://api.anthropic.com/v1/models' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['claude', 'opus', 'sonnet', 'haiku'],
  },
  {
    id: 'google-gemini',
    name: 'Google Gemini',
    group: 'international',
    description: 'Gemini 官方接口，支持原生 Gemini 与 OpenAI 兼容端点',
    defaultApi: 'google-generative-ai',
    protocols: [
      { api: 'google-generative-ai', label: 'Google Generative AI', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', note: '推荐，完整支持思考与缓存' },
      { api: 'openai-completions', label: 'OpenAI 兼容', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['gemini', 'google', 'aistudio'],
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    group: 'international',
    description: 'Grok 官方接口，支持 OpenAI 与 Anthropic 兼容规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://api.x.ai/v1' },
      { api: 'openai-responses', label: 'OpenAI Responses', baseUrl: 'https://api.x.ai/v1' },
      { api: 'anthropic-messages', label: 'Anthropic 兼容', baseUrl: 'https://api.x.ai', modelsUrl: 'https://api.x.ai/v1/models' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['grok', 'x.ai'],
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    group: 'international',
    description: 'Mistral / Codestral 官方 OpenAI 兼容接口',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://api.mistral.ai/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['codestral', 'pixtral', 'devstral'],
  },
  {
    id: 'groq',
    name: 'Groq',
    group: 'international',
    description: '超低延迟推理云，OpenAI 兼容规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://api.groq.com/openai/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['llama', 'fast', 'lpu'],
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    group: 'international',
    description: 'Sonar 联网搜索推理接口',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://api.perplexity.ai' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['sonar', 'search'],
  },
  {
    id: 'together',
    name: 'Together AI',
    group: 'international',
    description: '开源大模型托管平台，OpenAI 兼容规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://api.together.xyz/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['open-source', 'llama', 'qwen'],
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    group: 'international',
    description: '高性能推理云，OpenAI 兼容规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://api.fireworks.ai/inference/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['fast', 'inference'],
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    group: 'international',
    description: 'NVIDIA Build / NIM 官方 OpenAI 兼容接口',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://integrate.api.nvidia.com/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    keywords: ['nim', 'build.nvidia'],
  },

  // ── 国内官方 ──
  {
    id: 'deepseek',
    name: 'DeepSeek',
    group: 'china',
    description: '深度求索官方接口，支持 OpenAI 与 Anthropic 规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://api.deepseek.com/v1' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://api.deepseek.com/anthropic', modelsUrl: 'https://api.deepseek.com/v1/models' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['深度求索', 'deepseek-chat', 'deepseek-reasoner', 'r1', 'v3'],
  },
  {
    id: 'dashscope',
    name: '阿里云百炼 (通义千问)',
    shortName: '阿里云百炼',
    group: 'china',
    description: 'Qwen / 百炼官方接口，支持 OpenAI 与 Anthropic 兼容端点',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['qwen', 'aliyun', 'alibaba', '通义', '千问', '百炼'],
  },
  {
    id: 'volcengine',
    name: '火山方舟 (豆包)',
    shortName: '火山方舟',
    group: 'china',
    description: '字节跳动火山方舟官方接口，支持 Completions 与 Responses',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
      { api: 'openai-responses', label: 'OpenAI Responses', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['doubao', 'ark', 'bytedance', '火山', '豆包', '字节'],
  },
  {
    id: 'zhipu',
    name: '智谱 BigModel',
    group: 'china',
    description: 'GLM 官方按量接口，支持 OpenAI 与 Anthropic 规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://open.bigmodel.cn/api/anthropic' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['glm', 'zai', '智谱', 'bigmodel'],
  },
  {
    id: 'zhipu-coding',
    name: '智谱 Coding Plan',
    group: 'china',
    description: '智谱编程套餐专用端点，默认记为套餐内计费',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://open.bigmodel.cn/api/anthropic' },
    ],
    billingMode: 'plan',
    pricingCurrency: 'CNY',
    keywords: ['glm', 'zai', 'coding', '套餐', '智谱'],
  },
  {
    id: 'moonshot',
    name: 'Moonshot (Kimi)',
    shortName: 'Kimi',
    group: 'china',
    description: '月之暗面 Kimi 官方接口，支持 OpenAI 与 Anthropic 规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://api.moonshot.cn/v1' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://api.moonshot.cn/anthropic', modelsUrl: 'https://api.moonshot.cn/v1/models' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['kimi', '月之暗面', 'k2'],
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    group: 'china',
    description: 'MiniMax 国内官方接口，支持 OpenAI 与 Anthropic 规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://api.minimaxi.com/v1' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://api.minimaxi.com/anthropic' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['minimax', 'abab', 'm2', '海螺'],
  },
  {
    id: 'siliconflow',
    name: '硅基流动 (SiliconFlow)',
    shortName: '硅基流动',
    group: 'china',
    description: '国内多模型推理云，OpenAI 兼容规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://api.siliconflow.cn/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['siliconcloud', '硅基'],
  },
  {
    id: 'hunyuan',
    name: '腾讯混元',
    group: 'china',
    description: '腾讯云混元大模型官方 OpenAI 兼容接口',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['tencent', '腾讯', '混元'],
  },
  {
    id: 'qianfan',
    name: '百度千帆',
    group: 'china',
    description: '百度智能云千帆 V2 OpenAI 兼容接口',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://qianfan.baidubce.com/v2' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['baidu', 'ernie', '文心', '千帆'],
  },
  {
    id: 'mimo',
    name: '小米 MiMo',
    group: 'china',
    description: '小米 MiMo 官方接口，支持 OpenAI 与 Anthropic 规范',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://api.xiaomimimo.com/v1' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://api.xiaomimimo.com/anthropic' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'CNY',
    keywords: ['xiaomi', '小米', 'mimo'],
  },

  // ── 聚合与中转 ──
  {
    id: 'openrouter',
    name: 'OpenRouter',
    group: 'gateway',
    description: '全球统一路由聚合，自动返回服务商精准账单费用',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://openrouter.ai/api/v1' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://openrouter.ai/api', modelsUrl: 'https://openrouter.ai/api/v1/models' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    allowInferredPricing: true,
    keywords: ['router', 'aggregator', '聚合'],
  },
  {
    id: 'new-api',
    name: '中转网关 (New API / One API)',
    shortName: '中转网关',
    group: 'gateway',
    description: '自建或第三方中转站，支持主流四大接口规范与自定义倍率',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: '' },
      { api: 'openai-responses', label: 'OpenAI Responses', baseUrl: '' },
      { api: 'anthropic-messages', label: 'Anthropic Messages', baseUrl: '' },
      { api: 'google-generative-ai', label: 'Google Gemini', baseUrl: '' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    pricingMultiplier: 1,
    allowInferredPricing: true,
    keywords: ['one-api', 'new-api', 'relay', 'proxy', '中转', '网关'],
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    group: 'gateway',
    description: 'Hugging Face Inference Providers 统一路由',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://router.huggingface.co/v1' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    allowInferredPricing: true,
    keywords: ['hf', 'huggingface'],
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare AI Gateway',
    group: 'gateway',
    description: 'Cloudflare 网关兼容端点（需替换账户与网关名称）',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/compat' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/anthropic' },
    ],
    billingMode: 'auto',
    pricingCurrency: 'USD',
    allowInferredPricing: true,
    keywords: ['cf', 'workers', 'gateway'],
  },

  // ── 本地与自定义 ──
  {
    id: 'ollama',
    name: 'Ollama',
    group: 'local',
    description: '本地 Ollama 服务，默认免费且无需 API Key',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'http://127.0.0.1:11434/v1' },
      { api: 'anthropic-messages', label: 'Anthropic 规范', baseUrl: 'http://127.0.0.1:11434', modelsUrl: 'http://127.0.0.1:11434/v1/models' },
    ],
    billingMode: 'free',
    pricingCurrency: '',
    requiresKey: false,
    keywords: ['local', '本地'],
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    group: 'local',
    description: '本地 LM Studio 服务，默认免费且无需 API Key',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI 规范', baseUrl: 'http://127.0.0.1:1234/v1' },
    ],
    billingMode: 'free',
    pricingCurrency: '',
    requiresKey: false,
    keywords: ['local', '本地', 'mlx', 'gguf'],
  },
  {
    id: 'vllm',
    name: 'vLLM / 本地服务',
    group: 'local',
    description: '本地或内网 vLLM / SGLang / LocalAI OpenAI 兼容服务',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: 'http://127.0.0.1:8000/v1' },
      { api: 'openai-responses', label: 'OpenAI Responses', baseUrl: 'http://127.0.0.1:8000/v1' },
    ],
    billingMode: 'free',
    pricingCurrency: '',
    requiresKey: false,
    keywords: ['sglang', 'localai', 'llama.cpp', '本地'],
  },
  {
    id: 'custom',
    name: '自定义来源',
    group: 'local',
    description: '手动填写服务地址、接口规范与计费方式',
    defaultApi: 'openai-completions',
    protocols: [
      { api: 'openai-completions', label: 'OpenAI Completions', baseUrl: '' },
      { api: 'openai-responses', label: 'OpenAI Responses', baseUrl: '' },
      { api: 'anthropic-messages', label: 'Anthropic Messages', baseUrl: '' },
      { api: 'google-generative-ai', label: 'Google Gemini', baseUrl: '' },
    ],
    billingMode: 'auto',
    pricingCurrency: '',
    allowInferredPricing: true,
    keywords: ['manual', '自定义', 'openai', 'anthropic', 'gemini'],
  },
];

const PRESET_ALIASES: Record<string, string> = {
  google: 'google-gemini',
  gemini: 'google-gemini',
  'minimax-cn': 'minimax',
  zai: 'zhipu',
  'zai-coding-cn': 'zhipu-coding',
  'zhipuai-coding-plan': 'zhipu-coding',
  zhipuai: 'zhipu',
  kimi: 'moonshot',
  qwen: 'dashscope',
  alibaba: 'dashscope',
  aliyun: 'dashscope',
  ark: 'volcengine',
  doubao: 'volcengine',
  bytedance: 'volcengine',
  tencent: 'hunyuan',
  baidu: 'qianfan',
  xiaomi: 'mimo',
  'one-api': 'new-api',
};

export function findProviderPreset(providerId: string): ProviderPreset | undefined {
  const normalized = String(providerId || '').trim().toLowerCase();
  if (!normalized) return undefined;
  const direct = PROVIDER_PRESETS.find((preset) => preset.id === normalized);
  if (direct) return direct;
  const aliased = PRESET_ALIASES[normalized];
  if (aliased) return PROVIDER_PRESETS.find((preset) => preset.id === aliased);
  // Support numbered / suffixed clones such as openai-2, deepseek-anthropic
  const sorted = [...PROVIDER_PRESETS].sort((a, b) => b.id.length - a.id.length);
  for (const preset of sorted) {
    if (preset.id !== 'custom' && normalized.startsWith(`${preset.id}-`)) return preset;
  }
  for (const [alias, targetId] of Object.entries(PRESET_ALIASES)) {
    if (normalized.startsWith(`${alias}-`)) {
      return PROVIDER_PRESETS.find((preset) => preset.id === targetId);
    }
  }
  return undefined;
}

export function nextAvailableProviderId(baseId: string, existingIds: Iterable<string>): string {
  const taken = new Set(Array.from(existingIds, (id) => id.toLowerCase()));
  const clean = baseId === 'custom' ? '' : baseId.trim();
  if (!clean || !taken.has(clean.toLowerCase())) return clean;
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${clean}-${index}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${clean}-${Date.now().toString(36).slice(-4)}`;
}

/** Only suggest a plan for a dedicated endpoint. Shared API URLs do not reveal the subscription. */
export function dedicatedPlanPreset(baseUrl: string): ProviderPreset | undefined {
  const url = baseUrl.trim().replace(/\/+$/, '');
  if (!url) return undefined;
  const matches = PROVIDER_PRESETS.filter(preset =>
    preset.protocols.some(variant => variant.baseUrl.replace(/\/+$/, '') === url));
  return matches.length && matches.every(preset => preset.billingMode === 'plan') ? matches[0] : undefined;
}

export function isLocalProviderBaseUrl(baseUrl?: string): boolean {
  const raw = String(baseUrl || '').trim();
  if (!raw) return false;
  try {
    const { hostname } = new URL(raw);
    const host = hostname.toLowerCase();
    return host === 'localhost'
      || host === '127.0.0.1'
      || host === '::1'
      || host === '[::1]'
      || host === '0.0.0.0'
      || host.endsWith('.local');
  } catch {
    return false;
  }
}

export function apiSpecShortLabel(api?: string): string {
  switch (api) {
    case 'openai-responses':
      return 'OpenAI Responses';
    case 'anthropic-messages':
      return 'Anthropic';
    case 'google-generative-ai':
      return 'Gemini';
    case 'openai-completions':
    default:
      return 'OpenAI';
  }
}
