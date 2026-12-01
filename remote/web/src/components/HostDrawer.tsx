import {
  Check,
  Laptop,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Shield,
  Sun,
  X,
  Zap,
} from 'lucide-react';
import type { HostStatusSnapshot, PairedHostRecord, ThemePreference } from '../types.ts';

interface HostDrawerProps {
  hosts: PairedHostRecord[];
  activeHost: PairedHostRecord;
  status: HostStatusSnapshot | null;
  theme: ThemePreference;
  keepAwakeEnabled: boolean;
  canControl: boolean;
  onChangeTheme: (next: ThemePreference) => void;
  onToggleKeepAwake: (enabled: boolean) => Promise<void>;
  onSelectHost: (host: PairedHostRecord) => void;
  onAddHost: () => void;
  onRevokeSelf: () => void;
  onClose: () => void;
}

const SCOPE_LABELS: Record<string, string> = {
  read: '查看',
  write: '发送',
  approve: '审批',
  control: '防休眠',
};

export function HostDrawer({
  hosts,
  activeHost,
  status,
  theme,
  keepAwakeEnabled,
  canControl,
  onChangeTheme,
  onToggleKeepAwake,
  onSelectHost,
  onAddHost,
  onRevokeSelf,
  onClose,
}: HostDrawerProps) {
  const scopes = status?.scopes || activeHost.scopes;

  return (
    <div className="rc-sheet-backdrop" onClick={onClose}>
      <div className="rc-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="主机与外观设置">
        <div className="rc-sheet-handle" />
        <div className="rc-sheet-header">
          <h2>已配对主机</h2>
          <button type="button" className="rc-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="rc-sheet-scroll">
          <div className="rc-host-list">
            {hosts.map((h) => {
              const selected = h.hostId === activeHost.hostId;
              return (
                <button
                  key={h.hostId}
                  type="button"
                  className={`rc-host-card ${selected ? 'active' : ''}`}
                  onClick={() => {
                    onSelectHost(h);
                    onClose();
                  }}
                >
                  <div className="rc-host-card-icon">
                    <Laptop size={17} />
                  </div>
                  <div className="rc-host-card-body">
                    <div className="rc-host-card-title">{h.hostName}</div>
                    <div className="rc-host-card-sub">
                      <span>{h.relayOrigin.replace(/^https?:\/\//, '')}</span>
                    </div>
                  </div>
                  {selected && <Check size={16} className="rc-accent-icon" />}
                </button>
              );
            })}
          </div>

          <div className="rc-section-label">外观主题</div>
          <div className="rc-segment" role="radiogroup" aria-label="外观主题">
            {(
              [
                ['system', '跟随系统', Monitor],
                ['light', '浅色', Sun],
                ['dark', '深色', Moon],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={theme === key}
                className={`rc-segment-item ${theme === key ? 'active' : ''}`}
                onClick={() => onChangeTheme(key)}
              >
                <Icon size={14} />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="rc-section-label">安全与宿主状态</div>
          <div className="rc-host-meta">
            <div className="rc-meta-row">
              <span>已授权限</span>
              <span className="rc-scope-chips">
                {scopes.map((s) => (
                  <span key={s} className="rc-scope-chip">
                    {SCOPE_LABELS[s] || s}
                  </span>
                ))}
              </span>
            </div>
            {status?.version && (
              <div className="rc-meta-row">
                <span>桌面版本</span>
                <span>v{status.version}</span>
              </div>
            )}
            <div className="rc-meta-row">
              <span>
                <Shield size={13} className="rc-inline-icon" /> 主机指纹
              </span>
              <code>{activeHost.hostFingerprint}</code>
            </div>
            {canControl && (
              <div className="rc-meta-row rc-meta-row-switch">
                <span>
                  <Zap size={13} className="rc-inline-icon" /> 保持桌面防休眠
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={keepAwakeEnabled}
                  className={`rc-switch ${keepAwakeEnabled ? 'on' : ''}`}
                  onClick={() => void onToggleKeepAwake(!keepAwakeEnabled)}
                >
                  <span className="rc-switch-thumb" />
                </button>
              </div>
            )}
          </div>

          <div className="rc-drawer-actions">
            <button type="button" className="rc-btn-primary rc-btn-full" onClick={onAddHost}>
              <Plus size={16} />
              <span>配对新电脑</span>
            </button>
            <button type="button" className="rc-btn-danger rc-btn-full" onClick={onRevokeSelf}>
              <LogOut size={15} />
              <span>断开并忘记此电脑</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
