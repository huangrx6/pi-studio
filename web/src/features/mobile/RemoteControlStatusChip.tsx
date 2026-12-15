import { useCallback, useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import type { RemoteControlState } from '../../types/remote-control';

interface RemoteControlStatusChipProps {
  onOpen?: () => void;
}

/**
 * Compact status bar capsule shown ONLY when Remote Control is enabled.
 * Displays `远程在线 · N 台`, `远程待机`, or `中继重连中` and jumps to the mobile panel on click.
 */
export function RemoteControlStatusChip({ onOpen }: RemoteControlStatusChipProps) {
  const [state, setState] = useState<RemoteControlState | null>(null);

  const refresh = useCallback(async () => {
    if (!window.piApi?.remoteControlState) return;
    try {
      const next = await window.piApi.remoteControlState();
      setState(next);
    } catch {
      // ignore startup read failure
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (!window.piApi?.onRemoteControlEvent) return;
    return window.piApi.onRemoteControlEvent(() => {
      void refresh();
    });
  }, [refresh]);

  if (!state || !state.config?.enabled) return null;

  const fullStatus =
    state.status === 'error'
      ? '中继异常'
      : state.status === 'connecting' || state.status === 'degraded'
        ? '中继重连中'
        : state.onlineDeviceCount > 0
          ? `远程在线 · ${state.onlineDeviceCount} 台`
          : '远程待机';

  const shortLabel =
    state.status === 'error'
      ? '异常'
      : state.status === 'connecting' || state.status === 'degraded'
        ? '重连'
        : state.onlineDeviceCount > 0
          ? `远程 ${state.onlineDeviceCount}`
          : '远程';

  return (
    <button
      type="button"
      className="extension-status-chip"
      aria-label={`远程控制状态：${fullStatus}`}
      title={`远程控制：${fullStatus}（点击管理设备与配对）`}
      onClick={onOpen}
    >
      <Smartphone aria-hidden="true" />
      <span>{shortLabel}</span>
    </button>
  );
}
