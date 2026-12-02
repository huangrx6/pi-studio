import { useEffect, useState } from 'react';
import {
  CheckCircle2, Lock, RefreshCw, ShieldAlert, ShieldCheck, X, XCircle,
} from 'lucide-react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import type { RemoteControlAuditEntry, RemoteControlState } from '../../types/remote-control';

interface RemoteSettingsDrawerProps {
  open: boolean;
  state: RemoteControlState | null;
  deviceCount: number;
  onClose: () => void;
  onStateUpdated: (next: RemoteControlState) => void;
  onDevicesChanged: () => Promise<void>;
}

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

function formatAuditTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function RemoteSettingsDrawer({
  open,
  state,
  deviceCount,
  onClose,
  onStateUpdated,
  onDevicesChanged,
}: RemoteSettingsDrawerProps) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const [relayOrigin, setRelayOrigin] = useState('');
  const [appOrigin, setAppOrigin] = useState('');
  const [hostName, setHostName] = useState('');
  const [autoKeepAwake, setAutoKeepAwake] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [audit, setAudit] = useState<RemoteControlAuditEntry[]>([]);
  const [confirmAction, setConfirmAction] = useState<'none' | 'revokeAll' | 'reset'>('none');

  useEffect(() => {
    if (!open) return;
    if (state) {
      setRelayOrigin(state.config.relayOrigin || '');
      setAppOrigin(state.config.appOrigin || '');
      setHostName(state.config.hostName || '');
      setAutoKeepAwake(Boolean(state.config.autoKeepAwake));
    }
    setTestResult(null);
    setConfirmAction('none');
    void window.piApi.remoteControlListAudit({ limit: 30 }).then(setAudit).catch(() => {});
  }, [open, state]);

  if (!open) return null;

  const enabled = Boolean(state?.config.enabled);
  const dirty = Boolean(state) && (
    relayOrigin.trim() !== (state?.config.relayOrigin || '').trim()
    || appOrigin.trim() !== (state?.config.appOrigin || '').trim()
    || hostName.trim() !== (state?.config.hostName || '').trim()
  );

  async function confirmDiscardChanges(): Promise<boolean> {
    if (!dirty) return true;
    return confirmation.confirm({
      title: '放弃对「连接与安全设置」的修改？',
      description: '关闭后，当前尚未保存的连接地址与名称更改将会丢失。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃修改',
      tone: 'danger',
      kind: 'discard',
    });
  }

  async function handleSaveForm() {
    if (saving || !dirty) return;
    const ok = await confirmation.confirm({
      title: '确认保存连接与安全设置？',
      description: '确认后将更新中继地址、手机端访问域名与本机显示名称。',
      cancelLabel: '返回修改',
      confirmLabel: '确认保存',
      kind: 'save',
    });
    if (!ok) return;
    await save({});
  }

  async function handleRevertForm() {
    if (!dirty || !state) return;
    const ok = await confirmDiscardChanges();
    if (!ok) return;
    setRelayOrigin(state.config.relayOrigin || '');
    setAppOrigin(state.config.appOrigin || '');
    setHostName(state.config.hostName || '');
    setTestResult(null);
  }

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
      onStateUpdated(next);
      toast.success('连接设置已保存');
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  }

  async function handleTestRelay() {
    const target = relayOrigin.trim();
    if (!target) {
      toast.error('请先填写中继地址');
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
      await onDevicesChanged();
      void window.piApi.remoteControlListAudit({ limit: 30 }).then(setAudit).catch(() => {});
      toast.success('已吊销全部设备');
    } catch (err) {
      toast.error(err);
    }
  }

  async function handleResetIdentity() {
    try {
      await window.piApi.remoteControlResetHostIdentity();
      setConfirmAction('none');
      await onDevicesChanged();
      void window.piApi.remoteControlListAudit({ limit: 30 }).then(setAudit).catch(() => {});
      toast.success('已重置主机身份密钥');
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <>
    <SideDrawer label="连接与安全设置" size="md" onClose={onClose} beforeClose={confirmDiscardChanges}>
      {({ requestClose }) => (
        <div className="rc-drawer-shell">
          <header className="rc-drawer-head">
            <div>
              <h2>连接与安全设置</h2>
              <p>Noise 端到端加密通道，中继服务器仅盲转发密文</p>
            </div>
            <button type="button" className="icon-button" aria-label="关闭设置" onClick={() => requestClose()}>
              <X aria-hidden="true" />
            </button>
          </header>

          <div className="rc-drawer-scroll">
            <section className="rc-drawer-section">
              <div className="rc-toggle-row">
                <div>
                  <strong>启用手机远程控制</strong>
                  <span>关闭后立即断开所有已配对设备的加密路由</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  className={`rc-pill-switch ${enabled ? 'is-on' : ''}`}
                  disabled={saving}
                  onClick={() => void save({ enabled: !enabled })}
                >
                  <span className="rc-pill-switch-thumb" />
                </button>
              </div>

              <div className="rc-toggle-row">
                <div>
                  <strong>在线时自动防休眠</strong>
                  <span>有已配对手机保持连接时，阻止这台电脑进入睡眠</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoKeepAwake}
                  className={`rc-pill-switch ${autoKeepAwake ? 'is-on' : ''}`}
                  disabled={saving}
                  onClick={() => {
                    const next = !autoKeepAwake;
                    setAutoKeepAwake(next);
                    void save({ autoKeepAwake: next });
                  }}
                >
                  <span className="rc-pill-switch-thumb" />
                </button>
              </div>
            </section>

            <section className="rc-drawer-section">
              <h3>中继与主机标识</h3>
              <label className="rc-drawer-field">
                <span>中继服务器（pi-relay）</span>
                <div className="rc-field-inline">
                  <input
                    type="url"
                    placeholder="https://relay.example.cn"
                    value={relayOrigin}
                    onChange={(e) => setRelayOrigin(e.target.value)}
                  />
                  <button
                    type="button"
                    className="rc-btn-subtle"
                    disabled={testing}
                    onClick={() => void handleTestRelay()}
                  >
                    {testing ? <RefreshCw className="rc-spin" aria-hidden="true" /> : '测速'}
                  </button>
                </div>
                {testResult && (
                  <div className={`rc-field-feedback ${testResult.ok ? 'is-ok' : 'is-err'}`}>
                    {testResult.ok ? <CheckCircle2 aria-hidden="true" /> : <XCircle aria-hidden="true" />}
                    <span>{testResult.text}</span>
                  </div>
                )}
              </label>

              <label className="rc-drawer-field">
                <span>手机端访问域名（可选，原生 App 可留空）</span>
                <input
                  type="url"
                  placeholder="留空生成原生 App 扫码链接，网页端填 https://..."
                  value={appOrigin}
                  onChange={(e) => setAppOrigin(e.target.value)}
                />
              </label>

              <label className="rc-drawer-field">
                <span>本机显示名称</span>
                <input
                  type="text"
                  placeholder="MacBook Pro"
                  value={hostName}
                  maxLength={32}
                  onChange={(e) => setHostName(e.target.value)}
                />
              </label>

              <div className="rc-drawer-save-row">
                {state?.hostFingerprint ? (
                  <div className="rc-fp-chip" title="本机 X25519 静态公钥指纹">
                    <ShieldCheck aria-hidden="true" />
                    <code>{state.hostFingerprint}</code>
                  </div>
                ) : (
                  <span className="rc-muted-note">启用后自动生成主机指纹</span>
                )}
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  {dirty && (
                    <button
                      type="button"
                      className="rc-btn-subtle"
                      disabled={saving}
                      onClick={() => void handleRevertForm()}
                    >
                      取消修改
                    </button>
                  )}
                  <button
                    type="button"
                    className="mobile-action-primary"
                    disabled={saving || !dirty}
                    onClick={() => void handleSaveForm()}
                  >
                    {saving ? '保存中…' : '保存更改'}
                  </button>
                </div>
              </div>
            </section>

            <section className="rc-drawer-section">
              <div className="rc-section-head">
                <h3>安全审计记录</h3>
                <span className="rc-muted-note">
                  <Lock aria-hidden="true" /> 零明文 · 零令牌
                </span>
              </div>
              {audit.length === 0 ? (
                <p className="rc-muted-note">暂无安全审计事件</p>
              ) : (
                <div className="rc-audit-timeline">
                  {audit.slice(0, 14).map((entry) => (
                    <div key={entry.id} className="rc-audit-item">
                      <span className="rc-audit-dot" />
                      <div className="rc-audit-content">
                        <strong>{AUDIT_LABELS[entry.event] || entry.event}</strong>
                        <span>
                          {formatAuditTime(entry.ts)}
                          {entry.deviceId ? ` · 设备 ${entry.deviceId.slice(0, 8)}` : ''}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rc-drawer-section rc-drawer-danger-zone">
              <h3>高危维护</h3>
              {confirmAction === 'none' ? (
                <div className="rc-danger-actions">
                  {deviceCount > 0 && (
                    <button
                      type="button"
                      className="rc-btn-danger-ghost"
                      onClick={() => setConfirmAction('revokeAll')}
                    >
                      断开并撤销全部设备（{deviceCount}）
                    </button>
                  )}
                  <button
                    type="button"
                    className="rc-btn-danger-ghost"
                    onClick={() => setConfirmAction('reset')}
                  >
                    <ShieldAlert aria-hidden="true" />
                    重置本机身份密钥
                  </button>
                </div>
              ) : (
                <div className="rc-confirm-strip">
                  <p>
                    {confirmAction === 'revokeAll'
                      ? '确认撤销全部已配对设备？撤销后所有手机将立即断线。'
                      : '重置后将撤销全部设备并生成全新主机密钥指纹，所有手机均需重新扫码配对。'}
                  </p>
                  <div className="rc-confirm-strip-actions">
                    <button type="button" className="rc-btn-subtle" onClick={() => setConfirmAction('none')}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="rc-btn-danger-solid"
                      onClick={() =>
                        void (confirmAction === 'revokeAll' ? handleRevokeAll() : handleResetIdentity())
                      }
                    >
                      确认执行
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </SideDrawer>
    {confirmation.dialog}
    </>
  );
}
