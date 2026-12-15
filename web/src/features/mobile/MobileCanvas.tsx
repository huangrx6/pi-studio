import { PageLoading } from '../../shared/ui/PageLoading';
import { StageHeader, StageFooter } from '../../shared/ui/StageMeta';
import { FeatureEmptyState, StudioArtwork } from '../../shared/ui/StudioArtwork';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, Clock3, Eye, MessagesSquare, PanelsTopLeft, Check, CheckCircle2, ChevronDown, Copy, Pencil, Plus,
  QrCode, RefreshCw, ShieldCheck, Smartphone, Trash2,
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
import { resolveDeviceVisual } from './device-icons';
import { buildQrSvgPath } from './qr-svg';
import './styles/mobile-canvas.css';

type AccessPresetId = 'readonly' | 'standard' | 'full';

const ACCESS_MODES: Array<{
  id: AccessPresetId;
  label: string;
  hint: string;
  scopes: RemoteControlScope[];
}> = [
  { id: 'readonly', label: '仅监看', hint: '查看对话输出和任务进度', scopes: ['read'] },
  { id: 'standard', label: '日常对话', hint: '还可发送消息、停止运行', scopes: ['read', 'write'] },
  { id: 'full', label: '完整协作', hint: '可新建会话、切换模型、控制防休眠', scopes: ['read', 'write', 'control'] },
];

function getDevicePreset(scopes: RemoteControlScope[]): AccessPresetId {
  if (scopes.includes('control')) return 'full';
  if (scopes.includes('write')) return 'standard';
  return 'readonly';
}

function formatRelativeSeen(ts: number | null | undefined): string {
  if (!ts) return '待首次握手';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return '刚刚活跃';
  if (mins < 60) return `${mins} 分钟前`;
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function platformLabel(platform: string): string {
  const p = (platform || '').toLowerCase();
  if (p === 'ios') return 'iOS';
  if (p === 'ipad') return 'iPadOS';
  if (p === 'android') return 'Android';
  if (p === 'android-tablet') return 'Android 平板';
  if (p === 'macos') return 'macOS';
  if (p === 'windows') return 'Windows';
  return 'Web';
}

function QrCodeSvg({ value }: { value: string }) {
  const qr = useMemo(() => {
    try {
      return buildQrSvgPath(value);
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) return <div className="rc-qr-fallback">请使用下方 27 位配对码</div>;
  return (
    <svg
      className="rc-qr-svg"
      viewBox={`0 0 ${qr.quietSize} ${qr.quietSize}`}
      role="img"
      aria-label="Weave 一次性配对二维码"
      shapeRendering="crispEdges"
    >
      <rect width={qr.quietSize} height={qr.quietSize} fill="#ffffff" />
      <path d={qr.path} fill="#111214" />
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
  const [renamingDeviceId, setRenamingDeviceId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const permissionsId = useId();
  const [pairing, setPairing] = useState<RemoteControlPairingStartResult | null>(null);
  const [startingPair, setStartingPair] = useState(false);
  const [pairSecondsLeft, setPairSecondsLeft] = useState(0);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedFp, setCopiedFp] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState('');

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
        onSelectView?.('devices');
      } else if (evt.type === 'pairing.ended') {
        setPairing(null);
      }
      void loadAll();
    });
  }, [loadAll, onSelectView]);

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

  async function handleSaveDeviceName(dev: RemoteControlDevice) {
    const nextName = renameDraft.trim();
    setRenamingDeviceId('');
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
      setConfirmRevokeId('');
      await loadAll();
      toast.success('已吊销该设备');
    } catch (err) {
      toast.error(err);
    }
  }

  const hostName = state?.hostName || '这台电脑';
  const hostFp = pairing?.hostFingerprint || state?.hostFingerprint || '';
  const fpGroups = hostFp ? hostFp.split('-') : [];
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
          {!state ? !loadError && <PageLoading onRetry={() => void loadAll()}>正在读取移动端状态…</PageLoading> : view === 'pairing' ? (

            <div className={`rc-web3-canvas ${pairing ? 'is-qr-active' : ''} ${needsSetup ? 'is-setup-active' : ''}`}>

              <div className="stage-content">
                {!needsSetup && (
                  <StageHeader security="Noise E2EE · 零明文" online={relayReady}
                    title="前往设置修改中继通道与主机名称" onOpen={onOpenMobileSettings}>
                    <span>{hostName}</span>
                    <span className="rc-pill-divider" aria-hidden="true" />
                    <code>{state?.config.relayOrigin.replace(/^https?:\/\//, '')}</code>
                  </StageHeader>
                )}

                {needsSetup ? (
                  /* PRE-PAIRING SETUP ONBOARDING */
                  <section className="rc-web3-hero rc-web3-hero-elevated">
                    <StudioArtwork scene="relay" size="large" />
                    <h1 className="rc-web3-title">连接远程控制中继</h1>
                    <p className="rc-web3-sub">填入中继地址即可启用端到端远程控制</p>

                    <div className="rc-glass-panel rc-setup-panel">
                      <div className="rc-setup-grid">
                        <label className="rc-drawer-field rc-span-2">
                          <span>中继服务器地址（pi-relay）</span>
                          <div className="rc-field-inline">
                            <input
                              type="url"
                              placeholder="https://relay.example.cn 或 http://192.168.x.x:8787"
                              value={setupRelay}
                              onChange={(e) => setSetupRelay(e.target.value)}
                            />
                            <button
                              type="button"
                              className="rc-btn-subtle"
                              disabled={setupTesting}
                              onClick={() => void handleSetupTestRelay()}
                            >
                              {setupTesting ? <RefreshCw className="rc-spin" aria-hidden="true" /> : '测速'}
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
                          <span>手机端域名（可选，原生 App 可留空）</span>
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
                            className={`rc-pill-switch ${setupKeepAwake ? 'is-on' : ''}`}
                            onClick={() => setSetupKeepAwake((v) => !v)}
                          >
                            <span className="rc-pill-switch-thumb" />
                          </button>
                          <span>在线时防休眠</span>
                        </div>

                        <button
                          type="button"
                          className="rc-web3-cta-primary"
                          disabled={setupSaving}
                          onClick={() => void handleFinishSetup()}
                        >
                          <span>{setupSaving ? '正在连接…' : '启用并继续'}</span>
                          <ArrowRight aria-hidden="true" />
                        </button>
                      </div>

                    </div>
                  </section>
                ) : !pairing ? (

                  <FeatureEmptyState scene="pairing" title="离开桌前，对话依然随手可续"
                    description="选好权限，用系统相机轻扫即可配对。">
                    <button
                      type="button"
                      className="rc-web3-cta-primary"
                      disabled={startingPair}
                      onClick={() => void handleIssuePass()}
                    >
                      <QrCode aria-hidden="true" />
                      <span>{startingPair ? '正在生成…' : '生成配对码'}</span>
                    </button>

                    <button type="button" className="rc-perm-trigger" {...{ popovertarget: permissionsId }}
                      aria-haspopup="dialog" title="设置配对后的初始权限">
                      {activeModeObj.label}{allowApprove && ' · 可审批'}
                      <ChevronDown aria-hidden="true" />
                    </button>
                    <div id={permissionsId} {...{ popover: 'auto' }} className="rc-perm-popover" role="dialog" aria-label="配对初始权限">
                      <div role="radiogroup" aria-label="手机权限">
                        {ACCESS_MODES.map(m => {
                          const Icon = { readonly: Eye, standard: MessagesSquare, full: PanelsTopLeft }[m.id];
                          return <label key={m.id} className="rc-perm-option">
                            <input type="radio" name={permissionsId} checked={mode === m.id} onChange={() => setMode(m.id)} />
                            <Icon aria-hidden="true" />
                            <span><strong>{m.label}</strong>{m.hint}</span>
                            {mode === m.id && <Check aria-hidden="true" />}
                          </label>;
                        })}
                      </div>
                      <div className="rc-perm-pop-approve">
                        <ShieldCheck aria-hidden="true" />
                        <span><strong>远程审批</strong>仅限低风险操作，高危命令需在本机确认</span>
                        <button type="button" aria-label="远程审批" role="switch" aria-checked={allowApprove}
                          className={`rc-pill-switch ${allowApprove ? 'is-on' : ''}`}
                          onClick={() => setAllowApprove(v => !v)}>
                          <span className="rc-pill-switch-thumb" />
                        </button>
                      </div>
                    </div>
                  </FeatureEmptyState>
                ) : (
                  /* CONNECT-WALLET STYLE FROSTED QR SHOWCASE */
                  <section className="rc-web3-hero rc-web3-hero-elevated">
                    <div className="rc-glass-panel rc-qr-panel">
                      <div className="rc-qr-panel-left">
                        <div className="rc-viewfinder">
                          <i className="rc-vf-tl" />
                          <i className="rc-vf-tr" />
                          <i className="rc-vf-bl" />
                          <i className="rc-vf-br" />
                          <div className="rc-qr-plate-lg">
                            <QrCodeSvg value={pairing.qrUrl} />
                          </div>
                        </div>
                      </div>

                      <div className="rc-qr-panel-right">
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

                        <h2>手机扫码配对</h2>
                        <p className="rc-qr-caption">
                          用手机系统相机扫码，核对下方指纹后在这台电脑上确认配对。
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
                    </div>
                  </section>
                )}

                <StageFooter>
                  <button
                    type="button"
                    title="点击复制本机 X25519 身份指纹"
                    onClick={handleCopyFp}
                  >
                    <ShieldCheck aria-hidden="true" />
                    <span>{copiedFp ? '已复制' : '指纹'}</span>
                    <code>
                      {fpGroups.length >= 6 ? fpGroups.join(' · ') : '待生成'}
                    </code>
                  </button>

                  <button
                    type="button"
                    onClick={() => onSelectView?.('devices')}
                  >
                    <Smartphone aria-hidden="true" />
                    <span>
                      {devices.length === 0
                        ? '暂无已配对设备'
                        : onlineCount > 0
                          ? `${onlineCount} 台在线`
                          : `已配对 ${devices.length} 台 · ${devices[0]?.name || ''}`}
                    </span>
                    <ArrowRight aria-hidden="true" />
                  </button>
                </StageFooter>
              </div>
            </div>
          ) : (
            <div className="rc-devices-full">
              <div className="stage-content">
                <header className="rc-devices-hero">
                  <div className="rc-devices-hero-left">
                    <div className="rc-devices-title-row">
                      <h1>设备管理</h1>
                      {devices.length > 0 && <span className="rc-devices-count">{devices.length}</span>}
                    </div>
                    <div className="rc-devices-host-meta">
                      <span className={`rc-web3-pill-dot ${relayReady ? 'is-ok' : ''}`} />
                      <span>{hostName}</span>
                      <span className="rc-pill-divider" aria-hidden="true" />
                      {fpGroups.length >= 6 ? <button
                        type="button"
                        className="rc-fp-copy-inline"
                        title="点击复制本机指纹"
                        onClick={handleCopyFp}
                      >
                        <code>{fpGroups.join(' · ')}</code>
                        {copiedFp ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                      </button> : <span>待生成指纹</span>}
                    </div>
                  </div>

                  {devices.length > 0 && <button
                    type="button"
                    className="rc-web3-cta-primary rc-cta-compact"
                    onClick={() => onSelectView?.('pairing')}
                  >
                    <Plus aria-hidden="true" />
                    <span>配对新设备</span>
                  </button>}
                </header>


                {devices.length === 0 ? (
                  <FeatureEmptyState scene="devices" heading="h2" title="每一台随身设备，都由你亲手授信">
                    <button type="button" className="rc-web3-cta-primary" onClick={() => onSelectView?.('pairing')}>
                      <QrCode aria-hidden="true" />配对手机
                    </button>
                  </FeatureEmptyState>
                ) : (
                  <section className="rc-fleet-surface" aria-label="设备列表">
                    {devices.map((dev) => {
                      const isOnline = Boolean(dev.online);
                      const pendingFirst = dev.status === 'pending_first_connect';
                      const preset = getDevicePreset(dev.scopes);
                      const hasApprove = dev.scopes.includes('approve');
                      const visual = resolveDeviceVisual(dev.platform, dev.name);
                      const isRenaming = renamingDeviceId === dev.id;

                      return (
                        <article key={dev.id} className={`rc-fleet-row ${isOnline ? 'is-online' : ''}`}>
                          <div className="rc-fleet-row-main">
                            <div className="rc-fleet-identity">
                              <div
                                className={`rc-device-avatar rc-device-avatar-3d ${isOnline ? 'is-online' : ''}`}
                                title={visual.label}
                              >
                                <img src={visual.darkSrc} alt="" className="rc-device-avatar-img is-dark-art" decoding="async" />
                                <img src={visual.lightSrc} alt="" className="rc-device-avatar-img is-light-art" decoding="async" />
                                <span
                                  className={`rc-avatar-dot ${
                                    isOnline ? 'is-online' : pendingFirst ? 'is-pending' : ''
                                  }`}
                                />
                              </div>
                              <div className="rc-fleet-info">
                                <div className="rc-fleet-name-line">
                                  {isRenaming ? (
                                    <input
                                      type="text"
                                      className="rc-device-rename-input"
                                      value={renameDraft}
                                      maxLength={32}
                                      autoFocus
                                      onChange={(e) => setRenameDraft(e.target.value)}
                                      onBlur={() => void handleSaveDeviceName(dev)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') void handleSaveDeviceName(dev);
                                        if (e.key === 'Escape') setRenamingDeviceId('');
                                      }}
                                    />
                                  ) : (
                                    <>
                                      <strong>{dev.name}</strong>
                                      <button
                                        type="button"
                                        className="rc-rename-btn"
                                        title="重命名设备"
                                        aria-label={`重命名 ${dev.name}`}
                                        onClick={() => {
                                          setRenamingDeviceId(dev.id);
                                          setRenameDraft(dev.name);
                                        }}
                                      >
                                        <Pencil aria-hidden="true" />
                                      </button>
                                    </>
                                  )}
                                  <span
                                    className={`rc-badge ${
                                      isOnline ? 'rc-badge-ok' : pendingFirst ? 'rc-badge-warn' : 'rc-badge-muted'
                                    }`}
                                  >
                                    {isOnline ? '在线' : pendingFirst ? '待首连' : '离线'}
                                  </span>
                                </div>
                                <div className="rc-fleet-sub-line">
                                  <span>{platformLabel(dev.platform)}</span>
                                  <span>·</span>
                                  <span>{formatRelativeSeen(dev.lastSeenAt)}</span>
                                  <span>·</span>
                                  <code>{dev.id.slice(0, 8)}</code>
                                </div>
                              </div>
                            </div>

                            <div className="rc-fleet-controls">
                              <div className="rc-mode-dial rc-mode-dial-sm" role="radiogroup" aria-label={`${dev.name} 权限级别`}>
                                {ACCESS_MODES.map((m) => (
                                  <button
                                    key={m.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={preset === m.id}
                                    title={m.hint}
                                    className={`rc-mode-tab ${preset === m.id ? 'is-active' : ''}`}
                                    onClick={() => void handleSetDevicePreset(dev, m.id)}
                                  >
                                    {m.label}
                                  </button>
                                ))}
                              </div>

                              <button
                                type="button"
                                className={`rc-approve-chip ${hasApprove ? 'is-on' : ''}`}
                                title="允许这台设备远程审批低风险操作（高危命令永远仅限本机确认）"
                                onClick={() => void handleToggleDeviceApprove(dev)}
                              >
                                <span className="rc-approve-chip-dot" aria-hidden="true" />
                                <span>远程审批</span>
                              </button>

                              {confirmRevokeId === dev.id ? (
                                <div className="rc-inline-confirm">
                                  <button
                                    type="button"
                                    className="rc-btn-mini"
                                    onClick={() => setConfirmRevokeId('')}
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    className="rc-btn-mini danger-button"
                                    onClick={() => void handleRevokeDevice(dev.id)}
                                  >
                                    撤销
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="rc-revoke-icon-btn"
                                  title="撤销该设备授权"
                                  aria-label={`撤销 ${dev.name}`}
                                  onClick={() => setConfirmRevokeId(dev.id)}
                                >
                                  <Trash2 aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>

                          {hasApprove && (
                            <div className="rc-fleet-subrow">
                              <span>允许远程审批工作区内的文件写入（高危命令与工作区外写入永远仅限桌面确认）</span>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={dev.allowWorkspaceEditApprove}
                                className={`rc-pill-switch ${dev.allowWorkspaceEditApprove ? 'is-on' : ''}`}
                                onClick={() => void handleToggleWorkspaceApprove(dev)}
                              >
                                <span className="rc-pill-switch-thumb" />
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </section>
                )}

                <StageFooter>
                  <span>权限调整与撤销即时生效，被撤销设备立即断开端到端加密路由</span>
                  {onOpenMobileSettings && (
                    <button type="button" onClick={onOpenMobileSettings}>
                      <span>前往设置 → 移动端</span>
                      <ArrowRight aria-hidden="true" />
                    </button>
                  )}
                </StageFooter>
              </div>
            </div>
          )}
        </div>
      </main>
    </>
  );
}
