import { useState } from 'react';
import { ArrowRight, Check, ChevronRight, Copy, Pencil, Plus, ScanLine, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import { CapabilityHeader } from '../../shared/ui/CapabilityHeader';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { FeatureEmptyState } from '../../shared/ui/StudioArtwork';
import { StageFooter } from '../../shared/ui/StageMeta';
import type { RemoteControlDevice } from '../../types/remote-control';
import { resolveDeviceVisual } from './device-icons';
import { AccessOptions, ACCESS_MODES, getDevicePreset, type AccessPresetId } from './mobile-access';

function formatRelativeSeen(ts: number | null | undefined): string {
  if (!ts) return '尚未连接';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return '刚刚活跃';
  if (mins < 60) return `${mins} 分钟前`;
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function platformLabel(platform: string): string {
  const p = (platform || '').toLowerCase();
  if (p === 'ios') return 'iOS';
  if (p === 'ipad') return 'iPadOS';
  if (p === 'android') return 'Android';
  if (p === 'android-tablet') return 'Android 平板';
  if (p === 'macos') return 'macOS';
  if (p === 'windows') return 'Windows';
  return 'Web';
}

type DeviceActions = {
  onRename: (device: RemoteControlDevice, name: string) => Promise<void>;
  onPreset: (device: RemoteControlDevice, preset: AccessPresetId) => Promise<void>;
  onApprove: (device: RemoteControlDevice) => Promise<void>;
  onWorkspaceApprove: (device: RemoteControlDevice) => Promise<void>;
  onRevoke: (id: string) => Promise<void>;
};

function DeviceStatus({ device }: { device: RemoteControlDevice }) {
  return <span className="rc-presence" data-online={Boolean(device.online)}>
    {device.online ? '在线' : device.status === 'pending_first_connect' ? '待首连' : '离线'}
  </span>;
}

function DeviceSettings({ device, actions }: { device: RemoteControlDevice; actions: DeviceActions }) {
  const [name, setName] = useState(device.name);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const preset = getDevicePreset(device.scopes);
  const approve = device.scopes.includes('approve');
  const { Icon, label } = resolveDeviceVisual(device.platform, device.name);
  async function change(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await run(); } finally { setBusy(false); }
  }

  return <div className="panel-body-scroll rc-device-settings">
    <div className="rc-device-summary">
      <Icon aria-hidden="true" />
      <div>
        {editing ? <form onSubmit={event => {
          event.preventDefault();
          if (!name.trim()) return;
          void change(() => actions.onRename(device, name.trim()));
          setEditing(false);
        }}>
          <input autoFocus aria-label="设备名称" maxLength={32} value={name} onChange={event => setName(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') { event.stopPropagation(); setEditing(false); }
            }} />
          <button type="submit" className="icon-button" disabled={!name.trim()} aria-label="保存名称"><Check /></button>
          <button type="button" className="icon-button" aria-label="取消重命名" onClick={() => setEditing(false)}><X /></button>
        </form> : <div className="rc-device-name">
          <strong>{device.name}</strong>
          <button type="button" className="icon-button" aria-label="重命名设备" title="重命名设备" disabled={busy}
            onClick={() => { setName(device.name); setEditing(true); }}><Pencil /></button>
        </div>}
        <p><DeviceStatus device={device} /> {label} · {formatRelativeSeen(device.lastSeenAt)}</p>
      </div>
    </div>
    <section>
      <h3>访问权限</h3>
      <AccessOptions className="panel-block" value={preset} disabled={busy}
        onChange={id => void change(() => actions.onPreset(device, id))} />
    </section>
    <section>
      <h3>审批权限</h3>
      <div className="panel-block">
        <div className="rc-approval">
          <span><strong>远程审批</strong>允许审批低风险操作。高危命令仍需在本机确认。</span>
          <button className="rc-pill-switch" type="button" role="switch" aria-label="远程审批" aria-checked={approve}
            disabled={busy} onClick={() => void change(() => actions.onApprove(device))}><span /></button>
        </div>
        {approve && <div className="rc-approval">
          <span><strong>工作区文件写入</strong>仅允许审批工作区内的写入，其他位置需在本机确认。</span>
          <button className="rc-pill-switch" type="button" role="switch" aria-label="工作区文件写入"
            aria-checked={device.allowWorkspaceEditApprove} disabled={busy}
            onClick={() => void change(() => actions.onWorkspaceApprove(device))}><span /></button>
        </div>}
      </div>
    </section>
    <div className="rc-revoke">
      {confirm ? <>
        <p>撤销「{device.name}」的授权后，设备会断开连接，再次使用时需重新配对。</p>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirm(false)}>取消</button>
        <button type="button" className="danger-button" disabled={busy} onClick={() => void change(() => actions.onRevoke(device.id))}>确认撤销</button>
      </> : <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirm(true)}>
        <Trash2 aria-hidden="true" />撤销设备授权
      </button>}
    </div>
  </div>;
}

export function DeviceManager({ devices, hostName, fingerprint, copied, onCopy, onPair, onSettings, actions }: {
  devices: RemoteControlDevice[];
  hostName: string;
  fingerprint: string;
  copied: boolean;
  onCopy: () => void;
  onPair: () => void;
  onSettings?: () => void;
  actions: DeviceActions;
}) {
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const current = devices.find(dev => dev.id === selectedId);
  const term = query.trim().toLowerCase();
  const visible = term ? devices.filter(dev =>
    [dev.name, dev.id, platformLabel(dev.platform), resolveDeviceVisual(dev.platform, dev.name).label]
      .some(value => value.toLowerCase().includes(term))) : devices;
  return <>
    <CapabilityHeader title="设备管理" count={devices.length || undefined}
      description={devices.length ? `${devices.filter(dev => dev.online).length} 台在线 · 选择设备查看详情或调整权限` : undefined}
      actions={devices.length > 0 && <button type="button" className="primary-button" onClick={onPair}>
        <Plus aria-hidden="true" />配对新设备
      </button>} />
    {devices.length === 0 ? (
      <FeatureEmptyState scene="devices" heading="h2" title="还没有配对设备" description="配对后，可在这里查看设备状态、调整访问权限或撤销授权。">
        <button type="button" className="primary-button" onClick={onPair}><ScanLine aria-hidden="true" />配对新设备</button>
      </FeatureEmptyState>
    ) : <section className="rc-devices" aria-label="已配对设备">
      <div className="rc-device-tools">
        <label><Search aria-hidden="true" />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)}
            placeholder="搜索设备名称、平台或 ID" aria-label="搜索设备" />
        </label>
      </div>
      {visible.length ? <div className="rc-device-list">
        {visible.map(dev => {
          const { Icon, label } = resolveDeviceVisual(dev.platform, dev.name);
          return <button key={dev.id} type="button" data-panel-row="" className="rc-device-row"
            aria-current={current?.id === dev.id || undefined} onClick={() => setSelectedId(dev.id)}>
            <Icon aria-hidden="true" />
            <span className="rc-device-title"><strong title={dev.name}>{dev.name}</strong>
              <small>{label} · {dev.id.slice(0, 8)}</small>
            </span>
            <DeviceStatus device={dev} />
            <span className="rc-device-time">{formatRelativeSeen(dev.lastSeenAt)}</span>
            <span className="rc-device-mode">{ACCESS_MODES.find(m => m.id === getDevicePreset(dev.scopes))?.label}
              {dev.scopes.includes('approve') && <ShieldCheck aria-label="允许远程审批" />}
            </span>
            <ChevronRight aria-hidden="true" />
          </button>;
        })}
      </div> : <p className="rc-no-results" role="status">没有匹配的设备</p>}
    </section>}
    <StageFooter>
      <button type="button" disabled={!fingerprint} title="复制本机指纹" onClick={onCopy}>
        {copied ? <Check /> : <Copy />}<span>{copied ? '已复制' : hostName}</span><code>{fingerprint}</code>
      </button>
      {onSettings && <button type="button" onClick={onSettings}>移动端设置<ArrowRight /></button>}
    </StageFooter>
    {current && <SideDrawer label="设备详情" layout="form" itemKey={current.id}
      icon={resolveDeviceVisual(current.platform, current.name).Icon} onClose={() => setSelectedId('')}>
      <DeviceSettings key={current.id} device={current} actions={actions} />
    </SideDrawer>}
  </>;
}
