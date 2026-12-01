import { useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { errorText } from '../../shared/lib/error-text';
import type { RemoteHost, RemoteHostFingerprintChallenge } from '../../types/remote-hosts';
import { riskTierLabel } from './remote-hosts-model';
import './styles/remote-hosts.css';

export function FingerprintConfirmDialog({
  challenge,
  onClose,
  onConfirmed,
}: {
  challenge: RemoteHostFingerprintChallenge;
  onClose: () => void;
  onConfirmed: (updatedHost: RemoteHost, needsFreshProbe: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prodAcknowledged, setProdAcknowledged] = useState(false);

  const isMismatch = challenge.code === 'FINGERPRINT_MISMATCH';
  const isAlgorithmRemoved = isMismatch && challenge.reason === 'algorithm_changed' && !challenge.fingerprint;
  const requiresExplicitCheck = challenge.riskTier === 'prod' || isMismatch;

  const hopLabel = challenge.isJumpHost
    ? `中转服务器${challenge.hostName ? `「${challenge.hostName}」` : ''} `
    : challenge.hostName
      ? `${challenge.hostName} · `
      : '';

  const title = isMismatch
    ? (challenge.reason === 'algorithm_changed'
      ? `${challenge.isJumpHost ? '中转服务器' : '服务器'}安全加密方式已变化`
      : `${challenge.isJumpHost ? '中转服务器' : '服务器'}安全指纹发生变化`)
    : `首次连接，请确认${challenge.isJumpHost ? '中转服务器' : '服务器'}身份`;

  const actionLabel = isAlgorithmRemoved
    ? '清除旧记录并重新核对'
    : isMismatch
      ? '确认信任并重新连接'
      : '信任并继续连接';

  const handleConfirm = async () => {
    if (requiresExplicitCheck && !prodAcknowledged) return;
    setBusy(true);
    setError(null);
    try {
      const updated = isAlgorithmRemoved
        ? await window.piApi.remoteHostTrustFingerprint({ id: challenge.hostId, reset: true })
        : await window.piApi.remoteHostTrustFingerprint({
          id: challenge.hostId,
          algorithm: challenge.algorithm,
          fingerprint: challenge.fingerprint,
        });
      onConfirmed(updated, isAlgorithmRemoved);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <SettingsDialog
      className="remote-host-fingerprint-dialog"
      title={title}
      description={`${hopLabel}${challenge.host}:${challenge.port} · ${riskTierLabel(challenge.riskTier)}环境`}
      action={actionLabel}
      busyAction="正在保存信任记录…"
      busy={busy}
      loading={false}
      unavailable={requiresExplicitCheck && !prodAcknowledged}
      error={error}
      autoFocusFirstField={false}
      onClose={onClose}
      onSubmit={() => { void handleConfirm(); }}
    >
      <div className="remote-dialog-stack">
        <div className={`remote-fp-banner${isMismatch ? ' is-danger' : ' is-info'}`}>
          {isMismatch ? <ShieldAlert aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
          <div>
            <strong>{isMismatch ? '已拦截本次连接，请确认服务器身份' : '首次连接需要确认这是您本人的服务器'}</strong>
            <p>{challenge.message}</p>
          </div>
        </div>

        {isMismatch && challenge.expectedFingerprint && (
          <div className="remote-fp-block">
            <span className="remote-fp-label">之前信任的服务器指纹</span>
            <div className="remote-fp-mono">
              <code>{challenge.expectedAlgorithm || 'unknown'}</code>
              <code>{challenge.expectedFingerprint}</code>
            </div>
          </div>
        )}

        {!isAlgorithmRemoved && (
          <div className="remote-fp-block">
            <span className="remote-fp-label">{isMismatch ? '服务器当前返回的指纹' : '服务器身份指纹'}</span>
            <div className="remote-fp-mono">
              <code>{challenge.algorithm}</code>
              <code>{challenge.fingerprint}</code>
            </div>
          </div>
        )}

        {isAlgorithmRemoved && (
          <p className="remote-fp-note">
            为保证安全，系统默认只接受此前绑定过的加密方式。点击确认后，系统会重新获取服务器的新指纹并再次请您核对。
          </p>
        )}

        {requiresExplicitCheck && (
          <label className="remote-fp-checkbox">
            <input
              type="checkbox"
              checked={prodAcknowledged}
              onChange={(event) => setProdAcknowledged(event.target.checked)}
            />
            <span>
              {isMismatch
                ? '我已确认这台服务器确实重装过系统或更换了密钥，并非异常拦截。'
                : '这是正式生产环境服务器，我已确认上方指纹无误。'}
            </span>
          </label>
        )}
      </div>
    </SettingsDialog>
  );
}
