import { FolderGit2, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { WorkspaceSummary } from '../types.ts';

interface NewConversationSheetProps {
  workspaces: WorkspaceSummary[];
  onCreate: (cwd: string, title: string) => Promise<void>;
  onClose: () => void;
}

export function NewConversationSheet({
  workspaces,
  onCreate,
  onClose,
}: NewConversationSheetProps) {
  const [selectedCwd, setSelectedCwd] = useState(workspaces[0]?.cwd || '');
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedCwd) {
      setError('请选择一个工作区');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await onCreate(selectedCwd, title.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建会话失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="rc-sheet-backdrop" onClick={onClose}>
      <div className="rc-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="新建会话">
        <div className="rc-sheet-handle" />
        <div className="rc-sheet-header">
          <h2>新建会话</h2>
          <button type="button" className="rc-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <form className="rc-form" onSubmit={handleSubmit}>
          <div className="rc-field">
            <span className="rc-field-label">选择桌面工作区</span>
            {workspaces.length === 0 ? (
              <div className="rc-sheet-empty">暂无可用工作区，请先在桌面端打开一个项目</div>
            ) : (
              <div className="rc-ws-picker">
                {workspaces.map((ws) => (
                  <button
                    key={ws.cwd}
                    type="button"
                    className={`rc-ws-option ${selectedCwd === ws.cwd ? 'active' : ''}`}
                    onClick={() => setSelectedCwd(ws.cwd)}
                  >
                    <FolderGit2 size={16} className="rc-ws-icon" />
                    <div className="rc-ws-meta">
                      <div className="rc-ws-name">{ws.name}</div>
                      <div className="rc-ws-path">{ws.cwd}</div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="rc-field">
            <span className="rc-field-label">会话标题（可选）</span>
            <input
              type="text"
              placeholder="留空默认「新会话」"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              disabled={submitting}
            />
          </label>

          {error && <div className="rc-alert rc-alert-error">{error}</div>}

          <button
            type="submit"
            className="rc-btn-primary rc-btn-full"
            disabled={submitting || !selectedCwd}
          >
            <Plus size={16} />
            <span>{submitting ? '正在创建…' : '创建并进入会话'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
