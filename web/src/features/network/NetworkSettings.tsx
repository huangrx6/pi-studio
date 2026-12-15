import { useEffect, useId, useRef, useState } from 'react';
import { Globe, Laptop, RefreshCw, SlidersHorizontal, Sparkles, Wifi, X } from 'lucide-react';
import { PreferenceGroup } from '../../shared/settings/PreferenceGroup';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useDeferredEnter } from '../../shared/ui/useDeferredEnter';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type { NetworkSettings as Settings, NetworkRoute } from '../../types/network-types';
import './styles/network-settings.css';

const system: Settings = { mode: 'system', proxyUrl: '', bypassRules: '' };
const modes = [
  { value: 'system', title: '跟随系统', description: '使用本机系统代理与 PAC', Icon: Laptop },
  { value: 'manual', title: '手动配置', description: '指定代理地址与例外规则', Icon: SlidersHorizontal },
  { value: 'direct', title: '直接连接', description: '请求直连，不经代理', Icon: Globe },
] as const;

let cachedNetworkSettings: Settings | undefined;
let cachedDetectedRoute: NetworkRoute | undefined;

export function NetworkSettings() {
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const proxyFieldId = useId();
  const bypassFieldId = useId();
  const [saved, setSaved] = useState<Settings | undefined>(cachedNetworkSettings);
  const [draft, setDraft] = useState<Settings | undefined>(cachedNetworkSettings);
  const [busy, setBusy] = useState(cachedNetworkSettings ? '' : 'load');
  const [loadError, setLoadError] = useState('');
  const [fieldError, setFieldError] = useState<{ field: 'proxy' | 'bypass'; message: string }>();
  const proxyInput = useRef<HTMLInputElement>(null);
  const bypassInput = useRef<HTMLInputElement>(null);
  const [detected, setDetected] = useState<NetworkRoute | undefined>(cachedDetectedRoute);
  const [detectError, setDetectError] = useState('');
  const generation = useRef(0);
  const dirty = Boolean(draft && saved && JSON.stringify(draft) !== JSON.stringify(saved));
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useSettingsDraftGuard({ label: '网络代理', dirty });

  async function load() {
    const id = ++generation.current;
    if (!cachedNetworkSettings) setBusy('load');
    setLoadError('');
    try {
      const settings = await window.piApi.networkSettings();
      if (id !== generation.current) return;
      cachedNetworkSettings = settings;
      setSaved(settings);
      if (!dirtyRef.current) setDraft(settings);
      if (!cachedDetectedRoute) setBusy('detect');
      try {
        const route = await window.piApi.detectNetworkProxy(system);
        if (id === generation.current) {
          cachedDetectedRoute = route;
          setDetected(route);
          setDetectError('');
        }
      } catch (failure) {
        if (id === generation.current) setDetectError(errorText(failure));
      }
    } catch (failure) {
      if (id === generation.current && !cachedNetworkSettings) setLoadError(errorText(failure));
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  useEffect(() => { void load(); return () => { ++generation.current; }; }, []);
  useEffect(() => {
    if (!busy && fieldError) (fieldError.field === 'proxy' ? proxyInput : bypassInput).current?.focus();
  }, [busy, fieldError]);

  function change(patch: Partial<Settings>) {
    setDraft(current => current ? { ...current, ...patch } : current);
    setFieldError(undefined);
  }

  async function act(action: 'save' | 'detect' | 'test') {
    if (busy || !draft) return;
    if (action === 'save') {
      const ok = await confirmation.confirm({
        title: '确认保存网络代理设置？',
        description: '保存后，后续模型请求与资源下载将立即使用新的代理配置。',
        cancelLabel: '返回修改',
        confirmLabel: '确认保存',
        kind: 'save',
      });
      if (!ok) return;
    }
    const id = ++generation.current;
    setBusy(action); setFieldError(undefined);
    try {
      if (action === 'save') {
        const next = await window.piApi.saveNetworkSettings(draft);
        if (id !== generation.current) return;
        cachedNetworkSettings = next;
        setSaved(next); setDraft(next); showToast('已保存，后续请求将使用新的代理设置。');
      } else if (action === 'detect') {
        const route = await window.piApi.detectNetworkProxy(system);
        if (id !== generation.current) return;
        cachedDetectedRoute = route;
        setDetected(route); setDetectError('');
      } else {
        const test = await window.piApi.testNetworkConnection(draft);
        if (id !== generation.current) return;
        const result = test.ok ? '连接成功' : `已连接，但服务返回 HTTP ${test.status}`;
        showToast(`${result} · ${test.latencyMs} ms · ${test.route === 'DIRECT' ? '直接连接' : test.route}`, test.ok ? 'success' : 'info');
      }
    } catch (failure) {
      if (id !== generation.current) return;
      const message = errorText(failure);
      if (action === 'detect') setDetectError(message);
      else if (draft.mode === 'manual' && /不使用代理的地址|例外地址/.test(message)) setFieldError({ field: 'bypass', message });
      else if (draft.mode === 'manual' && /代理地址|代理协议|代理端口|用户名或密码/.test(message)) setFieldError({ field: 'proxy', message });
      else showToast(message, 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  const groupsReveal = useDeferredEnter(Boolean(draft));

  return <div className="settings-preference-page network-settings">
    <SettingsPageHeader title="网络代理" iconPosition="end" iconName="network"
      meta="配置模型请求与资源下载的连接方式。" />
    {!draft && busy && <PageLoading onRetry={() => void load()}>正在读取代理设置…</PageLoading>}
    {!draft && !busy && <div className="settings-load-error">
      {loadError && <p role="alert">{loadError}</p>}
      <button type="button" className="settings-outline" onClick={() => void load()}>重新加载</button>
    </div>}
    {draft && <div className={`settings-preference-groups${groupsReveal ? ' settings-async-ready' : ''}`}>
      <PreferenceGroup title="连接方式">
        <form noValidate onSubmit={event => { event.preventDefault(); void act('save'); }}>
          <fieldset className="network-mode-fieldset" disabled={Boolean(busy)}>
            <legend className="sr-only">连接方式</legend>
            <div className="network-modes">
              {modes.map(({ value, title, description, Icon }) => {
                const selected = draft.mode === value;
                return <label key={value} className={`network-mode ${selected ? 'is-selected' : ''}`}>
                  <input type="radio" name="proxy-mode" value={value} checked={selected} onChange={() => change({ mode: value })} />
                  <span className="network-mode-head">
                    <span className="network-mode-icon" aria-hidden="true"><Icon /></span>
                    <strong>{title}</strong>
                  </span>
                  <small>{description}</small>
                </label>;
              })}
            </div>
          </fieldset>
          {draft.mode === 'manual' && <fieldset className="network-manual" disabled={Boolean(busy)}>
            <legend className="sr-only">手动代理配置</legend>
            <div className="network-manual-grid">
              <div className="network-field">
                <div className="network-field-head">
                  <label htmlFor={proxyFieldId}>代理地址</label>
                  <div className="network-field-actions">
                    {draft.proxyUrl.trim() && (
                      <button
                        type="button"
                        className="network-inline-action is-muted"
                        onClick={() => change({ proxyUrl: '' })}
                      >
                        <X aria-hidden="true" />
                        <span>清空</span>
                      </button>
                    )}
                    {detected?.detectedProxyUrl && detected.detectedProxyUrl !== draft.proxyUrl.trim() && (
                      <button
                        type="button"
                        className="network-inline-action"
                        onClick={() => change({ proxyUrl: detected.detectedProxyUrl })}
                      >
                        <Sparkles aria-hidden="true" />
                        <span>填入本机地址</span>
                      </button>
                    )}
                  </div>
                </div>
                <input id={proxyFieldId} ref={proxyInput} aria-label="代理地址" aria-invalid={fieldError?.field === 'proxy' || undefined}
                  aria-describedby={fieldError?.field === 'proxy' ? 'proxy-help proxy-error' : 'proxy-help'}
                  type="text" value={draft.proxyUrl} placeholder="http://127.0.0.1:7897" autoComplete="off" spellCheck={false} onChange={event => change({ proxyUrl: event.target.value })} />
                <small id="proxy-help">支持 HTTP / HTTPS / SOCKS5（免密码）；留空则不使用代理</small>
                {fieldError?.field === 'proxy' && <span id="proxy-error" className="network-field-error" role="alert">{fieldError.message}</span>}
              </div>
              <div className="network-field">
                <label htmlFor={bypassFieldId}>不使用代理的地址 <small>可选</small></label>
                <input id={bypassFieldId} ref={bypassInput} aria-label="不使用代理的地址" aria-invalid={fieldError?.field === 'bypass' || undefined}
                  aria-describedby={fieldError?.field === 'bypass' ? 'bypass-help bypass-error' : 'bypass-help'}
                  value={draft.bypassRules} placeholder="*.local, 192.168.0.0/16" autoComplete="off" spellCheck={false} onChange={event => change({ bypassRules: event.target.value })} />
                <small id="bypass-help">逗号分隔，本机地址始终直连</small>
                {fieldError?.field === 'bypass' && <span id="bypass-error" className="network-field-error" role="alert">{fieldError.message}</span>}
              </div>
            </div>
          </fieldset>}

          <div className="network-actions">
            <span className="network-help">{dirty ? '有未保存的更改' : ''}</span>
            <div className="network-action-buttons">
              {dirty && (
                <button
                  type="button"
                  className="settings-outline"
                  disabled={Boolean(busy)}
                  onClick={async () => {
                    const ok = await confirmation.confirm({
                      title: '放弃未保存的网络代理修改？',
                      description: '取消后将恢复到上次保存的代理配置。',
                      cancelLabel: '继续编辑',
                      confirmLabel: '放弃修改',
                      tone: 'danger',
                      kind: 'discard',
                    });
                    if (ok && saved) {
                      setDraft(saved);
                      setFieldError(undefined);
                    }
                  }}
                >
                  取消修改
                </button>
              )}
              <button type="submit" className="settings-save" disabled={Boolean(busy) || !dirty}>{busy === 'save' ? '正在保存…' : '保存设置'}</button>
            </div>
          </div>
        </form>
      </PreferenceGroup>

      <PreferenceGroup title="连接诊断">
        <div className="network-diagnostics-grid">
          <div className="network-diagnostic-tile">
            <div className="network-diagnostic-copy">
              <h3>本机代理</h3>
              <p>当前系统代理线路</p>
              {detected && !detectError && <code className="network-route">{detected.route === 'DIRECT' ? '直接连接' : detected.route}</code>}
              {detectError && <p className="network-field-error" role="alert">{detectError}</p>}
            </div>
            <button type="button" className="settings-outline" disabled={Boolean(busy)} onClick={() => void act('detect')}>
              <RefreshCw className={busy === 'detect' ? 'spin' : undefined} aria-hidden="true" />
              {busy === 'detect' ? '正在识别…' : '重新识别'}
            </button>
          </div>
          <div className="network-diagnostic-tile">
            <div className="network-diagnostic-copy">
              <h3>连接测试</h3>
              <p>检查当前线路连通性（不发送会话内容）</p>
            </div>
            <button type="button" className="settings-outline" disabled={Boolean(busy)} onClick={() => void act('test')}>
              <Wifi aria-hidden="true" />
              {busy === 'test' ? '正在测试…' : '测试连接'}
            </button>
          </div>
        </div>
      </PreferenceGroup>
    </div>}
    {confirmation.dialog}
  </div>;
}
