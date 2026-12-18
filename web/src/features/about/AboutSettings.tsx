import { useEffect, useRef } from 'react';
import { ArrowUpCircle, BookOpen, Code2, Copy, ExternalLink, MessageSquare, RotateCw } from 'lucide-react';
import type { UpdateSnapshot } from '../../types/update-types';
import type { StudioRuntimeVersions } from '../../types/runtime-types';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import './styles/about-settings.css';

// Open curves stay sharp at any zoom and inherit the current accent.
function WeaveThreads() {
  return <svg className="about-threads" aria-hidden="true" viewBox="0 0 460 160" fill="none" stroke="currentColor">
    {Array.from({ length: 20 }, (_, i) => (
      <path key={i} opacity={0.24 + i / 30}
        d={`M -8 ${80 + i * 3} C 98 ${-64 + i * 6}, 121 ${220 - i * 2}, 224 ${100 - i * 2.5}
          S 366 ${32 + i * 10}, 475 ${60 + i * 3}`} />
    ))}
  </svg>;
}

export function AboutSettings({
  snapshot,
  runtime,
  updatesOpen,
  onOpenUpdates,
  onOpenStorage,
}: {
  snapshot: UpdateSnapshot;
  runtime?: StudioRuntimeVersions;
  updatesOpen?: boolean;
  onOpenUpdates: () => void;
  onOpenStorage?: () => void;
}) {
  const showToast = useSettingsToast();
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
  const hasUpdate = ['available', 'downloading', 'downloaded'].includes(snapshot.state);
  const versions = runtime ? [
    ['Pi Durable', runtime.durable], ['Electron', runtime.electron], ['Chromium', runtime.chromium],
    ['Node.js', runtime.node], ['SQLite', runtime.sqlite], ['运行平台', `${platformNames[runtime.platform] || runtime.platform} · ${runtime.arch}`],
  ] : [];
  async function copyVersions() {
    const id = ++request.current;
    const info = [
      snapshot.currentVersion && `Weave v${snapshot.currentVersion}`,
      snapshot.currentBuildId && `构建标识 ${snapshot.currentBuildId}`,
      ...versions.map(([name, value]) => value && `${name} ${value}`),
    ].filter(Boolean);
    try {
      await navigator.clipboard.writeText(info.join('\n'));
      if (active.current && id === request.current) showToast('已复制版本信息');
    } catch {
      if (active.current && id === request.current) showToast('无法复制版本信息', 'error');
    }
  }

  const quickLinks = [
    { label: '使用文档', url: 'https://huangrx6.github.io/weave/', Icon: BookOpen },
    { label: '源代码', url: 'https://github.com/huangrx6/weave', Icon: Code2 },
    { label: '问题反馈', url: 'https://github.com/huangrx6/weave/issues', Icon: MessageSquare },
  ] as const;

  return <div className="settings-preference-page about-page">
    <SettingsPageHeader title="关于" />
    <div className="settings-preference-groups">
      <section className="settings-preference-card about-intro">
        <div className="about-brand">
          <WeaveThreads />
          <div className="about-wordmark" aria-label="Weave">
            <span className="studio-weave" aria-hidden="true" /><span aria-hidden="true">eave</span>
          </div>
          <div className="about-version">
            <span>{snapshot.currentVersion ? `v${snapshot.currentVersion}` : '版本信息尚未加载'}</span>
            {snapshot.state === 'up-to-date' && <span>已是最新版本</span>}
            {hasUpdate && snapshot.latestVersion && snapshot.updateKind !== 'same-version' &&
              <span>新版本 v{snapshot.latestVersion}</span>}
          </div>
          {updatesOpen ? <button type="button" className="settings-outline" onClick={() => void copyVersions()} disabled={!snapshot.currentVersion && !runtime}>
            <Copy aria-hidden="true" />复制版本信息
          </button> : <button type="button" className={hasUpdate ? 'settings-save' : 'settings-outline'} onClick={onOpenUpdates}>
            {hasUpdate ? <ArrowUpCircle aria-hidden="true" /> : <RotateCw aria-hidden="true" />}{updateLabel}
          </button>}
        </div>
        <nav className="about-links" aria-label="资源与支持">
          {quickLinks.map(({ label, url, Icon }) => <button type="button" key={url} onClick={() => void openLink(url)}>
            <Icon className="about-link-icon" aria-hidden="true" />{label}<ExternalLink className="about-link-external" aria-hidden="true" />
          </button>)}
        </nav>
      </section>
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
            control={<button type="button" className="settings-outline" onClick={onOpenStorage}>存储与日志</button>}
          />
        )}
      </PreferenceGroup>
      <dl className="about-credits">
        <div><dt>作者</dt><dd><button type="button" onClick={() => void openLink('https://github.com/huangrx6')}>huangrx6<ExternalLink aria-hidden="true" /></button></dd></div>
        <div><dt>许可</dt><dd><button type="button" onClick={() => void openLink('https://github.com/huangrx6/weave/blob/main/LICENSE')}>MIT License<ExternalLink aria-hidden="true" /></button></dd></div>
      </dl>
    </div>
  </div>;
}
