import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2, ChevronLeft, ChevronRight, Lock, MonitorSmartphone, QrCode, RefreshCw, ShieldAlert, ShieldCheck, XCircle,
} from 'lucide-react';
import type { MobileView } from '../../shell/layout/app-shell-config';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import type {
  RemoteControlAuditEntry,
  RemoteControlDevice,
  RemoteControlState,
} from '../../types/remote-control';
import './styles/mobile-settings.css';

const SIDEBAR_PINS_KEY = 'pi-studio:sidebar-pinned-sections';
const SIDEBAR_PINS_EVENT = 'pi-studio:sidebar-pins-changed';
const AUDIT_PAGE_SIZE = 6;

const AUDIT_LABELS: Record<string, string> = {
  'pairing.started': '发起设备配对',
  'pairing.accepted': '允许新设备配对',
  'pairing.rejected': '拒绝设备配对',
  'pairing.cancelled': '取消设备配对',
  'pairing.expired': '配对码已过期',
  'pairing.peer_disconnected': '配对中途断开',
  'device.connected': '设备建立加密连接',
  'device.updated': '更新设备权限',
  'device.revoked': '撤销设备授权',
  'device.revoke_self': '设备主动解绑',
  'host.identity_reset': '重置主机身份密钥',
  'conversation.remote_submit': '远程发送对话消息',
  'permission.remote_resolved': '远程完成权限审批',
  'permission.remote_rejected': '拒绝越权远程审批',
  'rpc.scope_denied': '拦截权限不足请求',
  'rpc.forbidden': '拦截禁止远程能力',
};

function readMobilePinned(): boolean {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SIDEBAR_PINS_KEY) || '[]');
    return Array.isArray(raw) && raw.includes('mobile');
  } catch {
    return false;
  }
}

function writeMobilePinned(pinned: boolean) {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SIDEBAR_PINS_KEY) || '[]');
    const list = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
    const next = pinned
      ? (list.includes('mobile') ? list : [...list, 'mobile'])
      : list.filter((item) => item !== 'mobile');
    localStorage.setItem(SIDEBAR_PINS_KEY, JSON.stringify(next));
    window.dispatchEvent(new Event(SIDEBAR_PINS_EVENT));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function formatAuditTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function MobileSettings({
  onOpenMobileView,
}: {
  onOpenMobileView?: (view: MobileView) => void;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const [state, setState] = useState<RemoteControlState | null>(null);
  const [devices, setDevices] = useState<RemoteControlDevice[]>([]);
  const [audit, setAudit] = useState<RemoteControlAuditEntry[]>([]);
  const [auditPage, setAuditPage] = useState(1);
  const [pinnedInSidebar, setPinnedInSidebar] = useState(readMobilePinned);

  const [relayOrigin, setRelayOrigin] = useState('');
  const [appOrigin, setAppOrigin] = useState('');
  const [hostName, setHostName] = useState('');
  const [autoKeepAwake, setAutoKeepAwake] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmAction, setConfirmAction] = useState<'none' | 'revokeAll' | 'reset'>('none');

  const loadAll = useCallback(async (syncForm = false) => {
    try {
      const [nextState, nextDevices, nextAudit] = await Promise.all([
        window.piApi.remoteControlState(),
        window.piApi.remoteControlListDevices(),
        window.piApi.remoteControlListAudit({ limit: 100 }),
      ]);
      setState(nextState);
      setDevices(nextDevices);
      setAudit(nextAudit);
      if (syncForm) {
        setRelayOrigin(nextState.config.relayOrigin || '');
        setAppOrigin(nextState.config.appOrigin || '');
        setHostName(nextState.config.hostName || '');
        setAutoKeepAwake(Boolean(nextState.config.autoKeepAwake));
      }
    } catch {
      // ignore transient startup errors
    }
  }, []);

  useEffect(() => {
    void loadAll(true);
    const unsub = window.piApi.onRemoteControlEvent?.(() => {
      void loadAll(false);
    });
    const onPinsChanged = () => setPinnedInSidebar(readMobilePinned());
    window.addEventListener(SIDEBAR_PINS_EVENT, onPinsChanged);
    return () => {
      unsub?.();
      window.removeEventListener(SIDEBAR_PINS_EVENT, onPinsChanged);
    };
  }, [loadAll]);

  const enabled = Boolean(state?.config.enabled);
  const onlineCount = state?.onlineDeviceCount || 0;
  const auditTotalPages = Math.max(1, Math.ceil(audit.length / AUDIT_PAGE_SIZE));
  const safeAuditPage = Math.min(auditPage, auditTotalPages);
  const auditPageItems = audit.slice((safeAuditPage - 1) * AUDIT_PAGE_SIZE, safeAuditPage * AUDIT_PAGE_SIZE);
  const dirty = Boolean(state) && (
    relayOrigin.trim() !== (state?.config.relayOrigin || '').trim()
    || appOrigin.trim() !== (state?.config.appOrigin || '').trim()
    || hostName.trim() !== (state?.config.hostName || '').trim()
  );

  async function save(patch: Partial<{
    enabled: boolean;
    relayOrigin: string;
    appOrigin: string;
    hostName: string;
    autoKeepAwake: boolean;
  }>) {
    setSaving(true);
    try {
      const next = await window.piApi.remoteControlSetConfig({
        enabled: patch.enabled !== undefined ? patch.enabled : enabled,
        relayOrigin: (patch.relayOrigin !== undefined ? patch.relayOrigin : relayOrigin).trim(),
        appOrigin: (patch.appOrigin !== undefined ? patch.appOrigin : appOrigin).trim(),
        hostName: (patch.hostName !== undefined ? patch.hostName : hostName).trim(),
        autoKeepAwake: patch.autoKeepAwake !== undefined ? patch.autoKeepAwake : autoKeepAwake,
      });
      setState(next);
      setRelayOrigin(next.config.relayOrigin || '');
      setAppOrigin(next.config.appOrigin || '');
      setHostName(next.config.hostName || '');
      setAutoKeepAwake(Boolean(next.config.autoKeepAwake));
      toast.success('移动端设置已保存');
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveForm() {
    if (saving || !dirty) return;
    const ok = await confirmation.confirm({
      title: '确认保存连接与主机设置？',
      description: '确认后将更新中继地址、手机端访问域名与本机显示名称。',
      cancelLabel: '返回修改',
      confirmLabel: '确认保存',
      kind: 'save',
    });
    if (!ok) return;
    await save({});
  }

  function handleRevertForm() {
    if (!dirty || !state) return;
    setRelayOrigin(state.config.relayOrigin || '');
    setAppOrigin(state.config.appOrigin || '');
    setHostName(state.config.hostName || '');
    setTestResult(null);
  }

  async function handleTestRelay() {
    const target = relayOrigin.trim();
    if (!target) {
      toast.error('请先填写中继服务器地址');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.piApi.remoteControlTestRelay(target);
      setTestResult(
        res.ok
          ? { ok: true, text: `连通正常 · ${res.rttMs} ms` }
          : { ok: false, text: `返回状态码 ${res.status}` }
      );
    } catch (err) {
      const message = errorText(err);
      setTestResult({ ok: false, text: message });
      toast.error(message);
    } finally {
      setTesting(false);
    }
  }

  async function handleRevokeAll() {
    try {
      await window.piApi.remoteControlRevokeAll();
      setConfirmAction('none');
      await loadAll(false);
      toast.success('已吊销全部设备');
    } catch (err) {
      toast.error(err);
    }
  }

  async function handleResetIdentity() {
    try {
      await window.piApi.remoteControlResetHostIdentity();
      setConfirmAction('none');
      await loadAll(false);
      toast.success('已重置主机身份密钥');
    } catch (err) {
      toast.error(err);
    }
  }

  const statusSummary = !enabled
    ? '未启用'
    : state?.status === 'error'
      ? '连接异常'
      : state?.status === 'connecting' || state?.status === 'degraded'
        ? '重连中'
        : onlineCount > 0
          ? `在线 · ${onlineCount} 台设备连接中`
          : `待机就绪 · 已配对 ${devices.length} 台`;

  return (
    <div className="settings-preference-page mobile-settings-page">
      <SettingsPageHeader
        title="移动端"
        iconPosition="end"
        iconName="mobile"
        meta="通过 Noise 端到端加密在手机上实时查看与操控本机智能体，中继服务器仅盲转发密文。"
      />

      <div className="settings-preference-groups">
        <PreferenceGroup title="连接与入口" summary={statusSummary} defaultOpen>
          <PreferenceRow
            title="启用手机远程控制"
            description="关闭后立即断开所有已配对设备的加密路由。"
            control={(
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label="启用手机远程控制"
                className={`switch ${enabled ? 'is-on' : ''}`}
                disabled={saving}
                onClick={() => void save({ enabled: !enabled })}
              >
                <span />
              </button>
            )}
          />

          <PreferenceRow
            title="在侧边栏固定手机端入口"
            description="固定后可直接从左侧导航栏进入扫码配对与设备列表，关闭后仍可在「更多」中找到。"
            control={(
              <button
                type="button"
                role="switch"
                aria-checked={pinnedInSidebar}
                aria-label="在侧边栏固定手机端入口"
                className={`switch ${pinnedInSidebar ? 'is-on' : ''}`}
                onClick={() => {
                  const next = !pinnedInSidebar;
                  setPinnedInSidebar(next);
                  writeMobilePinned(next);
                }}
              >
                <span />
              </button>
            )}
          />

          <PreferenceRow
            title="在线时自动防休眠"
            description="有已配对手机保持连接时，阻止这台电脑进入睡眠。"
            control={(
              <button
                type="button"
                role="switch"
                aria-checked={autoKeepAwake}
                aria-label="在线时自动防休眠"
                className={`switch ${autoKeepAwake ? 'is-on' : ''}`}
                disabled={saving}
                onClick={() => {
                  const next = !autoKeepAwake;
                  setAutoKeepAwake(next);
                  void save({ autoKeepAwake: next });
                }}
              >
                <span />
              </button>
            )}
          />

          {onOpenMobileView && (
            <PreferenceRow
              title="配对与设备管理"
              description={devices.length > 0 ? `当前已配对 ${devices.length} 台设备，其中 ${onlineCount} 台在线。` : '尚未配对随身设备，前往签发一次性配对二维码。'}
              control={(
                <div className="mobile-settings-quick-actions">
                  <button
                    type="button"
                    className="settings-outline"
                    onClick={() => onOpenMobileView('pairing')}
                  >
                    <QrCode aria-hidden="true" />
                    <span>手机配对</span>
                  </button>
                  <button
                    type="button"
                    className="settings-outline"
                    onClick={() => onOpenMobileView('devices')}
                  >
                    <MonitorSmartphone aria-hidden="true" />
                    <span>已配对设备 ({devices.length})</span>
                  </button>
                </div>
              )}
            />
          )}
        </PreferenceGroup>

        <PreferenceGroup
          title="中继与主机标识"
          description="配置私有加密中继地址与本机在手机端展示的名称。"
          defaultOpen
        >
          <div className="mobile-settings-form">
            <label className="mobile-settings-field">
              <span>中继服务器（pi-relay）</span>
              <div className="mobile-settings-inline">
                <input
                  type="url"
                  placeholder="http://公网IP:8787 或 https://relay.example.cn"
                  value={relayOrigin}
                  onChange={(e) => setRelayOrigin(e.target.value)}
                />
                <button
                  type="button"
                  className="settings-outline"
                  disabled={testing}
                  onClick={() => void handleTestRelay()}
                >
                  {testing ? <RefreshCw className="mobile-settings-spin" aria-hidden="true" /> : '测速'}
                </button>
              </div>
              {testResult && (
                <div className={`mobile-settings-feedback ${testResult.ok ? 'is-ok' : 'is-err'}`}>
                  {testResult.ok ? <CheckCircle2 aria-hidden="true" /> : <XCircle aria-hidden="true" />}
                  <span>{testResult.text}</span>
                </div>
              )}
            </label>

            <label className="mobile-settings-field">
              <span>手机端访问域名（可选，原生 App 可留空）</span>
              <input
                type="url"
                placeholder="留空生成原生 App 扫码链接，网页端 PWA 填 https://..."
                value={appOrigin}
                onChange={(e) => setAppOrigin(e.target.value)}
              />
            </label>

            <label className="mobile-settings-field">
              <span>本机显示名称</span>
              <input
                type="text"
                placeholder="MacBook Pro"
                value={hostName}
                maxLength={32}
                onChange={(e) => setHostName(e.target.value)}
              />
            </label>

            <div className="mobile-settings-save-row">
              {state?.hostFingerprint ? (
                <div className="mobile-settings-fp-chip" title="本机 X25519 静态公钥指纹">
                  <ShieldCheck aria-hidden="true" />
                  <code>{state.hostFingerprint}</code>
                </div>
              ) : (
                <span className="mobile-settings-muted">启用后自动生成主机指纹</span>
              )}
              <div className="mobile-settings-save-actions">
                {dirty && (
                  <button
                    type="button"
                    className="settings-outline"
                    disabled={saving}
                    onClick={handleRevertForm}
                  >
                    取消修改
                  </button>
                )}
                <button
                  type="button"
                  className="settings-save"
                  disabled={saving || !dirty}
                  onClick={() => void handleSaveForm()}
                >
                  {saving ? '保存中…' : '保存更改'}
                </button>
              </div>
            </div>
          </div>
        </PreferenceGroup>

        <PreferenceGroup
          title="安全审计记录"
          description="仅记录连接与授权事件摘要，零消息明文、零令牌。"
          actions={(
            <span className="mobile-settings-e2ee-note">
              <Lock aria-hidden="true" /> 零明文 · 零令牌
            </span>
          )}
        >
          {audit.length === 0 ? (
            <p className="mobile-settings-empty">暂无安全审计事件</p>
          ) : (
            <>
              <div className="mobile-settings-audit-list">
                {auditPageItems.map((entry) => (
                  <div key={entry.id} className="mobile-settings-audit-item">
                    <span className="mobile-settings-audit-dot" />
                    <strong className="mobile-settings-audit-title">
                      {AUDIT_LABELS[entry.event] || entry.event}
                    </strong>
                    <span className="mobile-settings-audit-meta">
                      {entry.deviceId ? `设备 ${entry.deviceId.slice(0, 8)} · ` : ''}
                      {formatAuditTime(entry.ts)}
                    </span>
                  </div>
                ))}
              </div>
              {auditTotalPages > 1 && (
                <div className="mobile-settings-audit-pager">
                  <span className="mobile-settings-muted">
                    共 {audit.length} 条 · 第 {safeAuditPage} / {auditTotalPages} 页
                  </span>
                  <div className="mobile-settings-pager-btns">
                    <button
                      type="button"
                      className="settings-outline mobile-settings-page-btn"
                      disabled={safeAuditPage <= 1}
                      aria-label="上一页"
                      onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft aria-hidden="true" />
                      <span>上一页</span>
                    </button>
                    <button
                      type="button"
                      className="settings-outline mobile-settings-page-btn"
                      disabled={safeAuditPage >= auditTotalPages}
                      aria-label="下一页"
                      onClick={() => setAuditPage((p) => Math.min(auditTotalPages, p + 1))}
                    >
                      <span>下一页</span>
                      <ChevronRight aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </PreferenceGroup>

        <PreferenceGroup title="高危维护" description="撤销授权或轮换密钥将立即断开现有远程连接。">
          <div className="mobile-settings-danger-box">
            {confirmAction === 'none' ? (
              <div className="mobile-settings-danger-actions">
                {devices.length > 0 && (
                  <button
                    type="button"
                    className="mobile-settings-danger-btn"
                    onClick={() => setConfirmAction('revokeAll')}
                  >
                    断开并撤销全部设备（{devices.length}）
                  </button>
                )}
                <button
                  type="button"
                  className="mobile-settings-danger-btn"
                  onClick={() => setConfirmAction('reset')}
                >
                  <ShieldAlert aria-hidden="true" />
                  <span>重置本机身份密钥</span>
                </button>
              </div>
            ) : (
              <div className="mobile-settings-confirm-strip">
                <p>
                  {confirmAction === 'revokeAll'
                    ? '确认撤销全部已配对设备？撤销后所有手机将立即断线。'
                    : '重置后将撤销全部设备并生成全新主机密钥指纹，所有手机均需重新扫码配对。'}
                </p>
                <div className="mobile-settings-confirm-actions">
                  <button
                    type="button"
                    className="settings-outline"
                    onClick={() => setConfirmAction('none')}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="mobile-settings-danger-solid"
                    onClick={() => void (confirmAction === 'revokeAll' ? handleRevokeAll() : handleResetIdentity())}
                  >
                    确认执行
                  </button>
                </div>
              </div>
            )}
          </div>
        </PreferenceGroup>
      </div>

      {confirmation.dialog}
    </div>
  );
}
