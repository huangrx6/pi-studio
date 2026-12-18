import { PageLoading } from '../../shared/ui/PageLoading';
import { CapabilityHeader } from '../../shared/ui/CapabilityHeader';
import { StageHeader, StageFooter } from '../../shared/ui/StageMeta';
import { DeviceManager } from './DeviceManager';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, Clock3, Check, CheckCircle2, ChevronDown, Copy,
  ScanLine, RefreshCw, ShieldCheck, Smartphone,
  X, XCircle,
} from 'lucide-react';
import { mobileMenu, type MobileView } from '../../shell/layout/app-shell-config';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import type {
  RemoteControlDevice,
  RemoteControlPairingStartResult,
  RemoteControlScope,
  RemoteControlState,
} from '../../types/remote-control';
import { AccessOptions, ACCESS_MODES, type AccessPresetId } from './mobile-access';
import pairingArt from './assets/pairing.webp';
import { buildQrSvgPath } from './qr-svg';
import './styles/mobile-canvas.css';

function QrCodeSvg({ value }: { value: string }) {
  const qr = useMemo(() => {
    try {
      return buildQrSvgPath(value);
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) return <div className="rc-qr-fallback">请手动输入配对码</div>;
  return (
    <svg
      className="rc-qr-svg"
      viewBox={`0 0 ${qr.quietSize} ${qr.quietSize}`}
      role="img"
      aria-label="Weave 一次性配对二维码"
      shapeRendering="crispEdges"
    >
      <rect width={qr.quietSize} height={qr.quietSize} fill="var(--paper-white)" />
      <path d={qr.path} fill="var(--qr-ink)" />
    </svg>
  );
}

export function MobileCanvas({
  view,
  sidebarCollapsed,
  onExpandSidebar,
  onSelectView,
  onOpenMobileSettings,
}: {
  view: MobileView;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onSelectView?: (view: MobileView) => void;
  onOpenMobileSettings?: () => void;
}) {
  const title = mobileMenu.find((item) => item.id === view)?.label || '手机端';
  const toast = useToast();

  const [state, setState] = useState<RemoteControlState | null>(null);
  const loadVersion = useRef(0);
  const [loadError, setLoadError] = useState('');
  const [devices, setDevices] = useState<RemoteControlDevice[]>([]);

  // Onboarding setup fields (shown automatically when not configured or disabled)
  const [setupRelay, setSetupRelay] = useState('');
  const [setupAppOrigin, setSetupAppOrigin] = useState('');
  const [setupHostName, setSetupHostName] = useState('');
  const [setupKeepAwake, setSetupKeepAwake] = useState(true);
  const [setupTesting, setSetupTesting] = useState(false);
  const [setupTestResult, setSetupTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [setupSaving, setSetupSaving] = useState(false);

  // Pairing Pass state
  const [mode, setMode] = useState<AccessPresetId>('standard');
  const [allowApprove, setAllowApprove] = useState(false);
  const permissionsId = useId();
  const [pairing, setPairing] = useState<RemoteControlPairingStartResult | null>(null);
  const [startingPair, setStartingPair] = useState(false);
  const [pairSecondsLeft, setPairSecondsLeft] = useState(0);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedFp, setCopiedFp] = useState(false);

  const loadAll = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoadError('');
    try {
      const [nextState, nextDevices] = await Promise.all([
        window.piApi.remoteControlState(),
        window.piApi.remoteControlListDevices(),
      ]);
      if (version !== loadVersion.current) return;
      setState(nextState);
      setDevices(nextDevices);
      setSetupRelay((cur) => cur || nextState.config.relayOrigin || '');
      setSetupAppOrigin((cur) => cur || nextState.config.appOrigin || '');
      setSetupHostName((cur) => cur || nextState.config.hostName || '');
      setSetupKeepAwake(Boolean(nextState.config.autoKeepAwake));
    } catch (err) {
      if (version === loadVersion.current) setLoadError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!window.piApi?.onRemoteControlEvent) return;
    return window.piApi.onRemoteControlEvent((evt) => {
      if (evt.type === 'device.paired') {
        setPairing(null);
        toast.success('设备已配对');
        onSelectView?.('devices');
      } else if (evt.type === 'pairing.ended') {
        setPairing(null);
      }
      void loadAll();
    });
  }, [loadAll, onSelectView, toast]);

  useEffect(() => {
    if (!pairing) {
      setPairSecondsLeft(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.ceil((pairing.expiresAt - Date.now()) / 1000));
      setPairSecondsLeft(left);
      if (left <= 0) setPairing(null);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [pairing]);

  async function handleSetupTestRelay() {
    const target = setupRelay.trim();
    if (!target) {
      setSetupTestResult({ ok: false, text: '请先填写中继服务器地址' });
      return;
    }
    setSetupTesting(true);
    setSetupTestResult(null);
    try {
      const res = await window.piApi.remoteControlTestRelay(target);
      setSetupTestResult(
        res.ok
          ? { ok: true, text: `连通正常 · ${res.rttMs} ms` }
          : { ok: false, text: `中继返回 HTTP ${res.status}` }
      );
    } catch (err) {
      setSetupTestResult({ ok: false, text: errorText(err) });
    } finally {
      setSetupTesting(false);
    }
  }

  async function handleFinishSetup() {
    const relay = setupRelay.trim();
    if (!relay) {
      toast.error('请先填写中继服务器地址（例如 https://relay.example.cn 或局域网地址）');
      return;
    }
    setSetupSaving(true);
    try {
      const updated = await window.piApi.remoteControlSetConfig({
        enabled: true,
        relayOrigin: relay,
        appOrigin: setupAppOrigin.trim(),
        hostName: setupHostName.trim(),
        autoKeepAwake: setupKeepAwake,
      });
      setState(updated);
      toast.success('已启用手机远程控制');
    } catch (err) {
      toast.error(err);
    } finally {
      setSetupSaving(false);
    }
  }

  async function handleIssuePass() {
    setStartingPair(true);
    try {
      const baseScopes = ACCESS_MODES.find((m) => m.id === mode)?.scopes || ['read', 'write'];
      const scopes: RemoteControlScope[] = allowApprove
        ? [...new Set<RemoteControlScope>([...baseScopes, 'approve'])]
        : [...baseScopes];
      const res = await window.piApi.remoteControlStartPairing({ scopes });
      setPairSecondsLeft(Math.max(0, Math.ceil((res.expiresAt - Date.now()) / 1000)));
      setPairing(res);
      setCopiedCode(false);
    } catch (err) {
      toast.error(err);
    } finally {
      setStartingPair(false);
    }
  }

  async function handleClosePass() {
    if (pairing) {
      await window.piApi.remoteControlCancelPairing(pairing.pairingId).catch(() => {});
      setPairing(null);
    }
  }

  function handleCopyCode() {
    if (!pairing) return;
    void navigator.clipboard.writeText(pairing.manualCode);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1800);
  }

  function handleCopyFp() {
    if (!hostFp) return;
    void navigator.clipboard.writeText(hostFp);
    setCopiedFp(true);
    window.setTimeout(() => setCopiedFp(false), 1800);
  }

  async function handleSetDevicePreset(dev: RemoteControlDevice, presetId: AccessPresetId) {
    const baseScopes = ACCESS_MODES.find((m) => m.id === presetId)?.scopes || ['read', 'write'];
    const keepApprove = dev.scopes.includes('approve');
    const nextScopes: RemoteControlScope[] = keepApprove
      ? [...new Set<RemoteControlScope>([...baseScopes, 'approve'])]
      : [...baseScopes];
    try {
      await window.piApi.remoteControlUpdateDevice({ id: dev.id, patch: { scopes: nextScopes } });
      await loadAll();
    } catch (err) {
      toast.error(err);
    }
  }

  async function handleToggleDeviceApprove(dev: RemoteControlDevice) {
    const nextScopes: RemoteControlScope[] = dev.scopes.includes('approve')
      ? dev.scopes.filter((s) => s !== 'approve')
      : [...dev.scopes, 'approve'];
    try {
      await window.piApi.remoteControlUpdateDevice({ id: dev.id, patch: { scopes: nextScopes } });
      await loadAll();
    } catch (err) {
      toast.error(err);
    }
  }

  async function handleToggleWorkspaceApprove(dev: RemoteControlDevice) {
    try {
      await window.piApi.remoteControlUpdateDevice({
        id: dev.id,
        patch: { allowWorkspaceEditApprove: !dev.allowWorkspaceEditApprove },
      });
      await loadAll();
    } catch (err) {
      toast.error(err);
    }
  }

  async function handleSaveDeviceName(dev: RemoteControlDevice, nextName: string) {
    if (!nextName || nextName === dev.name) return;
    try {
      await window.piApi.remoteControlUpdateDevice({ id: dev.id, patch: { name: nextName } });
      await loadAll();
      toast.success('设备名称已更新');
    } catch (err) {
      toast.error(err);
    }
  }

  async function handleRevokeDevice(id: string) {
    try {
      await window.piApi.remoteControlRevokeDevice(id);
      await loadAll();
      toast.success('已吊销该设备');
    } catch (err) {
      toast.error(err);
    }
  }

  const hostName = state?.hostName || '这台电脑';
  const hostFp = pairing?.hostFingerprint || state?.hostFingerprint || '';
  const needsSetup = Boolean(state && (!state.config.enabled || !state.config.relayOrigin));
  const relayReady = Boolean(state?.config.enabled && state?.status === 'online');
  const onlineCount = state?.onlineDeviceCount || 0;
  const activeModeObj = ACCESS_MODES.find((m) => m.id === mode) || ACCESS_MODES[1];

  const statusText = !state?.config.enabled
    ? '未启用'
    : state.status === 'error'
      ? '连接异常'
      : state.status === 'connecting' || state.status === 'degraded'
        ? '重连中'
        : onlineCount > 0
          ? `在线 · ${onlineCount} 台`
          : '待机就绪';

  return (
    <>
      <ShellHeader className="chat-header" onExpandSidebar={sidebarCollapsed ? onExpandSidebar : undefined}>
        <span className="main-app-title">{title}</span>
        {!needsSetup && (
          <div className="rc-header-right">
            <span
              className={`rc-header-status-pill ${relayReady ? 'is-ready' : ''} ${state?.status === 'error' ? 'is-error' : ''}`}
            >
              <span className="rc-status-pill-dot" />
              <span>{statusText}</span>
            </span>
          </div>
        )}
      </ShellHeader>

      <main className="main shell-canvas mobile-canvas" aria-label={title}>
        <div className="mobile-canvas-scroll">
          {loadError && <div role="alert" className="settings-load-error">
            <span>{loadError}</span>
            <button type="button" className="secondary-button" onClick={() => void loadAll()}>重试</button>
          </div>}
          {!state ? !loadError && <PageLoading onRetry={() => void loadAll()}>正在读取移动端状态…</PageLoading> : (
            <div className="stage-content" key={view}>
              {view === 'devices' ? (
                <DeviceManager devices={devices} hostName={hostName} fingerprint={state.hostFingerprint}
                  copied={copiedFp} onCopy={handleCopyFp} onPair={() => onSelectView?.('pairing')}
                  onSettings={onOpenMobileSettings} actions={{
                    onRename: handleSaveDeviceName, onPreset: handleSetDevicePreset,
                    onApprove: handleToggleDeviceApprove, onWorkspaceApprove: handleToggleWorkspaceApprove,
                    onRevoke: handleRevokeDevice,
                  }} />
              ) : <>
                {needsSetup ? <CapabilityHeader title="扫码配对" /> : (
                  <StageHeader heading="扫码配对" security="端到端加密" online={relayReady}
                    title={`中继服务器 ${state.config.relayOrigin} · 前往设置`} onOpen={onOpenMobileSettings}>
                    <span>{hostName}</span><span>{statusText}</span>
                  </StageHeader>
                )}
                <section className={`rc-pair-card${pairing && !needsSetup ? ' rc-qr-panel' : ''}`}>
                  <div className="rc-pair-visual">
                    {pairing && !needsSetup ? <QrCodeSvg value={pairing.qrUrl} />
                      : <img src={pairingArt} width="720" height="480" alt="" />}
                  </div>
                  {needsSetup ? (
                    <div className="rc-pair-content rc-setup-panel">
                      <div>
                        <h2>连接中继服务器</h2>
                        <p>先让这台电脑接入中继，再生成手机配对码。</p>
                      </div>
                      <div className="rc-setup-grid">
                        <label className="rc-drawer-field rc-span-2">
                          <span>中继服务器地址</span>
                          <div className="rc-field-inline">
                            <input
                              type="url"
                              placeholder="https://relay.example.cn 或 http://192.168.x.x:8787"
                              value={setupRelay}
                              onChange={(e) => { setSetupRelay(e.target.value); setSetupTestResult(null); }}
                            />
                            <button
                              type="button"
                              className="rc-btn-subtle"
                              disabled={setupTesting}
                              onClick={() => void handleSetupTestRelay()}
                            >
                              {setupTesting ? <RefreshCw className="spin" aria-hidden="true" /> : '测试连接'}
                            </button>
                          </div>
                          {setupTestResult && (
                            <div className={`rc-field-feedback ${setupTestResult.ok ? 'is-ok' : 'is-err'}`}>
                              {setupTestResult.ok ? <CheckCircle2 aria-hidden="true" /> : <XCircle aria-hidden="true" />}
                              <span>{setupTestResult.text}</span>
                            </div>
                          )}
                        </label>

                        <label className="rc-drawer-field">
                          <span>手机端域名（选填）</span>
                          <input
                            type="url"
                            placeholder="留空供原生 App 扫码"
                            value={setupAppOrigin}
                            onChange={(e) => setSetupAppOrigin(e.target.value)}
                          />
                        </label>

                        <label className="rc-drawer-field">
                          <span>本机名称</span>
                          <input
                            type="text"
                            placeholder="MacBook Pro"
                            maxLength={32}
                            value={setupHostName}
                            onChange={(e) => setSetupHostName(e.target.value)}
                          />
                        </label>
                      </div>

                      <div className="rc-setup-actions">
                        <div className="rc-setup-awake">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={setupKeepAwake}
                            className="rc-pill-switch" aria-label="在线时防休眠"
                            onClick={() => setSetupKeepAwake((v) => !v)}
                          >
                            <span />
                          </button>
                          <span>在线时防休眠</span>
                        </div>

                        <button
                          type="button"
                          className="primary-button"
                          disabled={setupSaving}
                          onClick={() => void handleFinishSetup()}
                        >
                          <span>{setupSaving ? '正在连接…' : '启用并继续'}</span>
                          <ArrowRight aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ) : !pairing ? (
                    <div className="rc-pair-content">
                      <div>
                        <h2>连接一台新设备</h2>
                        <p>选择手机可以使用的功能，再生成一次性配对码。</p>
                      </div>
                      <div className="rc-permissions">
                        <button type="button" className="rc-perm-trigger" {...{ popovertarget: permissionsId }}
                          aria-haspopup="dialog" title="设置配对后的初始权限">
                          初始权限 · {activeModeObj.label}{allowApprove && ' · 可审批'}
                          <ChevronDown aria-hidden="true" />
                        </button>
                        <div id={permissionsId} {...{ popover: 'auto' }} className="rc-perm-popover" role="dialog" aria-label="配对初始权限">
                          <AccessOptions value={mode} onChange={setMode} />
                          <div className="rc-perm-pop-approve">
                            <ShieldCheck aria-hidden="true" />
                            <span><strong>远程审批</strong>仅限低风险操作，高危命令需在本机确认</span>
                            <button type="button" aria-label="远程审批" role="switch" aria-checked={allowApprove}
                              className="rc-pill-switch"
                              onClick={() => setAllowApprove(v => !v)}>
                              <span />
                            </button>
                          </div>
                        </div>
                        <p>{activeModeObj.hint}</p>
                      </div>
                      <button type="button" className="primary-button" disabled={startingPair} onClick={() => void handleIssuePass()}>
                        <ScanLine aria-hidden="true" />{startingPair ? '正在生成…' : '生成配对码'}
                      </button>
                    </div>
                  ) : (
                    <div className="rc-pair-content">
                      <div className="rc-live-stage-status">
                        <span className="rc-live-beacon-tag">
                          <span className="rc-beacon-dot" />
                          <span>一次性配对码</span>
                        </span>
                        <span className="rc-ttl-clock" role="timer">
                          <Clock3 aria-hidden="true" />
                          {Math.floor(pairSecondsLeft / 60)}:
                          {String(pairSecondsLeft % 60).padStart(2, '0')} 后失效
                        </span>
                      </div>

                      <h2>用手机扫描二维码</h2>
                      <p className="rc-qr-caption">
                        核对两端显示的指纹后，在这台电脑上确认配对。也可在手机端输入下方配对码。
                      </p>

                      <div className="rc-key-strip">
                        <code>{pairing.manualCode}</code>
                        <button type="button" className="rc-copy-btn" onClick={handleCopyCode}>
                          {copiedCode ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                          <span>{copiedCode ? '已复制' : '复制'}</span>
                        </button>
                      </div>

                      <div className="rc-qr-showcase-actions">
                        <button
                          type="button"
                          className="rc-btn-subtle"
                          disabled={startingPair}
                          onClick={() => void handleIssuePass()}
                        >
                          <RefreshCw aria-hidden="true" />
                          <span>刷新</span>
                        </button>
                        <button
                          type="button"
                          className="rc-btn-subtle"
                          onClick={() => void handleClosePass()}
                        >
                          <X aria-hidden="true" />
                          <span>取消</span>
                        </button>
                      </div>
                    </div>
                  )}
                </section>
                <StageFooter>
                  <button type="button" title="复制本机指纹" disabled={!hostFp} onClick={handleCopyFp}>
                    <ShieldCheck aria-hidden="true" />
                    <span>{copiedFp ? '已复制' : '本机指纹'}</span>
                    <code>{hostFp || '待生成'}</code>
                  </button>
                  <button type="button" onClick={() => onSelectView?.('devices')}>
                    <Smartphone aria-hidden="true" />已配对 {devices.length} 台设备<ArrowRight aria-hidden="true" />
                  </button>
                </StageFooter>
              </>}
            </div>
          )}
        </div>
      </main>
    </>
  );
}
