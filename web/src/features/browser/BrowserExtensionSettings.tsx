import { useState } from 'react';
import { AlertTriangle, Check, ExternalLink, FolderOpen, RefreshCw, Search } from 'lucide-react';
import { PreferenceGroup } from '../../shared/settings/PreferenceGroup';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { BrowserToggle as Toggle } from './BrowserToggle';
import type { BrowserSectionProps, ChromeExtensionCandidate, ExtensionPermissionDenied, ExtensionRow } from './browser-settings-model';

type Props = BrowserSectionProps & {
  extensions: ExtensionRow[];
  setExtensions: (rows: ExtensionRow[]) => void;
  extensionsSupported: boolean;
};

export function BrowserExtensionSettings({
  prefs, busy, setBusy, generation, confirmation, patch, extensions, setExtensions, extensionsSupported,
}: Props) {
  const disabled = Boolean(busy);
  const showToast = useSettingsToast();
  const [storeInput, setStoreInput] = useState('');
  const [chromeScanned, setChromeScanned] = useState<ChromeExtensionCandidate[] | null>(null);
  const [chromeScanDenied, setChromeScanDenied] = useState<ExtensionPermissionDenied[]>([]);

  async function loadExtension(explicitPath?: string) {
    const id = ++generation.current;
    setBusy('extension');
    try {
      const result = await window.piApi.browserExtensionLoad(explicitPath ? { path: explicitPath } : {});
      if (id !== generation.current) return;
      if (result.cancelled) return;
      setExtensions(Array.isArray(result.extensions) ? result.extensions as ExtensionRow[] : []);
      if (explicitPath && chromeScanned) {
        setChromeScanned((prev) => prev?.map((item) => (
          item.path === explicitPath ? { ...item, installed: true } : item
        )) || null);
      }
      showToast(result.ok ? '已加载扩展' : '未能加载扩展');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function installStoreExtension() {
    const value = storeInput.trim();
    if (!value) {
      showToast('请输入 Chrome 应用商店链接或 32 位扩展 ID', 'error');
      return;
    }
    const id = ++generation.current;
    setBusy('extension-store');
    try {
      const result = await window.piApi.browserExtensionInstallStore?.({ input: value });
      if (id !== generation.current) return;
      if (Array.isArray(result?.extensions)) setExtensions(result.extensions as ExtensionRow[]);
      setStoreInput('');
      showToast('已安装并加载 Chrome 扩展');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function scanLocalChrome(pickDirectory = false) {
    const id = ++generation.current;
    setBusy('extension-scan');
    try {
      const result = await window.piApi.browserExtensionScanChrome?.(pickDirectory ? { pickDirectory: true } : {});
      if (id !== generation.current || result?.cancelled) return;
      const list = Array.isArray(result?.extensions) ? result.extensions : [];
      const denied = Array.isArray(result?.permissionDenied) ? result.permissionDenied : [];
      setChromeScanned(list);
      setChromeScanDenied(denied);
      if (list.length === 0 && denied.length === 0) {
        showToast(pickDirectory ? '所选目录中未发现 Chrome 扩展（请选择 Chrome 用户目录或 Extensions 目录）' : '未在本机 Chrome / Edge / Brave / Arc 中发现可导入扩展');
      } else if (list.length === 0 && denied.length > 0) {
        showToast('系统隐私权限阻止了自动扫描，请手动选择 Chrome 目录或授予权限', 'error');
      }
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function openExtensionPrivacySettings() {
    try {
      await window.piApi.browserExtensionOpenPrivacySettings?.();
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function toggleExtension(row: ExtensionRow, enabled: boolean) {
    const id = ++generation.current;
    setBusy('extension');
    try {
      const result = await window.piApi.browserExtensionToggle?.({ id: row.id, path: row.path, enabled });
      if (id !== generation.current) return;
      if (Array.isArray(result?.extensions)) setExtensions(result.extensions as ExtensionRow[]);
      showToast(enabled ? `已启用「${row.name}」` : `已停用「${row.name}」`);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function removeExtension(row: ExtensionRow) {
    const accepted = await confirmation.confirm({
      title: '移除浏览器扩展？',
      description: `将移除扩展「${row.name}」。`,
      confirmLabel: '移除扩展',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('extension');
    try {
      const result = await window.piApi.browserExtensionRemove({ id: row.id, path: row.path });
      if (id !== generation.current) return;
      setExtensions(Array.isArray(result.extensions) ? result.extensions as ExtensionRow[] : []);
      showToast('已移除扩展');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  return (
    <PreferenceGroup
      title="扩展程序"
      description={extensionsSupported ? '支持 Chrome 应用商店链接/扩展 ID、导入本机 Chrome 扩展或加载本地解压目录。' : '当前运行环境不支持加载浏览器扩展。'}
      actions={(
        <div className="browser-group-header-actions">
          <button
            type="button"
            className="settings-outline"
            disabled={disabled || !extensionsSupported}
            onClick={() => void loadExtension()}
          >
            <FolderOpen aria-hidden="true" />加载目录
          </button>
          <Toggle
            checked={prefs.extensionsEnabled !== false}
            disabled={disabled || !extensionsSupported}
            label="启用浏览器扩展程序"
            onChange={(checked) => void patch({ extensionsEnabled: checked })}
          />
        </div>
      )}
    >
      {extensionsSupported && (
        <div className="browser-settings-manage-block">
          <form
            className="browser-extension-install-bar"
            onSubmit={(event) => {
              event.preventDefault();
              void installStoreExtension();
            }}
          >
            <input
              value={storeInput}
              disabled={disabled}
              placeholder="粘贴 Chrome 应用商店链接或 32 位扩展 ID"
              aria-label="Chrome 应用商店链接或扩展 ID"
              spellCheck={false}
              onChange={(event) => setStoreInput(event.target.value)}
            />
            <button type="submit" className="settings-outline" disabled={disabled || !storeInput.trim()}>
              {busy === 'extension-store' ? '安装中…' : '添加'}
            </button>
          </form>

          <div className="browser-chrome-import-row">
            <div>
              <strong>从本机 Chrome / Edge / Arc 导入扩展</strong>
              <small>自动扫描所有配置文件（Default / Profile 1…）并复制到 Weave 托管目录，不受原浏览器更新影响</small>
            </div>
            <div className="browser-settings-manage-actions">
              <button
                type="button"
                className="settings-outline browser-compact-btn"
                disabled={disabled}
                onClick={() => void scanLocalChrome(true)}
              >
                <FolderOpen aria-hidden="true" />
                选择目录
              </button>
              <button
                type="button"
                className="settings-outline browser-compact-btn"
                disabled={disabled}
                onClick={() => void scanLocalChrome(false)}
              >
                {busy === 'extension-scan' ? <RefreshCw className="spin" aria-hidden="true" /> : <Search aria-hidden="true" />}
                {busy === 'extension-scan' ? '扫描中…' : '扫描本机扩展'}
              </button>
            </div>
          </div>

          {chromeScanDenied.length > 0 && (
            <div className="browser-chrome-permission-notice" role="status">
              <AlertTriangle aria-hidden="true" />
              <div className="browser-chrome-permission-copy">
                <strong>系统隐私保护拦截了自动读取（{chromeScanDenied.map((item) => item.browser).filter((v, i, arr) => arr.indexOf(v) === i).join(' / ')}）</strong>
                <p>macOS 默认限制静默读取其他浏览器数据目录。可点击「选择浏览器目录」直接选中 Chrome / Extensions 文件夹导入，或在系统设置中授予完全磁盘访问权限后重新扫描。</p>
                <div className="browser-chrome-permission-actions">
                  <button
                    type="button"
                    className="settings-outline browser-compact-btn"
                    disabled={disabled}
                    onClick={() => void scanLocalChrome(true)}
                  >
                    <FolderOpen aria-hidden="true" />
                    选择浏览器目录
                  </button>
                  {window.piApi?.platform === 'darwin' && (
                    <button
                      type="button"
                      className="settings-outline browser-compact-btn"
                      disabled={disabled}
                      onClick={() => void openExtensionPrivacySettings()}
                    >
                      <ExternalLink aria-hidden="true" />
                      打开系统隐私设置
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {chromeScanned && chromeScanned.length > 0 && (
            <div className="browser-chrome-scan-panel">
              <div className="browser-chrome-scan-head">
                <span>发现 {chromeScanned.length} 个本机扩展</span>
                <button type="button" className="settings-text-button" onClick={() => setChromeScanned(null)}>收起</button>
              </div>
              <ul className="browser-settings-manage-list">
                {chromeScanned.map((item) => (
                  <li key={`${item.browser}:${item.profile || ''}:${item.id}`}>
                    <div>
                      <strong>{item.name}</strong>
                      <small>
                        {[item.browser, item.profile, item.version ? `v${item.version}` : '', item.id]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </div>
                    <div className="browser-settings-manage-actions">
                      {item.installed ? (
                        <span className="browser-installed-tag"><Check aria-hidden="true" />已导入</span>
                      ) : (
                        <button
                          type="button"
                          className="settings-outline browser-compact-btn"
                          disabled={disabled}
                          onClick={() => void loadExtension(item.path)}
                        >
                          导入
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {extensions.length === 0 ? (
            <SettingsEmptyState
              variant="inline" bare
              scene="extensions"
              title="安装的浏览器扩展会显示在这里"
            />
          ) : (
            <ul className="browser-settings-manage-list">
              {extensions.map((row) => (
                <li key={row.id || row.path}>
                  <div>
                    <strong>{row.name}</strong>
                    <small>
                      {[row.version && `v${row.version}`, row.loaded ? '已加载' : row.enabled === false ? '已停用' : '未加载', row.path]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </div>
                  <div className="browser-settings-manage-actions">
                    <Toggle
                      checked={row.enabled !== false}
                      disabled={disabled}
                      label={`启用扩展 ${row.name}`}
                      onChange={(checked) => void toggleExtension(row, checked)}
                    />
                    <button type="button" className="settings-text-button" disabled={disabled} onClick={() => void removeExtension(row)}>
                      移除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </PreferenceGroup>
  );
}
