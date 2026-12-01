import { useRef, useState, type FormEvent } from 'react';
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
    <div className="rc-screen rc-pair-screen">
      <header className="rc-topbar">
        <div className="rc-brand">
          <span className="rc-brand-dot" />
          <span>Pi Studio Remote</span>
        </div>
        {hasExistingHosts && onCancel && !busy && (
          <button type="button" className="rc-btn-ghost" onClick={onCancel}>
            返回
          </button>
        )}
      </header>

      <main className="rc-pair-body">
        <div className="rc-pair-card">
          <h1>配对桌面端 Pi Studio</h1>
          <p className="rc-muted">
            端到端加密（Noise 协议），中继仅做盲转发。打开桌面端「手机端 → 手机配对」扫码或输入 27 位配对码。
          </p>

          {isWeChat && (
            <div className="rc-alert rc-alert-warn">
              检测到当前在微信内置浏览器中打开：请点击右上角「在默认浏览器中打开」并添加到主屏幕，避免微信清理缓存导致密钥与配对丢失。
            </div>
          )}

          {progress?.phase === 'awaiting_confirm' ? (
            <div className="rc-confirm-wait">
              <div className="rc-pulse-ring" />
              <h2>请在桌面端确认配对</h2>
              <p className="rc-muted">核对两端指纹一致后，在桌面端点击「允许」。</p>
              <div className="rc-fp-box">
                <div>
                  <span className="rc-fp-label">桌面端指纹</span>
                  <code>{progress.hostFingerprint}</code>
                </div>
                <div>
                  <span className="rc-fp-label">本机设备指纹</span>
                  <code>{progress.deviceFingerprint}</code>
                </div>
              </div>
              <button type="button" className="rc-btn-secondary" onClick={handleAbort}>
                取消配对
              </button>
            </div>
          ) : (
            <form className="rc-form" onSubmit={handleSubmit}>
              <label className="rc-field">
                <span>中继地址</span>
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
                <span>27 位配对码</span>
                <input
                  type="text"
                  placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XX"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value.toUpperCase())}
                  disabled={busy}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  className="rc-mono"
                  required
                />
              </label>

              <label className="rc-field">
                <span>设备名称（可选）</span>
                <input
                  type="text"
                  placeholder="例如：我的 iPhone"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  disabled={busy}
                  maxLength={32}
                />
              </label>

              {error && <div className="rc-alert rc-alert-error">{error}</div>}

              <div className="rc-actions">
                <button type="submit" className="rc-btn-primary" disabled={busy}>
                  {busy ? '正在建立加密握手…' : '开始配对'}
                </button>
                {busy && (
                  <button type="button" className="rc-btn-secondary" onClick={handleAbort}>
                    取消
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
