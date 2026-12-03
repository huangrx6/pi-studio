import type { ReactNode, Ref } from 'react';
import { InfoHint } from '../../shared/ui/InfoHint';
import { useVisualStyle } from '../../shared/lib/visual-style';
import type { PluginWorkspaceSection } from '../../shell/layout/app-shell-config';
import catalogDarkUrl from './assets/catalog-hero-dark.webp';
import catalogLightUrl from './assets/catalog-hero-light.webp';
import mcpDarkUrl from './assets/mcp-hero-dark.webp';
import mcpLightUrl from './assets/mcp-hero-light.webp';
import skillsDarkUrl from './assets/skills-hero-dark.webp';
import skillsLightUrl from './assets/skills-hero-light.webp';
import extensionsDarkUrl from './assets/extensions-hero-dark.webp';
import extensionsLightUrl from './assets/extensions-hero-light.webp';
import popCatalogDarkUrl from './assets/pop-catalog-hero-dark.webp';
import popCatalogLightUrl from './assets/pop-catalog-hero-light.webp';
import popMcpDarkUrl from './assets/pop-mcp-hero-dark.webp';
import popMcpLightUrl from './assets/pop-mcp-hero-light.webp';
import popSkillsDarkUrl from './assets/pop-skills-hero-dark.webp';
import popSkillsLightUrl from './assets/pop-skills-hero-light.webp';
import popExtensionsDarkUrl from './assets/pop-extensions-hero-dark.webp';
import popExtensionsLightUrl from './assets/pop-extensions-hero-light.webp';
import './styles/plugin-stage.css';

export const PLUGIN_HERO_ARTS: Record<PluginWorkspaceSection, { dark: string; light: string }> = {
  plugins: { dark: catalogDarkUrl, light: catalogLightUrl },
  mcp: { dark: mcpDarkUrl, light: mcpLightUrl },
  skills: { dark: skillsDarkUrl, light: skillsLightUrl },
  extensions: { dark: extensionsDarkUrl, light: extensionsLightUrl },
};

export const PLUGIN_POP_HERO_ARTS: Record<PluginWorkspaceSection, { dark: string; light: string }> = {
  plugins: { dark: popCatalogDarkUrl, light: popCatalogLightUrl },
  mcp: { dark: popMcpDarkUrl, light: popMcpLightUrl },
  skills: { dark: popSkillsDarkUrl, light: popSkillsLightUrl },
  extensions: { dark: popExtensionsDarkUrl, light: popExtensionsLightUrl },
};

export const PLUGIN_SECTION_META: Record<
  PluginWorkspaceSection,
  { title: string; description: string; hint?: string; footHint: string }
> = {
  plugins: {
    title: '插件目录',
    description: '一站式发现、安装与管理集成应用、MCP、技能与扩展包',
    footHint: '点击任意插件卡片查看完整能力清单、权限边界与版本状态',
  },
  mcp: {
    title: '外部工具 (MCP)',
    description: '桥接本机 STDIO 进程与远程 HTTP 工具服务，扩展智能体工具集',
    hint: '打开服务器详情可启停单个方法，默认按需发现以控制上下文开销。',
    footHint: '点击任意节点卡片管理单个工具启停、OAuth 授权与连接诊断',
  },
  skills: {
    title: '技能',
    description: '管理全局、项目与插件附带的指令模板（SKILL.md）及远程技能源',
    hint: '项目技能需手动信任后生效，文件内容变更后需重新核对信任。',
    footHint: '支持自动发现与斜杠指令调用，来源仓库可按需浏览并一键安装',
  },
  extensions: {
    title: '扩展',
    description: '管理已安装与 Pi Studio 内置能力模块，配置界面挂件与信任策略',
    hint: '全局扩展默认信任，项目扩展需手动信任后加载。',
    footHint: '点击任意扩展卡片配置工具权限、面板位置与独立扩展设置',
  },
};

export function PluginHeroSculpture({
  section,
  className = '',
}: {
  section: PluginWorkspaceSection;
  className?: string;
}) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? PLUGIN_POP_HERO_ARTS[section] : PLUGIN_HERO_ARTS[section];
  return (
    <div className={`plg-sculpture-wrap ${className}`.trim()} aria-hidden="true">
      <img src={pair.dark} alt="" className="plg-hero-art is-dark-art" decoding="async" />
      <img src={pair.light} alt="" className="plg-hero-art is-light-art" decoding="async" />
    </div>
  );
}

export type PluginOpsMetric = {
  key: string;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  badge?: ReactNode;
  badgeTone?: 'neutral' | 'success' | 'accent' | 'warning' | 'error';
  progress?: number;
  wash?: 'none' | 'accent' | 'success' | 'warning';
};

export function PluginOpsStrip({
  metrics,
  ariaLabel,
}: {
  metrics: readonly PluginOpsMetric[];
  ariaLabel: string;
}) {
  if (!metrics.length) return null;
  return (
    <section className="plg-ops-strip" aria-label={ariaLabel}>
      {metrics.map((metric) => (
        <article
          key={metric.key}
          className="plg-ops-card"
          data-wash={metric.wash && metric.wash !== 'none' ? metric.wash : undefined}
        >
          <div className="plg-ops-top">
            <span className="plg-ops-label">{metric.label}</span>
            {metric.badge && (
              <span className="plg-ops-badge" data-tone={metric.badgeTone ?? 'neutral'}>
                {metric.badge}
              </span>
            )}
          </div>
          <div className="plg-ops-value">{metric.value}</div>
          {typeof metric.progress === 'number' && (
            <div className="plg-ops-meter" aria-hidden="true">
              <div
                className="plg-ops-meter-fill"
                style={{ width: `${Math.max(0, Math.min(100, metric.progress))}%` }}
              />
            </div>
          )}
          {metric.sub && <div className="plg-ops-sub">{metric.sub}</div>}
        </article>
      ))}
    </section>
  );
}

export function PluginWorkspaceShell({
  section,
  count,
  statusPill,
  actions,
  actionsRef,
  opsMetrics,
  opsAriaLabel,
  footerLeft,
  children,
}: {
  section: PluginWorkspaceSection;
  count?: number;
  statusPill?: ReactNode;
  actions?: ReactNode;
  actionsRef?: Ref<HTMLDivElement>;
  opsMetrics?: readonly PluginOpsMetric[];
  opsAriaLabel?: string;
  footerLeft?: ReactNode;
  children: ReactNode;
}) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? PLUGIN_POP_HERO_ARTS[section] : PLUGIN_HERO_ARTS[section];
  const meta = PLUGIN_SECTION_META[section];
  return (
    <div className="plg-workspace plugin-workspace" data-section={section}>
      <div className="plg-workspace-ambient" aria-hidden="true">
        <img src={pair.dark} alt="" className="plg-ambient-art is-dark-art" decoding="async" />
        <img src={pair.light} alt="" className="plg-ambient-art is-light-art" decoding="async" />
      </div>

      <div className="plg-workspace-shell">
        <header className="plg-workspace-hero">
          <div className="plg-workspace-hero-left">
            <div className="plg-workspace-title-row">
              <h1>{meta.title}</h1>
              {typeof count === 'number' && <span className="plg-count-pill">{count}</span>}
              {statusPill}
            </div>
            <div className="plg-workspace-sub">
              <span>{meta.description}</span>
              {meta.hint && <InfoHint label={meta.hint} />}
            </div>
          </div>
          {(actions || actionsRef) && (
            <div
              ref={actionsRef}
              className="plg-workspace-actions plugin-workspace-actions"
              role="group"
              aria-label={`${meta.title}操作`}
            >
              {actions}
            </div>
          )}
        </header>

        {opsMetrics && opsMetrics.length > 0 && (
          <PluginOpsStrip metrics={opsMetrics} ariaLabel={opsAriaLabel ?? `${meta.title}概览`} />
        )}

        <div className="plg-workspace-body">{children}</div>

        <footer className="plg-workspace-footer">
          <span className="plg-footer-left">{footerLeft}</span>
          <span className="plg-footer-right">{meta.footHint}</span>
        </footer>
      </div>
    </div>
  );
}
