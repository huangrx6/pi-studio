import { Check, ImagePlus, RotateCcw, Search, Sparkles, Upload, X } from 'lucide-react';
import { icons } from 'lucide-react';
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  customIconBadgeSrc,
  ICON_BADGE_COLORS,
  IconBadge,
  resolveLucideIcon,
  type IconBadgeColor,
  type IconBadgePreset,
  type IconBadgeValue,
} from './IconBadge';
import { MediaUploadHint } from './MediaUploadHint';
import '../styles/icon-badge-picker.css';

export type CuratedLucideItem = {
  name: string;
  label: string;
  keywords: string;
};

type IconCategoryId =
  | 'featured'
  | 'dev'
  | 'schedule'
  | 'comm'
  | 'data'
  | 'docs'
  | 'creative'
  | 'all';

const ICON_REGISTRY = icons as Record<string, unknown>;
const ALL_LUCIDE_NAMES: readonly string[] = Object.keys(icons).sort();

/** Curated scheduled-task & automation icons (verified against installed lucide-react). */
export const CURATED_TASK_ICONS: readonly CuratedLucideItem[] = (
  [
    { name: 'Newspaper', label: '资讯简报', keywords: '新闻 简报 早报 资讯 热搜 news briefing' },
    { name: 'Sparkles', label: 'AI 智能', keywords: 'ai 智能 摘要 总结 自动 sparkles' },
    { name: 'Sun', label: '每日早报', keywords: '每天 早报 晨报 日报 sun daily' },
    { name: 'Code', label: '代码巡检', keywords: '代码 审查 巡检 仓库 code review' },
    { name: 'GitBranch', label: '仓库同步', keywords: 'git 分支 提交 合并 仓库 repo' },
    { name: 'Terminal', label: '脚本命令', keywords: '终端 脚本 命令 shell cli terminal' },
    { name: 'DatabaseBackup', label: '数据备份', keywords: '数据库 备份 归档 快照 backup db' },
    { name: 'RefreshCw', label: '定时同步', keywords: '同步 刷新 周期 轮询 sync refresh' },
    { name: 'Activity', label: '健康监控', keywords: '监控 心跳 巡检 性能 健康 monitor health' },
    { name: 'BellRing', label: '提醒告警', keywords: '通知 提醒 告警 推送 bell alert notify' },
    { name: 'Mail', label: '邮件汇总', keywords: '邮件 邮箱 发信 汇总 mail email' },
    { name: 'MessageSquare', label: '消息推送', keywords: '消息 群聊 机器人 推送 chat message' },
    { name: 'ChartBarIncreasing', label: '数据研报', keywords: '报表 统计 分析 图表 研报 chart report' },
    { name: 'TrendingUp', label: '趋势追踪', keywords: '行情 股票 趋势 增长 监控 trend finance' },
    { name: 'FileText', label: '文档报告', keywords: '文档 报告 markdown 总结 doc report' },
    { name: 'NotebookPen', label: '每日复盘', keywords: '笔记 日记 复盘 记录 note journal' },
    { name: 'ShieldCheck', label: '安全审计', keywords: '安全 审计 权限 检查 防护 security audit' },
    { name: 'Bug', label: '异常排查', keywords: 'bug 错误 故障 排查 测试 debug' },
    { name: 'Globe', label: '网页抓取', keywords: '网页 爬虫 抓取 站点 监控 web crawl' },
    { name: 'Search', label: '信息检索', keywords: '搜索 检索 调研 情报 search research' },
    { name: 'Cloud', label: '云端任务', keywords: '云 服务器 部署 同步 cloud deploy' },
    { name: 'Server', label: '主机运维', keywords: '服务器 主机 运维 集群 server ops' },
    { name: 'Clock', label: '定时触发', keywords: '定时 时间 倒计时 闹钟 clock schedule' },
    { name: 'CalendarClock', label: '周期排程', keywords: '日历 排期 周报 月报 calendar schedule' },
    { name: 'Bot', label: '智能助手', keywords: '机器人 agent 智能体 自动 bot' },
    { name: 'Zap', label: '快速执行', keywords: '闪电 触发 自动化 工作流 zap workflow' },
    { name: 'Rocket', label: '发布部署', keywords: '发布 部署 构建 上线 rocket release' },
    { name: 'Package', label: '构建打包', keywords: '打包 依赖 版本 发布 package build' },
    { name: 'Receipt', label: '账单财务', keywords: '账单 费用 账目 财务 发票 receipt bill' },
    { name: 'FolderSync', label: '文件整理', keywords: '文件 目录 整理 同步 清理 folder' },
    { name: 'Gauge', label: '性能压测', keywords: '性能 指标 延迟 测速 gauge perf' },
    { name: 'Trash2', label: '定时清理', keywords: '清理 缓存 垃圾 过期 回收 clean gc' },
  ] satisfies CuratedLucideItem[]
).filter((item) => Boolean(ICON_REGISTRY[item.name]));

const CURATED_BY_NAME = new Map(CURATED_TASK_ICONS.map((item) => [item.name, item]));

const CATEGORY_MATCHERS: ReadonlyArray<{ id: Exclude<IconCategoryId, 'featured' | 'all'>; label: string; re: RegExp }> = [
  {
    id: 'dev',
    label: '开发运维',
    re: /code|terminal|git|server|database|cpu|bug|shield|lock|key|wrench|cog|setting|cloud|network|wifi|plug|harddrive|container|box|brace|bracket|command|webhook|binary|layer|workflow|bot|circuit|chip|radar|scan/i,
  },
  {
    id: 'schedule',
    label: '时间日程',
    re: /clock|calendar|timer|alarm|hourglass|watch|history|repeat|refresh|sunrise|sunset|sun|moon|cron/i,
  },
  {
    id: 'comm',
    label: '消息通知',
    re: /mail|bell|message|send|inbox|phone|radio|rss|megaphone|share|speech|podcast|newspaper|globe|contact|user|group|at-sign|atsign/i,
  },
  {
    id: 'data',
    label: '数据图表',
    re: /chart|trend|activity|gauge|table|sheet|pie|sigma|percent|coin|wallet|receipt|dollar|banknote|credit|calc|scale|target|bar|graph|metric/i,
  },
  {
    id: 'docs',
    label: '文档文件',
    re: /file|folder|book|notebook|clipboard|pen|edit|archive|bookmark|tag|paperclip|scroll|sticky|list|check|copy|save|download|upload|printer|text|doc/i,
  },
  {
    id: 'creative',
    label: '生活创意',
    re: /image|camera|video|film|music|mic|headphone|palette|brush|sparkle|wand|star|heart|flame|zap|rocket|compass|map|trophy|award|crown|gem|gift|coffee|leaf|flower|plane|home|lamp|lightbulb/i,
  },
];

const CATEGORY_BUCKETS: Record<IconCategoryId, readonly string[]> = (() => {
  const buckets: Record<IconCategoryId, string[]> = {
    featured: CURATED_TASK_ICONS.map((item) => item.name),
    dev: [],
    schedule: [],
    comm: [],
    data: [],
    docs: [],
    creative: [],
    all: [...ALL_LUCIDE_NAMES],
  };
  for (const name of ALL_LUCIDE_NAMES) {
    for (const matcher of CATEGORY_MATCHERS) {
      if (matcher.re.test(name)) {
        buckets[matcher.id].push(name);
      }
    }
  }
  return buckets;
})();

const CATEGORY_TABS: ReadonlyArray<{ id: IconCategoryId; label: string }> = [
  { id: 'featured', label: '常用推荐' },
  ...CATEGORY_MATCHERS.map((m) => ({ id: m.id, label: m.label })),
  { id: 'all', label: `全部 ${ALL_LUCIDE_NAMES.length}` },
];

const PAGE_CHUNK = 72;

type PickerTab = 'lucide' | 'preset' | 'custom';

/** Browser-only fallback compressing uploaded square icon to crisp PNG (preserving transparency!). */
async function readFallbackIconFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择图片文件（推荐透明 PNG / WebP）');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('图标图片不能超过 5 MB');
  }
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
  return await new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const maxEdge = 256;
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(rawUrl);
        return;
      }
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('无法解析所选图片'));
    img.src = rawUrl;
  });
}

export const IconBadgePicker = memo(function IconBadgePicker({
  value,
  onChange,
  presets = [],
  presetsLabel = '内置主题',
  allowUpload = true,
  defaultIcon = 'Sparkles',
  defaultColor = 'accent',
  onPickCustomImage,
  onError,
  label = '图标与配色',
}: {
  value: IconBadgeValue | null;
  onChange: (next: IconBadgeValue | null) => void;
  presets?: readonly IconBadgePreset[];
  presetsLabel?: string;
  allowUpload?: boolean;
  defaultIcon?: string;
  defaultColor?: IconBadgeColor;
  /** Optional native Electron picker returning a managed `pi-media://` URL. */
  onPickCustomImage?: () => Promise<{ url: string; name?: string } | null>;
  onError?: (message: string) => void;
  label?: string;
}) {
  const [tab, setTab] = useState<PickerTab>(() => (
    value?.kind === 'preset' && presets.length > 0
      ? 'preset'
      : value?.kind === 'custom' && allowUpload
        ? 'custom'
        : 'lucide'
  ));
  const [category, setCategory] = useState<IconCategoryId>('featured');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_CHUNK);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setVisibleLimit(PAGE_CHUNK);
    if (gridRef.current) gridRef.current.scrollTop = 0;
  }, [category, deferredQuery]);

  const activeColor: IconBadgeColor = value?.kind === 'lucide' ? value.color : defaultColor;
  const activeLucideName = value?.kind === 'lucide' ? value.name : defaultIcon;

  const { fullList, isSearching } = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    if (!q) {
      return {
        fullList: CATEGORY_BUCKETS[category],
        isSearching: false,
      };
    }
    const matchedCurated: string[] = [];
    const matchedSet = new Set<string>();
    for (const item of CURATED_TASK_ICONS) {
      if (
        item.name.toLowerCase().includes(q)
        || item.label.toLowerCase().includes(q)
        || item.keywords.toLowerCase().includes(q)
      ) {
        matchedCurated.push(item.name);
        matchedSet.add(item.name);
      }
    }
    const matchedAll: string[] = [...matchedCurated];
    for (const name of ALL_LUCIDE_NAMES) {
      if (matchedSet.has(name)) continue;
      if (name.toLowerCase().includes(q)) {
        matchedAll.push(name);
      }
    }
    return {
      fullList: matchedAll,
      isSearching: true,
    };
  }, [category, deferredQuery]);

  const visibleIcons = useMemo(
    () => fullList.slice(0, visibleLimit),
    [fullList, visibleLimit],
  );
  const hasMore = visibleIcons.length < fullList.length;

  function selectLucide(name: string) {
    onChange({ kind: 'lucide', name, color: activeColor });
  }

  function selectColor(color: IconBadgeColor) {
    onChange({ kind: 'lucide', name: activeLucideName, color });
  }

  function handleGridScroll(event: React.UIEvent<HTMLDivElement>) {
    if (!hasMore) return;
    const el = event.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 48) {
      setVisibleLimit((prev) => Math.min(fullList.length, prev + PAGE_CHUNK));
    }
  }

  async function handleCustomClick() {
    if (onPickCustomImage) {
      setUploading(true);
      try {
        const res = await onPickCustomImage();
        if (res?.url) {
          onChange({ kind: 'custom', url: res.url });
        }
      } catch (cause) {
        onError?.(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setUploading(false);
      }
      return;
    }
    fileInputRef.current?.click();
  }

  async function handleFallbackFile(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      const dataUrl = await readFallbackIconFile(file);
      onChange({ kind: 'custom', url: dataUrl });
    } catch (cause) {
      onError?.(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUploading(false);
    }
  }

  const currentSummary = value?.kind === 'custom'
    ? '自定义上传图标'
    : value?.kind === 'preset'
      ? (presets.find((p) => p.id === value.id)?.label || '内置主题插画')
      : (() => {
          const curated = CURATED_BY_NAME.get(activeLucideName);
          const colorLabel = ICON_BADGE_COLORS.find((c) => c.id === activeColor)?.label || '跟随主题';
          return `${curated ? curated.label : activeLucideName} · ${colorLabel}`;
        })();

  return (
    <div className="ibp-root" aria-label={label}>
      {/* Live Preview Header */}
      <div className="ibp-preview-bar">
        <div className="ibp-preview-left">
          <IconBadge
            value={value}
            presets={presets}
            size="lg"
            fallbackIcon={defaultIcon}
            fallbackColor={defaultColor}
          />
          <div className="ibp-preview-copy">
            <strong>{label}</strong>
            <span>{currentSummary}</span>
          </div>
        </div>

        <div className="ibp-preview-right">
          {(presets.length > 0 || allowUpload) && (
            <div className="ibp-tabs" role="tablist" aria-label="图标来源切换">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'lucide'}
                onClick={() => setTab('lucide')}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span>矢量图标</span>
              </button>
              {presets.length > 0 && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'preset'}
                  onClick={() => setTab('preset')}
                >
                  <span>{presetsLabel}</span>
                </button>
              )}
              {allowUpload && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'custom'}
                  onClick={() => setTab('custom')}
                >
                  <Upload size={12} aria-hidden="true" />
                  <span>自定义上传</span>
                </button>
              )}
            </div>
          )}
          {value && (
            <button
              type="button"
              className="ibp-reset-btn"
              title="恢复自动默认图标"
              aria-label="恢复自动默认图标"
              onClick={() => onChange(null)}
            >
              <RotateCcw size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Categorized + Full Browsable Lucide Icon Library + Color Swatches */}
      {tab === 'lucide' && (
        <div className="ibp-panel" role="tabpanel">
          <div className="ibp-color-row" role="radiogroup" aria-label="选择图标配色">
            <span className="ibp-row-label">配色</span>
            <div className="ibp-swatches">
              {ICON_BADGE_COLORS.map((swatch) => {
                const selected = value?.kind === 'lucide'
                  ? value.color === swatch.id
                  : defaultColor === swatch.id;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={swatch.label}
                    aria-label={swatch.label}
                    className={`ibp-swatch is-color-${swatch.id}${selected ? ' is-selected' : ''}`}
                    onClick={() => selectColor(swatch.id)}
                  >
                    {selected && <Check size={11} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="ibp-search-bar">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`按名称搜索，或直接点下方分类浏览全部 ${ALL_LUCIDE_NAMES.length} 个图标…`}
              aria-label="搜索全部图标"
            />
            {query && (
              <button
                type="button"
                className="ibp-search-clear"
                aria-label="清空图标搜索"
                onClick={() => setQuery('')}
              >
                <X size={12} />
              </button>
            )}
          </div>

          {!isSearching && (
            <div className="ibp-category-bar" role="tablist" aria-label="按场景分类浏览图标">
              {CATEGORY_TABS.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={category === cat.id}
                  className={`ibp-cat-pill${category === cat.id ? ' is-active' : ''}`}
                  onClick={() => setCategory(cat.id)}
                >
                  <span>{cat.label}</span>
                  {cat.id !== 'all' && cat.id !== 'featured' && (
                    <span className="ibp-cat-count">{CATEGORY_BUCKETS[cat.id].length}</span>
                  )}
                </button>
              ))}
            </div>
          )}

          {visibleIcons.length > 0 ? (
            <div
              ref={gridRef}
              className="ibp-lucide-grid"
              role="listbox"
              aria-label="可选图标列表"
              onScroll={handleGridScroll}
            >
              {visibleIcons.map((name) => {
                const Glyph = resolveLucideIcon(name);
                const curated = CURATED_BY_NAME.get(name);
                const selected = value?.kind === 'lucide' && value.name === name;
                return (
                  <button
                    key={name}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    title={curated ? `${curated.label} (${name})` : name}
                    className={`ibp-lucide-cell is-color-${activeColor}${selected ? ' is-selected' : ''}`}
                    onClick={() => selectLucide(name)}
                  >
                    <Glyph size={16} aria-hidden="true" />
                  </button>
                );
              })}

              {hasMore && (
                <button
                  type="button"
                  className="ibp-load-more"
                  onClick={() => setVisibleLimit((prev) => Math.min(fullList.length, prev + PAGE_CHUNK))}
                >
                  加载更多（已显示 {visibleIcons.length} / {fullList.length}）
                </button>
              )}
            </div>
          ) : (
            <p className="ibp-empty-search">没有找到匹配「{query}」的图标，可清空搜索后直接按分类浏览。</p>
          )}
        </div>
      )}

      {/* Tab 2: Built-in Generated 3D Theme Icons or Single Package Default */}
      {tab === 'preset' && presets.length > 0 && (
        <div className="ibp-panel" role="tabpanel">
          <div
            className={`ibp-preset-grid${presets.length === 1 ? ' is-single' : ''}`}
            role="radiogroup"
            aria-label="选择内置主题图标"
          >
            {presets.map((preset) => {
              const selected = value?.kind === 'preset' && value.id === preset.id;
              if (presets.length === 1) {
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`ibp-preset-tile is-single${selected ? ' is-selected' : ''}`}
                    onClick={() => onChange({ kind: 'preset', id: preset.id })}
                  >
                    <span className="ibp-preset-thumb">
                      <img src={preset.src} alt="" draggable={false} decoding="async" />
                    </span>
                    <span className="ibp-preset-copy">
                      <strong className="ibp-preset-label">{preset.label}</strong>
                      <small>使用插件自带的原始图标与配色</small>
                    </span>
                    {selected && (
                      <span className="ibp-preset-selected-pill" aria-hidden="true">
                        <Check size={12} />
                        <span>已使用</span>
                      </span>
                    )}
                  </button>
                );
              }
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`ibp-preset-tile${selected ? ' is-selected' : ''}`}
                  onClick={() => onChange({ kind: 'preset', id: preset.id })}
                >
                  <span className="ibp-preset-thumb">
                    <img src={preset.src} alt="" draggable={false} decoding="async" />
                    {selected && (
                      <span className="ibp-preset-check" aria-hidden="true">
                        <Check size={11} />
                      </span>
                    )}
                  </span>
                  <span className="ibp-preset-label">{preset.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Tab 3: Custom Upload + Explicit Spec Guidelines */}
      {tab === 'custom' && (
        <div className="ibp-panel" role="tabpanel">
          <MediaUploadHint variant="icon" />

          <div className="ibp-upload-area">
            <button
              type="button"
              className="ibp-upload-btn"
              disabled={uploading}
              onClick={() => { void handleCustomClick(); }}
            >
              {value?.kind === 'custom' && customIconBadgeSrc(value) ? (
                <img src={customIconBadgeSrc(value)} alt="" className="ibp-upload-preview" />
              ) : (
                <span className="ibp-upload-placeholder" aria-hidden="true">
                  <ImagePlus size={20} />
                </span>
              )}
              <span className="ibp-upload-copy">
                <strong>{uploading ? '正在保存图标…' : value?.kind === 'custom' ? '更换自定义图标' : '选择本地图片上传'}</strong>
                <small>自动托管到应用数据目录的 data/plan-icons/，更换或删除时自动清理旧文件</small>
              </span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/webp,image/jpeg,image/gif,image/avif"
              className="ibp-visually-hidden"
              onChange={(event) => {
                const picked = event.target.files?.[0];
                event.target.value = '';
                void handleFallbackFile(picked);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
});
