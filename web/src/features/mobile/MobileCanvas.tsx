import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, Check, CheckCircle2, ChevronDown, Copy, Lock, Pencil, Plus,
  QrCode, RefreshCw, ShieldCheck, Smartphone, Trash2,
  X, XCircle,
} from 'lucide-react';
import { mobileMenu, type MobileView } from '../../shell/layout/app-shell-config';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import { errorText } from '../../shared/lib/error-text';
import { useVisualStyle } from '../../shared/lib/visual-style';
import { useToast } from '../../shared/ui/Toast';
import type {
  RemoteControlDevice,
  RemoteControlPairingStartResult,
  RemoteControlScope,
  RemoteControlState,
} from '../../types/remote-control';
import heroArtDarkUrl from './assets/remote-hero.webp';
import heroArtLightUrl from './assets/remote-hero-light.webp';
import popHeroArtDarkUrl from './assets/pop-remote-hero-dark.webp';
import popHeroArtLightUrl from './assets/pop-remote-hero-light.webp';
import { DEFAULT_MOBILE_DEVICE_ART, POP_DEFAULT_MOBILE_DEVICE_ART, resolveDeviceVisual } from './device-icons';
import { buildQrSvgPath } from './qr-svg';
import './styles/mobile-canvas.css';

type AccessPresetId = 'readonly' | 'standard' | 'full';

const ACCESS_MODES: Array<{
  id: AccessPresetId;
  label: string;
  hint: string;
  scopes: RemoteControlScope[];
}> = [
  { id: 'readonly', label: '仅监看', hint: '只读查看流式输出与任务进度', scopes: ['read'] },
  { id: 'standard', label: '日常对话', hint: '查看进度、发送消息与中断运行', scopes: ['read', 'write'] },
  { id: 'full', label: '完整协作', hint: '支持切换模型、新建会话与防休眠控制', scopes: ['read', 'write', 'control'] },
];

function getDevicePreset(scopes: RemoteControlScope[]): AccessPresetId {
  if (scopes.includes('control')) return 'full';
  if (scopes.includes('write')) return 'standard';
  return 'readonly';
}

const PAIRING_TTL_SEC = 300;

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
      aria-label="Pi Studio 一次性配对二维码"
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
  const visualStyle = useVisualStyle();
  const activeHeroDarkUrl = visualStyle === 'pop3d' ? popHeroArtDarkUrl : heroArtDarkUrl;
  const activeHeroLightUrl = visualStyle === 'pop3d' ? popHeroArtLightUrl : heroArtLightUrl;
  const activeDefaultDeviceArt = visualStyle === 'pop3d' ? POP_DEFAULT_MOBILE_DEVICE_ART : DEFAULT_MOBILE_DEVICE_ART;

  const [state, setState] = useState<RemoteControlState | null>(null);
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
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const permMenuRef = useRef<HTMLDivElement | null>(null);
  const [pairing, setPairing] = useState<RemoteControlPairingStartResult | null>(null);
  const [startingPair, setStartingPair] = useState(false);
  const [pairSecondsLeft, setPairSecondsLeft] = useState(0);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedFp, setCopiedFp] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState('');

  const loadAll = useCallback(async () => {
    if (!window.piApi?.remoteControlState) return;
    try {
      const [nextState, nextDevices] = await Promise.all([
        window.piApi.remoteControlState(),
        window.piApi.remoteControlListDevices(),
      ]);
      setState(nextState);
      setDevices(nextDevices);
      setSetupRelay((cur) => cur || nextState.config.relayOrigin || '');
      setSetupAppOrigin((cur) => cur || nextState.config.appOrigin || '');
      setSetupHostName((cur) => cur || nextState.config.hostName || '');
      setSetupKeepAwake(Boolean(nextState.config.autoKeepAwake));
    } catch (err) {
      toast.error(err);
    }
  }, [toast]);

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

  useEffect(() => {
    if (!permMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (permMenuRef.current && !permMenuRef.current.contains(ev.target as Node)) {
        setPermMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [permMenuOpen]);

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
  const ttlRatio = pairing ? Math.max(0, Math.min(100, (pairSecondsLeft / PAIRING_TTL_SEC) * 100)) : 0;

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
          {view === 'pairing' ? (
            /* FLAGSHIP WEB3 SINGLE-CANVAS STAGE (DUAL DARK/LIGHT 3D ARTWORK) */
            <div className={`rc-web3-canvas ${pairing ? 'is-qr-active' : ''} ${needsSetup ? 'is-setup-active' : ''}`}>
              {(pairing || needsSetup) && (
                <div className="rc-web3-backdrop" aria-hidden="true">
                  <img src={activeHeroDarkUrl} alt="" className="rc-web3-hero-img is-dark-art" decoding="async" />
                  <img src={activeHeroLightUrl} alt="" className="rc-web3-hero-img is-light-art" decoding="async" />
                  <div className="rc-web3-vignette" />
                </div>
              )}

              {pairing && (
                <div className="rc-pass-ttl-track" aria-hidden="true">
                  <div className="rc-pass-ttl-fill" style={{ width: `${ttlRatio}%` }} />
                </div>
              )}

              <div className="rc-web3-content">
                {/* Quiet Edge-to-Edge Editorial Top Corners */}
                {!needsSetup && (
                  <header className="rc-web3-topmeta">
                    <button
                      type="button"
                      className="rc-meta-link"
                      title="前往设置修改中继通道与主机名称"
                      onClick={() => onOpenMobileSettings?.()}
                    >
                      <span className={`rc-web3-pill-dot ${relayReady ? 'is-ok' : ''}`} />
                      <span>{hostName}</span>
                      <span className="rc-pill-divider" aria-hidden="true" />
                      <span className="rc-meta-muted">{state?.config.relayOrigin.replace(/^https?:\/\//, '')}</span>
                    </button>
                    <span className="rc-meta-badge">
                      <Lock aria-hidden="true" />
                      <span>Noise E2EE · 零明文</span>
                    </span>
                  </header>
                )}

                {needsSetup ? (
                  /* PRE-PAIRING SETUP ONBOARDING */
                  <section className="rc-web3-hero rc-web3-hero-elevated">
                    <span className="rc-web3-pill">
                      <span className="rc-web3-pill-dot" />
                      <span>初次配置</span>
                    </span>
                    <h1 className="rc-web3-title">连接私有加密中继</h1>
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
                  /* UNIFIED CENTERED COMPOSITION: 3D SCULPTURE + INVERTED-PYRAMID HEADLINE & CTA */
                  <section className="rc-web3-hero rc-web3-hero-landing">
                    <div className="rc-sculpture-stage" aria-hidden="true">
                      <img src={activeHeroDarkUrl} alt="" className="rc-sculpture-img is-dark-art" decoding="async" />
                      <img src={activeHeroLightUrl} alt="" className="rc-sculpture-img is-light-art" decoding="async" />
                    </div>

                    <div className="rc-hero-copy">
                      <h1 className="rc-web3-title">随时随地，掌控你的桌面工作区</h1>
                      <p className="rc-web3-sub">端到端加密直连本机，离开工位也能跟进对话与审批</p>
                    </div>

                    <div className="rc-web3-cta-row">
                      <button
                        type="button"
                        className="rc-web3-cta-primary"
                        disabled={startingPair}
                        onClick={() => {
                          setPermMenuOpen(false);
                          void handleIssuePass();
                        }}
                      >
                        <QrCode aria-hidden="true" />
                        <span>{startingPair ? '正在签发…' : '签发配对码'}</span>
                        <ArrowRight aria-hidden="true" />
                      </button>

                      {/* Inline Permission Trigger + Floating Popover (Zero extra vertical floor) */}
                      <div className="rc-perm-anchor" ref={permMenuRef}>
                        <button
                          type="button"
                          className={`rc-perm-trigger ${permMenuOpen ? 'is-open' : ''}`}
                          aria-expanded={permMenuOpen}
                          title="配置本次配对授予的初始权限"
                          onClick={() => setPermMenuOpen((v) => !v)}
                        >
                          <span>{activeModeObj.label}</span>
                          {allowApprove && <span className="rc-perm-dot" title="含远程审批" />}
                          <ChevronDown aria-hidden="true" />
                        </button>

                        {permMenuOpen && (
                          <div className="rc-perm-popover" role="dialog" aria-label="配对初始权限">
                            <div className="rc-perm-pop-head">初始权限</div>
                            <div className="rc-perm-pop-list">
                              {ACCESS_MODES.map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  className={`rc-perm-option ${mode === m.id ? 'is-active' : ''}`}
                                  onClick={() => setMode(m.id)}
                                >
                                  <div>
                                    <strong>{m.label}</strong>
                                    <span>{m.hint}</span>
                                  </div>
                                  {mode === m.id && <Check aria-hidden="true" />}
                                </button>
                              ))}
                            </div>
                            <div className="rc-perm-pop-approve">
                              <div>
                                <strong>远程审批</strong>
                                <span>仅限低风险操作，高危命令永远本机确认</span>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={allowApprove}
                                className={`rc-pill-switch ${allowApprove ? 'is-on' : ''}`}
                                onClick={() => setAllowApprove((v) => !v)}
                              >
                                <span className="rc-pill-switch-thumb" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                  </section>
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
                            <span>一次性通行证</span>
                          </span>
                          <span className="rc-ttl-clock">
                            {Math.floor(pairSecondsLeft / 60)}:
                            {String(pairSecondsLeft % 60).padStart(2, '0')}
                          </span>
                        </div>

                        <h2>手机扫码配对</h2>
                        <p className="rc-qr-caption">
                          系统相机扫码（避开微信），核对底部指纹后在本机放行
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

                {/* Whisper-Thin Edge-to-Edge Hairline Footer (No heavy floating card) */}
                <footer className="rc-web3-footbar">
                  <button
                    type="button"
                    className="rc-foot-item is-clickable"
                    title="点击复制本机 X25519 身份指纹"
                    onClick={handleCopyFp}
                  >
                    <ShieldCheck aria-hidden="true" />
                    <span className="rc-foot-k">{copiedFp ? '已复制' : '指纹'}</span>
                    <code className="rc-foot-mono">
                      {fpGroups.length >= 6 ? fpGroups.join(' · ') : '待生成'}
                    </code>
                  </button>

                  <button
                    type="button"
                    className="rc-foot-item is-clickable"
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
                </footer>
              </div>
            </div>
          ) : (
            /* ARCHITECTURAL FULL-WIDTH PAIRED DEVICES WORKSPACE */
            <div className="rc-devices-full">
              <div className="rc-devices-ambient" aria-hidden="true">
                <img src={activeHeroDarkUrl} alt="" className="rc-devices-ambient-img is-dark-art" decoding="async" />
                <img src={activeHeroLightUrl} alt="" className="rc-devices-ambient-img is-light-art" decoding="async" />
              </div>

              <div className="rc-devices-shell">
                <header className="rc-devices-hero">
                  <div className="rc-devices-hero-left">
                    <div className="rc-devices-title-row">
                      <h1>已配对设备</h1>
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
                  <section className="rc-devices-empty">
                    <div className="rc-empty-ring rc-empty-ring-3d">
                      <img src={activeDefaultDeviceArt.darkSrc} alt="" className="rc-empty-art-3d is-dark-art" decoding="async" />
                      <img src={activeDefaultDeviceArt.lightSrc} alt="" className="rc-empty-art-3d is-light-art" decoding="async" />
                    </div>
                    <h2>还没有配对设备</h2>
                    <p>配对后，可在这里查看设备的连接状态和访问权限。</p>
                    <button
                      type="button"
                      className="rc-web3-cta-primary rc-cta-compact"
                      onClick={() => onSelectView?.('pairing')}
                    >
                      <span>前往手机配对</span>
                      <ArrowRight aria-hidden="true" />
                    </button>
                  </section>
                ) : (
                  <section className="rc-fleet-surface" aria-label="设备列表">
                    {devices.map((dev) => {
                      const isOnline = Boolean(dev.online);
                      const pendingFirst = dev.status === 'pending_first_connect';
                      const preset = getDevicePreset(dev.scopes);
                      const hasApprove = dev.scopes.includes('approve');
                      const visual = resolveDeviceVisual(dev.platform, dev.name, visualStyle);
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

                <footer className="rc-devices-foot">
                  <span>权限调整与撤销即时生效，被撤销设备立即断开端到端加密路由</span>
                  {onOpenMobileSettings && (
                    <button
                      type="button"
                      className="rc-foot-link"
                      onClick={() => onOpenMobileSettings()}
                    >
                      <span>前往设置 → 移动端</span>
                      <ArrowRight aria-hidden="true" />
                    </button>
                  )}
                </footer>
              </div>
            </div>
          )}
        </div>
      </main>
    </>
  );
}
