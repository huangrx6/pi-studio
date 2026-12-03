import { useEffect, useRef } from 'react';
import { BookOpen, Code2, ExternalLink, MessageSquare, RotateCw } from 'lucide-react';
import appIcon from '../../../../assets/icon.png';
import appIconPop3d from '../../../../assets/icon-pop3d.png';
import type { UpdateSnapshot } from '../../types/update-types';
import type { StudioRuntimeVersions } from '../../types/runtime-types';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { useVisualStyle } from '../../shared/lib/visual-style';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import './styles/about-settings.css';

export function AboutSettings({
  snapshot,
  runtime,
  onOpenUpdates,
  onOpenStorage,
}: {
  snapshot: UpdateSnapshot;
  runtime?: StudioRuntimeVersions;
  onOpenUpdates: () => void;
  onOpenStorage?: () => void;
}) {
  const showToast = useSettingsToast();
  const visualStyle = useVisualStyle();
  const activeIcon = visualStyle === 'pop3d' ? appIconPop3d : appIcon;
  const active = useRef(false);
  const request = useRef(0);
  useEffect(() => { active.current = true; return () => { active.current = false; request.current++; }; }, []);

  async function openLink(url: string) {
    const id = ++request.current;
    try { await window.piApi.openExternal(url); }
    catch (cause) { if (active.current && id === request.current) showToast(errorText(cause), 'error'); }
  }

  const updateLabel = snapshot.state === 'downloaded' ? '重启与更新'
    : snapshot.state === 'downloading' ? '查看下载进度'
      : snapshot.state === 'available' ? snapshot.updateKind === 'same-version' ? '查看新构建' : '查看更新'
        : snapshot.state === 'checking' ? '正在检查更新' : '检查更新';
  const platformNames: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
  const versions = runtime ? [
    ['Pi Durable', runtime.durable], ['Electron', runtime.electron], ['Chromium', runtime.chromium],
    ['Node.js', runtime.node], ['SQLite', runtime.sqlite], ['运行平台', `${platformNames[runtime.platform] || runtime.platform} · ${runtime.arch}`],
  ] : [];
  const quickLinks = [
    { label: '使用文档', url: 'https://huangrx6.github.io/pi-studio/', Icon: BookOpen },
    { label: '源代码', url: 'https://github.com/huangrx6/pi-studio', Icon: Code2 },
    { label: '问题反馈', url: 'https://github.com/huangrx6/pi-studio/issues', Icon: MessageSquare },
  ] as const;

  return <div className="settings-preference-page about-page">
    <SettingsPageHeader icon={<img src={activeIcon} alt="" />} iconPosition="end"
      title="Pi Studio" meta="基于 Pi Durable 的桌面智能体工作台。" />
    <div className="settings-preference-groups">
      <PreferenceGroup title="版本与支持" description={snapshot.currentVersion ? `当前版本 v${snapshot.currentVersion}` : '版本信息尚未加载'}
        actions={<button type="button" className="settings-outline" onClick={onOpenUpdates}><RotateCw aria-hidden="true" />{updateLabel}</button>}>
        <nav className="about-links" aria-label="资源与支持">
          {quickLinks.map(({ label, url, Icon }) => <button type="button" key={url} onClick={() => void openLink(url)}>
            <Icon className="about-link-icon" aria-hidden="true" />{label}<ExternalLink className="about-link-external" aria-hidden="true" />
          </button>)}
        </nav>
        <dl className="about-credits">
          <div><dt>作者</dt><dd><button type="button" onClick={() => void openLink('https://github.com/huangrx6')}>huangrx6<ExternalLink aria-hidden="true" /></button></dd></div>
          <div><dt>许可</dt><dd><button type="button" onClick={() => void openLink('https://github.com/huangrx6/pi-studio/blob/main/LICENSE')}>MIT License<ExternalLink aria-hidden="true" /></button></dd></div>
        </dl>
      </PreferenceGroup>
      <PreferenceGroup title="运行环境">
        {runtime ? <dl className="about-versions">{versions.map(([label, value]) => <div key={label}>
          <dt>{label}</dt><dd>{value || '未提供'}</dd>
        </div>)}</dl> : <p className="about-unavailable">运行环境信息尚未加载</p>}
        {snapshot.currentBuildId && (
          <dl className="about-facts">
            <div><dt>构建标识</dt><dd><code className="about-path-code">{snapshot.currentBuildId}</code></dd></div>
          </dl>
        )}
        {onOpenStorage && (
          <PreferenceRow
            title="本地存储与诊断日志"
            description="在「存储与日志」中查看数据目录、清理缓存与导出脱敏诊断包。"
            control={<button type="button" className="settings-outline" onClick={onOpenStorage}>存储与日志</button>}
          />
        )}
      </PreferenceGroup>
    </div>
  </div>;
}
