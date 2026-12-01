import type { HostStatusSnapshot, PairedHostRecord } from '../types.ts';

interface HostDrawerProps {
  hosts: PairedHostRecord[];
  activeHost: PairedHostRecord;
  status: HostStatusSnapshot | null;
  onSelectHost: (host: PairedHostRecord) => void;
  onAddHost: () => void;
  onRevokeSelf: () => void;
  onClose: () => void;
}

export function HostDrawer({
  hosts,
  activeHost,
  status,
  onSelectHost,
  onAddHost,
  onRevokeSelf,
  onClose,
}: HostDrawerProps) {
  return (
    <div className="rc-drawer-backdrop" onClick={onClose}>
      <div className="rc-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="rc-drawer-header">
          <h2>已配对主机</h2>
          <button type="button" className="rc-btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="rc-host-list">
          {hosts.map((h) => (
            <button
              key={h.hostId}
              type="button"
              className={`rc-host-card ${h.hostId === activeHost.hostId ? 'active' : ''}`}
              onClick={() => {
                onSelectHost(h);
                onClose();
              }}
            >
              <div className="rc-host-card-title">{h.hostName}</div>
              <div className="rc-host-card-sub">
                <span>{h.relayOrigin}</span>
                <code>{h.hostFingerprint}</code>
              </div>
            </button>
          ))}
        </div>

        <div className="rc-host-meta">
          <div className="rc-meta-row">
            <span>授予权限</span>
            <span>{(status?.scopes || activeHost.scopes).join(' / ')}</span>
          </div>
          {status?.version && (
            <div className="rc-meta-row">
              <span>桌面端版本</span>
              <span>{status.version}</span>
            </div>
          )}
          <div className="rc-meta-row">
            <span>安全指纹</span>
            <code>{activeHost.hostFingerprint}</code>
          </div>
        </div>

        <div className="rc-drawer-actions">
          <button type="button" className="rc-btn-primary" onClick={onAddHost}>
            配对新主机
          </button>
          <button type="button" className="rc-btn-danger" onClick={onRevokeSelf}>
            断开并撤销此设备
          </button>
        </div>
      </div>
    </div>
  );
}
