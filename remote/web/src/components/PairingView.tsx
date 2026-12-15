import { useRef, useState, type FormEvent } from 'react';
import { ChevronLeft, Lock, ShieldCheck, Smartphone } from 'lucide-react';
import { pairWithHost } from '../noise-client.ts';
import type { RemoteStorage } from '../storage.ts';
import type { PairedHostRecord, PairingProgress } from '../types.ts';

interface PairingViewProps {
  storage: RemoteStorage;
  initialRelayOrigin?: string;
  initialManualCode?: string;
  hasExistingHosts: boolean;
  onPaired: (host: PairedHostRecord) => void;
  onCancel?: () => void;
}

export function PairingView({
  storage,
  initialRelayOrigin = '',
  initialManualCode = '',
  hasExistingHosts,
  onPaired,
  onCancel,
}: PairingViewProps) {
  const [relayOrigin, setRelayOrigin] = useState(
    initialRelayOrigin || (typeof location !== 'undefined' && location.protocol.startsWith('http') ? location.origin : '')
  );
  const [manualCode, setManualCode] = useState(initialManualCode);
  const [deviceName, setDeviceName] = useState('');
  const [progress, setProgress] = useState<PairingProgress | null>(null);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const busy = progress !== null && progress.phase !== 'failed' && progress.phase !== 'accepted';
  const isWeChat = typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent || '');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    const trimmedOrigin = relayOrigin.trim();
    const trimmedCode = manualCode.trim();
    if (!trimmedOrigin) {
      setError('请填写中继服务器地址（例如 https://relay.example.cn）');
      return;
    }
    if (!trimmedCode) {
      setError('请输入桌面端显示的 27 位配对码');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const record = await pairWithHost({
        relayOrigin: trimmedOrigin,
        manualCode: trimmedCode,
        deviceName,
        storage,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      setManualCode('');
      onPaired(record);
    } catch (err) {
      setError(err instanceof Error ? err.message : '配对失败');
    } finally {
      abortRef.current = null;
    }
  }

  function handleAbort() {
    abortRef.current?.abort();
    abortRef.current = null;
    setProgress(null);
  }

  return (
    <div className="rc-screen">
      <header className="rc-topbar">
        {hasExistingHosts && onCancel && !busy ? (
          <button type="button" className="rc-icon-btn" onClick={onCancel} aria-label="返回">
            <ChevronLeft size={20} />
          </button>
        ) : (
          <div className="rc-brand">
            <span className="rc-brand-mark">π</span>
            <span>Pi Studio</span>
          </div>
        )}
        <span className="rc-e2ee-pill">
          <Lock size={12} />
          <span>Noise E2EE</span>
        </span>
      </header>

      <main className="rc-pair-body">
        <div className="rc-pair-card">
          <div className="rc-pair-hero">
            <div className="rc-pair-icon">
              {progress?.phase === 'awaiting_confirm' ? <ShieldCheck size={24} /> : <Smartphone size={24} />}
            </div>
            <h1>{progress?.phase === 'awaiting_confirm' ? '在桌面端确认配对' : '连接你的 Pi Studio'}</h1>
            <p className="rc-muted">
              {progress?.phase === 'awaiting_confirm'
                ? '请核对下方 6 组指纹与电脑弹窗一致后，点击桌面端「允许配对」。'
                : '在电脑端打开「能力中心 → 扫码配对」，点击「生成配对码」，然后扫码或粘贴 27 位一次性配对码。中继仅做盲转发，不触碰任何明文。'}
            </p>
          </div>

          {isWeChat && (
            <div className="rc-alert rc-alert-warn">
              当前在微信内置浏览器中打开：请点右上角「在默认浏览器打开」并添加到主屏幕，避免密钥缓存被微信清理。
            </div>
          )}

          {progress?.phase === 'awaiting_confirm' ? (
            <div className="rc-confirm-wait">
              <div className="rc-fp-box">
                <div className="rc-fp-item">
                  <span className="rc-fp-label">桌面主机指纹</span>
                  <code>{progress.hostFingerprint}</code>
                </div>
                <div className="rc-fp-divider" />
                <div className="rc-fp-item">
                  <span className="rc-fp-label">当前设备指纹</span>
                  <code>{progress.deviceFingerprint}</code>
                </div>
              </div>
              <button type="button" className="rc-btn-secondary rc-btn-full" onClick={handleAbort}>
                取消本次配对
              </button>
            </div>
          ) : (
            <form className="rc-form" onSubmit={handleSubmit}>
              <label className="rc-field">
                <span className="rc-field-label">中继服务器地址</span>
                <input
                  type="url"
                  placeholder="https://relay.example.cn"
                  value={relayOrigin}
                  onChange={(e) => setRelayOrigin(e.target.value)}
                  disabled={busy}
                  autoCapitalize="none"
                  autoCorrect="off"
                  required
                />
              </label>

              <label className="rc-field">
                <span className="rc-field-label">27 位配对码</span>
                <input
                  type="text"
                  placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XX"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  disabled={busy}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  className="rc-mono"
                  required
                />
              </label>

              <label className="rc-field">
                <span className="rc-field-label">设备备注名称（可选）</span>
                <input
                  type="text"
                  placeholder="例如：我的 iPhone"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  disabled={busy}
                  maxLength={32}
                />
              </label>

              {error && <div className="rc-alert rc-alert-error" role="alert">{error}</div>}

              <div className="rc-actions">
                {busy ? (
                  <button type="button" className="rc-btn-secondary rc-btn-full" onClick={handleAbort}>
                    正在加密握手… 点击取消
                  </button>
                ) : (
                  <button type="submit" className="rc-btn-primary rc-btn-full">
                    建立端到端配对
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
