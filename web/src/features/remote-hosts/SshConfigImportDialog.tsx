import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { errorText } from '../../shared/lib/error-text';
import type { RemoteHost, SshConfigImportCandidate, SshConfigImportPreview } from '../../types/remote-hosts';

export function SshConfigImportDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (result: { imported: RemoteHost[]; skipped: number }) => void;
}) {
  const [preview, setPreview] = useState<SshConfigImportPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void window.piApi.remoteHostsPreviewSshConfig()
      .then((res) => {
        if (!active) return;
        setPreview(res);
        const initial = new Set<string>();
        for (const item of res.candidates) {
          if (!item.duplicateOfId) {
            initial.add(`${item.alias}|${item.host}|${item.port}`);
          }
        }
        setSelected(initial);
      })
      .catch((cause) => {
        if (active) setError(errorText(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const keyOf = (item: SshConfigImportCandidate) => `${item.alias}|${item.host}|${item.port}`;

  const toggle = (item: SshConfigImportCandidate) => {
    const key = keyOf(item);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedCandidates = (preview?.candidates || []).filter((item) => selected.has(keyOf(item)));

  const handleImport = async () => {
    if (selectedCandidates.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.piApi.remoteHostsImportSshConfig({ candidates: selectedCandidates });
      onImported(result);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <SettingsDialog
      wide
      className="remote-ssh-import-dialog"
      title="导入本机服务器配置"
      description={preview?.configPath ? `读取本机配置文件 ${preview.configPath}，不会修改原文件。` : '读取本机已保存的 SSH 服务器配置，不会修改原文件。'}
      action={selectedCandidates.length > 0 ? `导入所选 (${selectedCandidates.length})` : '导入所选'}
      busyAction="正在导入…"
      busy={busy}
      loading={loading}
      unavailable={selectedCandidates.length === 0}
      error={error}
      autoFocusFirstField={false}
      onClose={onClose}
      onSubmit={() => { void handleImport(); }}
    >
      <div className="remote-dialog-stack">
        {preview && !preview.exists && (
          <div className="remote-import-empty">
            <p>未在本机找到配置文件 <code>{preview.configPath}</code>。</p>
            <p>您可以直接点击「添加主机」手动填写服务器地址和账号密码。</p>
          </div>
        )}

        {preview && preview.warnings.length > 0 && (
          <div className="remote-import-warnings" role="note">
            <AlertTriangle aria-hidden="true" />
            <div>
              <strong>导入说明</strong>
              <ul>
                {preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            </div>
          </div>
        )}

        {preview && preview.exists && preview.candidates.length === 0 && (
          <div className="remote-import-empty">
            <p>未在 <code>{preview.configPath}</code> 中发现可直接导入的服务器（通用规则已自动跳过）。</p>
          </div>
        )}

        {preview && preview.candidates.length > 0 && (
          <div className="remote-import-list">
            {preview.candidates.map((item) => {
              const key = keyOf(item);
              const checked = selected.has(key);
              const disabled = Boolean(item.duplicateOfId);
              return (
                <label key={key} className={`remote-import-row${disabled ? ' is-duplicate' : ''}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggle(item)}
                  />
                  <div className="remote-import-row-body">
                    <div className="remote-import-row-head">
                      <strong>{item.alias}</strong>
                      <code>{item.username}@{item.host}{item.port === 22 ? '' : `:${item.port}`}</code>
                      {item.duplicateOfId && (
                        <span className="remote-host-badge is-muted">
                          <CheckCircle2 aria-hidden="true" /> 已添加（{item.duplicateOfName}）
                        </span>
                      )}
                    </div>
                    {item.privateKeyPath && (
                      <span className="remote-import-meta">密钥文件：{item.privateKeyPath}</span>
                    )}
                    {item.warnings.length > 0 && (
                      <div className="remote-import-row-warnings">
                        {item.warnings.map((warning) => (
                          <span key={warning} className="remote-host-badge is-warning">
                            <AlertTriangle aria-hidden="true" /> {warning}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </label>
              );
            })}
          </div>
        )}
      </div>
    </SettingsDialog>
  );
}
