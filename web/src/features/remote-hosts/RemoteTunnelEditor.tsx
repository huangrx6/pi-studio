import { useMemo, useRef, useState } from 'react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { Select } from '../../shared/ui/Select';
import { errorText } from '../../shared/lib/error-text';
import type { RemoteHost, RemoteTunnel, RemoteTunnelInput } from '../../types/remote-hosts';

const LOCAL_HOST_OPTIONS = [
  { value: '127.0.0.1', label: '仅限本机访问（127.0.0.1，推荐）' },
  { value: '::1', label: '仅限本机 IPv6（::1）' },
];

export function RemoteTunnelEditor({
  tunnel,
  hosts,
  fixedHostId,
  onClose,
  onSaved,
}: {
  tunnel?: RemoteTunnel;
  hosts: RemoteHost[];
  fixedHostId?: string;
  onClose: () => void;
  onSaved: (saved: RemoteTunnel, startAfterSave: boolean) => void;
}) {
  const defaultHostId = tunnel?.hostId || fixedHostId || hosts[0]?.id || '';
  const [name, setName] = useState(tunnel?.name || '');
  const [hostId, setHostId] = useState(defaultHostId);
  const [localHost, setLocalHost] = useState(tunnel?.localHost || '127.0.0.1');
  const [localPortText, setLocalPortText] = useState(String(tunnel?.localPort ?? 0));
  const [remoteHost, setRemoteHost] = useState(tunnel?.remoteHost || '127.0.0.1');
  const [remotePortText, setRemotePortText] = useState(String(tunnel?.remotePort ?? 8080));
  const [startAfterSave, setStartAfterSave] = useState(!tunnel);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hostOptions = useMemo(
    () => hosts.map((item) => ({ value: item.id, label: `${item.name} (${item.username}@${item.host})` })),
    [hosts],
  );

  const handleSubmit = async () => {
    const localPort = Number(localPortText);
    const remotePort = Number(remotePortText);
    if (!Number.isInteger(localPort) || localPort < 0 || localPort > 65535) {
      setError('本地端口需为 0（自动分配）或 1–65535 的整数');
      return;
    }
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      setError('远端端口需为 1–65535 的整数');
      return;
    }
    const payload: RemoteTunnelInput = {
      ...(tunnel?.id ? { id: tunnel.id } : {}),
      hostId,
      name: name.trim(),
      localHost,
      localPort,
      remoteHost: remoteHost.trim() || '127.0.0.1',
      remotePort,
    };
    setBusy(true);
    setError(null);
    try {
      const saved = await window.piApi.remoteTunnelSave(payload);
      onSaved(saved, startAfterSave);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  const initialSnapshotRef = useRef<string | null>(null);
  const currentSnapshot = useMemo(
    () => JSON.stringify({ name, hostId, localHost, localPortText, remoteHost, remotePortText, startAfterSave }),
    [name, hostId, localHost, localPortText, remoteHost, remotePortText, startAfterSave],
  );
  if (initialSnapshotRef.current === null) initialSnapshotRef.current = currentSnapshot;
  const dirty = currentSnapshot !== initialSnapshotRef.current;
  useSettingsDraftGuard({ label: tunnel ? '编辑端口映射' : '新建端口映射', dirty, saving: busy });

  return (
    <SettingsDialog
      confirmSave={startAfterSave && { title: '保存并立即开启映射？', description: '将连接所选主机，并在本机启动此端口映射。', confirmLabel: '保存并开启' }}
      wide
      className="remote-tunnel-editor-dialog"
      title={tunnel ? '编辑端口映射' : '新建端口映射'}
      description="将服务器内部端口仅映射到本机回环地址。"
      action={startAfterSave ? '保存并开启' : '保存'}
      busyAction="正在保存…"
      busy={busy}
      dirty={dirty}
      loading={false}
      unavailable={!hostId}
      error={error}
      onClose={onClose}
      onSubmit={() => { void handleSubmit(); }}
    >
      <div className="remote-form-sections">
        <section className="remote-form-section">
          <h3>基本信息</h3>
          <div className="remote-editor-grid">
            <label className="remote-field">
              <span>名称</span>
              <input
                type="text"
                required
                placeholder="例如：后台管理页面 / 数据库 / 监控面板"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>

            {!fixedHostId && (
              <label className="remote-field">
                <span>目标服务器</span>
                <Select
                  value={hostId}
                  options={hostOptions}
                  onChange={setHostId}
                  label="目标服务器"
                />
              </label>
            )}
          </div>
        </section>

        <section className="remote-form-section">
          <h3>映射规则</h3>
          <div className="remote-editor-grid">
            <label className="remote-field">
              <span>本机访问范围</span>
              <Select
                value={localHost}
                options={LOCAL_HOST_OPTIONS}
                onChange={setLocalHost}
                label="本机访问范围"
              />
            </label>
            <label className="remote-field">
              <span>本机端口号</span>
              <input
                type="number"
                min={0}
                max={65535}
                required
                value={localPortText}
                onChange={(event) => setLocalPortText(event.target.value)}
              />
              <small>填 0 表示开启时自动挑选一个空闲端口。</small>
            </label>
            <label className="remote-field">
              <span>服务器内部地址</span>
              <input
                type="text"
                required
                placeholder="通常是 127.0.0.1"
                value={remoteHost}
                onChange={(event) => setRemoteHost(event.target.value)}
              />
            </label>
            <label className="remote-field">
              <span>服务器服务端口</span>
              <input
                type="number"
                min={1}
                max={65535}
                required
                value={remotePortText}
                onChange={(event) => setRemotePortText(event.target.value)}
              />
            </label>
          </div>

          <label className="remote-fp-checkbox">
            <input
              type="checkbox"
              checked={startAfterSave}
              onChange={(event) => setStartAfterSave(event.target.checked)}
            />
            <span>保存后立即开启映射</span>
          </label>
        </section>
      </div>
    </SettingsDialog>
  );
}
