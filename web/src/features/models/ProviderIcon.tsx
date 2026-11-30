/**
 * 模型来源（provider）图标。
 *
 * 选择优先级：
 * 1. 主进程返回的自定义 `icon`（图片地址/data URI）——用户可在设置里配置；
 * 2. simple-icons 官方品牌矢量路径或精简品牌矢量标记（自动适配浅/深色主题）；
 * 3. 名称首字母的字母方块兜底（任何未知来源都不会没有视觉标识）。
 *
 * 纯展示组件；provider id 由设置快照 / 模型目录提供，不涉及 IPC 调用。
 */
import {
  siAlibabacloud,
  siAnthropic,
  siBaidu,
  siBytedance,
  siCloudflare,
  siDeepseek,
  siGithub,
  siGithubcopilot,
  siGooglegemini,
  siHuggingface,
  siLmstudio,
  siMeta,
  siMinimax,
  siMistralai,
  siNvidia,
  siOllama,
  siOpenrouter,
  siPerplexity,
  siQwen,
  siX,
} from 'simple-icons';

type OpticalOffset = {
  /** Optical correction as a percentage of the rendered SVG box. */
  x: number;
  y: number;
};

type CustomMark =
  | 'code'
  | 'openai'
  | 'zhipu'
  | 'moonshot'
  | 'siliconflow'
  | 'groq'
  | 'together'
  | 'fireworks'
  | 'hunyuan'
  | 'mimo'
  | 'gateway';

/** simple-icons 的图标对象字段很多，这里只取绘制需要的数据。 */
type IconSpec = { path: string; opticalOffset?: OpticalOffset } | { mark: CustomMark };

const providerIcons: Record<string, IconSpec> = {
  // 国际官方
  openai: { mark: 'openai' },
  anthropic: siAnthropic,
  'google-gemini': siGooglegemini,
  google: siGooglegemini,
  gemini: siGooglegemini,
  xai: siX,
  mistral: siMistralai,
  groq: { mark: 'groq' },
  perplexity: siPerplexity,
  together: { mark: 'together' },
  fireworks: { mark: 'fireworks' },
  nvidia: siNvidia,
  'github-copilot': siGithubcopilot,
  copilot: siGithubcopilot,
  github: siGithub,
  meta: siMeta,

  // 国内官方
  // Match the visible weight of the whale, whose tail makes its geometric
  // bounding-box center sit slightly left and above its visual center.
  deepseek: { path: siDeepseek.path, opticalOffset: { x: 3.18, y: 2.48 } },
  dashscope: siQwen,
  qwen: siQwen,
  alibaba: siAlibabacloud,
  aliyun: siAlibabacloud,
  volcengine: siBytedance,
  doubao: siBytedance,
  ark: siBytedance,
  zhipu: { mark: 'zhipu' },
  'zhipu-coding': { mark: 'zhipu' },
  zai: { mark: 'zhipu' },
  'zai-coding-cn': { mark: 'zhipu' },
  zhipuai: { mark: 'zhipu' },
  moonshot: { mark: 'moonshot' },
  kimi: { mark: 'moonshot' },
  minimax: siMinimax,
  'minimax-cn': siMinimax,
  siliconflow: { mark: 'siliconflow' },
  hunyuan: { mark: 'hunyuan' },
  tencent: { mark: 'hunyuan' },
  qianfan: siBaidu,
  baidu: siBaidu,
  mimo: { mark: 'mimo' },
  xiaomi: { mark: 'mimo' },

  // 聚合与本地
  openrouter: siOpenrouter,
  'new-api': { mark: 'gateway' },
  'one-api': { mark: 'gateway' },
  huggingface: siHuggingface,
  cloudflare: siCloudflare,
  ollama: siOllama,
  lmstudio: siLmstudio,
  vllm: { mark: 'code' },
  opencode: { mark: 'code' },
  'opencode-go': { mark: 'code' },
};

const tones: Record<string, string> = {
  openai: 'is-green',
  anthropic: 'is-clay',
  'google-gemini': 'is-sky',
  google: 'is-sky',
  gemini: 'is-sky',
  xai: 'is-neutral',
  mistral: 'is-warm',
  groq: 'is-warm',
  perplexity: 'is-sky',
  together: 'is-blue',
  fireworks: 'is-violet',
  nvidia: 'is-green',
  deepseek: 'is-blue',
  dashscope: 'is-violet',
  qwen: 'is-violet',
  volcengine: 'is-sky',
  doubao: 'is-sky',
  zhipu: 'is-blue',
  'zhipu-coding': 'is-violet',
  'zai-coding-cn': 'is-violet',
  moonshot: 'is-neutral',
  kimi: 'is-neutral',
  minimax: 'is-warm',
  'minimax-cn': 'is-warm',
  siliconflow: 'is-violet',
  hunyuan: 'is-blue',
  qianfan: 'is-blue',
  mimo: 'is-warm',
  openrouter: 'is-violet',
  'new-api': 'is-sky',
  huggingface: 'is-warm',
  cloudflare: 'is-warm',
  ollama: 'is-neutral',
  lmstudio: 'is-violet',
  vllm: 'is-green',
  opencode: 'is-green',
  'opencode-go': 'is-green',
};

const ICON_KEYS_BY_LENGTH = Object.keys(providerIcons).sort((a, b) => b.length - a.length);

function resolveIconKey(provider: string): string {
  const key = String(provider || '').trim().toLowerCase();
  if (!key) return '';
  if (providerIcons[key]) return key;
  for (const candidate of ICON_KEYS_BY_LENGTH) {
    if (key.startsWith(`${candidate}-`) || key.startsWith(`${candidate}_`)) return candidate;
  }
  return key;
}

function CustomBrandMark({ mark }: { mark: CustomMark }) {
  switch (mark) {
    case 'openai':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4.2a3.9 3.9 0 0 1 3.7 2.7 3.9 3.9 0 0 1 3.4 5.5 3.9 3.9 0 0 1-1.9 5.3 3.9 3.9 0 0 1-5.2 2.1 3.9 3.9 0 0 1-5.2-2.1 3.9 3.9 0 0 1-1.9-5.3 3.9 3.9 0 0 1 3.4-5.5A3.9 3.9 0 0 1 12 4.2Z" />
          <circle cx="12" cy="12" r="2.6" />
          <path d="M12 9.4V4.5M14.3 10.7l4.2-2.4M14.3 13.3l4.2 2.4M12 14.6v4.9M9.7 13.3l-4.2 2.4M9.7 10.7 5.5 8.3" />
        </svg>
      );
    case 'zhipu':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5.5 6.5h13l-13 11h13" />
          <path d="M15.5 6.5 18.5 9.5M5.5 14.5 8.5 17.5" />
        </svg>
      );
    case 'moonshot':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M19 14.5A7.5 7.5 0 1 1 9.5 5a6 6 0 0 0 9.5 9.5Z" />
          <path d="M16.5 5.5v3M15 7h3" />
        </svg>
      );
    case 'siliconflow':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m12 4 8 5-8 5-8-5 8-5Z" />
          <path d="m4 14.5 8 5 8-5" />
        </svg>
      );
    case 'groq':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M18 9.5A6.5 6.5 0 1 0 18.5 13h-6" />
          <path d="M15.5 13v5.5" />
        </svg>
      );
    case 'together':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="9.2" cy="12" r="4.8" />
          <circle cx="14.8" cy="12" r="4.8" />
        </svg>
      );
    case 'fireworks':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3.5v5.5M12 15v5.5M3.5 12H9M15 12h5.5M6 6l3.9 3.9M14.1 14.1 18 18M18 6l-3.9 3.9M9.9 14.1 6 18" />
        </svg>
      );
    case 'hunyuan':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6.5 15.5c-1.8-2.6-1-6.5 1.8-8.3 2.8-1.8 6.8-.9 8.7 1.8" />
          <path d="M17.5 8.5c1.8 2.6 1 6.5-1.8 8.3-2.8 1.8-6.8.9-8.7-1.8" />
          <circle cx="12" cy="12" r="2.2" />
        </svg>
      );
    case 'mimo':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="4.5" y="4.5" width="15" height="15" rx="3.5" />
          <path d="M8.5 15.5v-6a1.8 1.8 0 0 1 1.8-1.8h1.9a1.8 1.8 0 0 1 1.8 1.8v6M11.2 11.2v4.3M16 7.7v7.8" />
        </svg>
      );
    case 'gateway':
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="6" cy="12" r="2.2" />
          <circle cx="18" cy="7" r="2.2" />
          <circle cx="18" cy="17" r="2.2" />
          <path d="M8.1 11.1 15.9 7.9M8.1 12.9l7.8 3.2" />
        </svg>
      );
    case 'code':
    default:
      return (
        <svg className="provider-code-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m9 7-5 5 5 5" />
          <path d="m15 7 5 5-5 5" />
        </svg>
      );
  }
}

/**
 * 渲染来源图标。
 *
 * @param provider 来源 id（用于查图标与色调）
 * @param name 来源展示名；用于 title 和无图标时的首字母
 * @param icon 可选自定义图标地址（优先于内置品牌图标）
 * @param size 边长，可传 CSS 长度或像素数
 * @param className 额外 class，调用方用来控制布局（如卡片头像）
 */
export function ProviderIcon({ provider, name, icon, size = 'calc(var(--icon-lg) + 2px)', className = '' }: { provider: string; name?: string; icon?: string; size?: number | string; className?: string }) {
  const resolvedKey = resolveIconKey(provider);
  const spec = providerIcons[resolvedKey];
  const tone = tones[resolvedKey] ?? 'is-neutral';
  const opticalOffset = spec && 'path' in spec ? spec.opticalOffset : undefined;
  // --provider-icon-size 让 CSS 里的内边距/圆角随尺寸缩放。
  const style = {
    '--provider-icon-size': typeof size === 'number' ? `${size}px` : size,
    '--provider-icon-optical-x': `${opticalOffset?.x ?? 0}%`,
    '--provider-icon-optical-y': `${opticalOffset?.y ?? 0}%`,
  } as React.CSSProperties;

  return <span className={`provider-icon ${tone} ${className}`} style={style} title={name || provider}>
    {icon
      ? <img src={icon} alt="" draggable={false} />
      : spec
        ? 'mark' in spec
          ? <CustomBrandMark mark={spec.mark} />
          : <svg viewBox="0 0 24 24" aria-hidden="true"><path d={spec.path} /></svg>
        : <span className="provider-icon-letter">{(name || provider).slice(0, 1).toUpperCase()}</span>}
  </span>;
}
