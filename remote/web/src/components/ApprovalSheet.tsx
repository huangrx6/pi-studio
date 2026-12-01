import { useState } from 'react';
import { ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { RemoteApprovalItem } from '../types.ts';

interface ApprovalSheetProps {
  items: RemoteApprovalItem[];
  onRespond: (requestId: string, decision: 'allow_once' | 'deny') => Promise<void>;
  onClose: () => void;
}

const CATEGORY_LABEL: Record<string, string> = {
  read_only: '只读操作',
  workspace_edit: '工作区写入',
  shell: '本机命令（高危）',
  network: '外部网络 / MCP（高危）',
  outside_workspace: '工作区外路径（高危）',
  credential: '敏感凭据（高危）',
  mode_change: '权限变更（高危）',
};

/**
 * Remote permission approval sheet (Section 10.2 & 13.3).
 * Displays full untruncated command/path; equal-weight "拒绝" and "允许一次" buttons
 * with no default focus; never offers "always allow"; high-risk items are read-only desktop-only.
 */
export function ApprovalSheet({ items, onRespond, onClose }: ApprovalSheetProps) {
  const [busyId, setBusyId] = useState<string>('');
  const [error, setError] = useState('');

  if (items.length === 0) return null;

  async function handle(requestId: string, decision: 'allow_once' | 'deny') {
    if (busyId) return;
    setBusyId(requestId);
    setError('');
    try {
      await onRespond(requestId, decision);
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交审批失败');
    } finally {
      setBusyId('');
    }
  }

  return (
    <div className="rc-sheet-backdrop" onClick={onClose}>
      <div className="rc-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="权限审批">
        <div className="rc-sheet-handle" />
        <div className="rc-sheet-header">
          <h2>待审批请求（{items.length}）</h2>
          <button type="button" className="rc-icon-btn" onClick={onClose} aria-label="收起">
            <X size={18} />
          </button>
        </div>

        {error && <div className="rc-alert rc-alert-error rc-composer-error">{error}</div>}

        <div className="rc-approval-list">
          {items.map((item) => (
            <article key={item.requestId} className="rc-approval-card">
              <div className="rc-approval-head">
                <strong className="rc-approval-title">{item.title}</strong>
                <span className={`rc-cat-badge ${item.remoteApprovable ? 'rc-cat-ok' : 'rc-cat-high'}`}>
                  {item.remoteApprovable ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}
                  <span>{CATEGORY_LABEL[item.category] || item.category}</span>
                </span>
              </div>
              {item.explanation && <p className="rc-muted rc-approval-exp">{item.explanation}</p>}
              {item.detail && <pre className="rc-approval-detail">{item.detail}</pre>}

              {item.remoteApprovable ? (
                <div className="rc-approval-actions">
                  <button
                    type="button"
                    className="rc-btn-secondary"
                    disabled={busyId === item.requestId}
                    onClick={() => void handle(item.requestId, 'deny')}
                  >
                    拒绝
                  </button>
                  <button
                    type="button"
                    className="rc-btn-secondary rc-btn-equal-allow"
                    disabled={busyId === item.requestId}
                    onClick={() => void handle(item.requestId, 'allow_once')}
                  >
                    允许一次
                  </button>
                </div>
              ) : (
                <div className="rc-desktop-only-note">
                  {item.desktopOnlyReason || '高危操作仅允许在桌面端确认'}
                </div>
              )}
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
