import { useEffect, useState } from 'react';
import { ShieldCheck, Smartphone, X } from 'lucide-react';
import type { RemoteControlPushEvent } from '../../types/remote-control';

type PendingConfirm = Extract<RemoteControlPushEvent, { type: 'pairing.confirmation_required' }>;

/**
 * Global mandatory human-confirmation modal for incoming Remote Control pairing requests.
 * Mounted at the app root so pairing confirmation works regardless of which view is open.
 */
export function RemotePairingConfirmModal() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(60);
  const [busyAction, setBusyAction] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!window.piApi?.onRemoteControlEvent) return;
    return window.piApi.onRemoteControlEvent((evt) => {
      if (evt.type === 'pairing.confirmation_required') {
        setError('');
        setBusyAction(null);
        setPending(evt);
        setSecondsLeft(Math.max(1, Math.ceil((evt.expiresAt - Date.now()) / 1000)));
      } else if (evt.type === 'pairing.ended') {
        setPending((cur) => (cur && cur.pairingId === evt.pairingId ? null : cur));
      } else if (evt.type === 'device.paired') {
        setPending(null);
      }
    });
  }, []);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((pending.expiresAt - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left <= 0) setPending(null);
    }, 500);
    return () => window.clearInterval(timer);
  }, [pending]);

  if (!pending) return null;

  const busy = busyAction !== null;

  async function decide(decision: 'allow' | 'deny') {
    if (!pending || busy) return;
    const targetPairingId = pending.pairingId;
    if (decision === 'deny') {
      // Close immediately without layout jump; notify main process in background.
      setPending(null);
      setError('');
      setBusyAction(null);
      void window.piApi
        .remoteControlDecidePairing({ pairingId: targetPairingId, decision: 'deny' })
        .catch(() => {});
      return;
    }
    setBusyAction('allow');
    try {
      await window.piApi.remoteControlDecidePairing({
        pairingId: targetPairingId,
        decision: 'allow',
      });
      setError('');
      setPending(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理配对确认失败');
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="rc-modal-backdrop" role="dialog" aria-modal="true" aria-label="确认新设备配对">
      <div className="rc-modal-card">
        <div className="rc-modal-header">
          <div className="rc-modal-title">
            <ShieldCheck aria-hidden="true" />
            <span>确认远程设备配对</span>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="拒绝并关闭"
            disabled={busy}
            onClick={() => void decide('deny')}
          >
            <X aria-hidden="true" />
          </button>
        </div>

        <p className="rc-modal-desc">
          有一台设备正在请求与这台电脑建立端到端加密连接。请确认设备名称与下方指纹与手机屏幕显示完全一致后再允许。
        </p>

        <div className="rc-modal-device">
          <Smartphone aria-hidden="true" />
          <div>
            <strong>{pending.deviceName}</strong>
            <span>平台：{pending.platform} · 设备短 ID：{pending.deviceIdShort}</span>
          </div>
          <span className="rc-modal-timer">{secondsLeft}s</span>
        </div>

        <div className="rc-modal-fingerprints">
          <div>
            <span>本机指纹</span>
            <code>{pending.hostFingerprint}</code>
          </div>
          <div>
            <span>请求设备指纹</span>
            <code>{pending.deviceFingerprint}</code>
          </div>
        </div>

        {error && <div className="rc-inline-error">{error}</div>}

        <div className="rc-modal-actions">
          <button
            type="button"
            className="mobile-action-back"
            disabled={busy}
            onClick={() => void decide('deny')}
          >
            拒绝
          </button>
          <button
            type="button"
            className="mobile-action-primary"
            disabled={busy}
            onClick={() => void decide('allow')}
          >
            {busyAction === 'allow' ? '正在激活加密路由…' : '允许配对'}
          </button>
        </div>
      </div>
    </div>
  );
}
