import { useEffect, useState } from 'react';
import { AlertTriangle, Server, SquareTerminal, X } from 'lucide-react';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import type { QuitConfirmAction, QuitConfirmRequest } from '../../types/tool-window';
import '../styles/quit-confirm-dialog.css';

export function QuitConfirmDialog() {
  const [request, setRequest] = useState<QuitConfirmRequest | null>(null);
  const [clearTerminalTabs, setClearTerminalTabs] = useState(true);

  useEffect(() => {
    const off = window.piApi.onQuitConfirmRequest?.((next) => {
      setClearTerminalTabs(true);
      setRequest(next);
    });
    return () => { off?.(); };
  }, []);

  if (!request) return null;

  const { activity, requestId } = request;
  const summaryParts: string[] = [];
  if (activity.totalRunningTerminals > 0) {
    summaryParts.push(`${activity.totalRunningTerminals} 个工具面板终端仍在运行${activity.panelVisible ? '' : '（面板已收起）'}`);
  }
  if (activity.tunnelCount > 0) {
    summaryParts.push(`${activity.tunnelCount} 条 SSH 隧道正在运行`);
  }

  function respond(action: QuitConfirmAction) {
    setRequest(null);
    void window.piApi.respondQuitConfirm?.({ requestId, action }).catch(() => {});
  }

  return (
    <DetailDialog
      className="quit-confirm-dialog"
      label="确认退出 Pi Studio"
      onClose={() => respond('cancel')}
    >
      {(close) => (
        <>
          <header className="detail-header">
            <div className="detail-heading">
              <span className="detail-icon quit-confirm-icon"><AlertTriangle aria-hidden="true" /></span>
              <div>
                <h2>仍有运行中的工具终端</h2>
                <p className="quit-confirm-subtitle">
                  当前有 {summaryParts.join('，且有 ')}，退出将终止这些进程。
                </p>
              </div>
            </div>
            <button type="button" className="icon-button" aria-label="取消退出" onClick={close}>
              <X aria-hidden="true" />
            </button>
          </header>

          <div className="quit-confirm-body">
            {activity.terminals.length > 0 && (
              <ul className="quit-confirm-list" aria-label="运行中的终端列表">
                {activity.terminals.map((item) => {
                  const busy = item.remote || item.childProcesses.length > 0;
                  const statusText = item.remote
                    ? 'SSH 远程会话'
                    : item.childProcesses.length > 0
                      ? `运行中：${item.childProcesses.join(', ')}`
                      : 'Shell 空闲';
                  return (
                    <li className="quit-confirm-item" key={item.id}>
                      <span className="quit-confirm-item-icon" aria-hidden="true">
                        {item.remote ? <Server /> : <SquareTerminal />}
                      </span>
                      <div className="quit-confirm-item-main">
                        <div className="quit-confirm-item-head">
                          <strong>{item.tabTitle}</strong>
                          <span className="quit-confirm-scope">
                            {item.ownerScope === 'session' ? `会话 · ${item.ownerTitle}` : '全局面板'}
                          </span>
                        </div>
                        <span className={`quit-confirm-status${busy ? ' is-busy' : ''}`}>
                          {statusText}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <label className="quit-confirm-option">
              <input
                type="checkbox"
                checked={clearTerminalTabs}
                onChange={(event) => setClearTerminalTabs(event.target.checked)}
              />
              <span>
                <strong>退出时清空已终止的终端标签</strong>
                <small>下次打开对应会话不再自动恢复这些终端；浏览器与插件标签仍会保留。</small>
              </span>
            </label>
          </div>

          <footer className="detail-footer quit-confirm-footer">
            <button type="button" className="settings-outline" onClick={close}>取消</button>
            <button
              type="button"
              className="settings-danger-solid"
              onClick={() => respond(clearTerminalTabs ? 'quit-clear' : 'quit')}
            >
              {clearTerminalTabs ? '清空终端并退出' : '保留标签并退出'}
            </button>
          </footer>
        </>
      )}
    </DetailDialog>
  );
}
