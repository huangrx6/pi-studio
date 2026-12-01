import { CheckCircle2, Circle, Clock3, FileDiff, ListTodo, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import type { RemoteTodoItem, RemoteTurnDiff } from '../types.ts';

interface WorkDrawerProps {
  todos: RemoteTodoItem[];
  turnDiffs: RemoteTurnDiff[];
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

export function WorkDrawer({
  todos,
  turnDiffs,
  loading,
  onRefresh,
  onClose,
}: WorkDrawerProps) {
  const [tab, setTab] = useState<'todos' | 'diffs'>('todos');

  const files = turnDiffs.flatMap((turn) =>
    Array.isArray(turn.files) ? turn.files : []
  );

  return (
    <div className="rc-sheet-backdrop" onClick={onClose}>
      <div className="rc-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="任务与代码变更">
        <div className="rc-sheet-handle" />
        <div className="rc-sheet-header">
          <h2>会话工作区</h2>
          <div className="rc-sheet-header-actions">
            <button
              type="button"
              className="rc-icon-btn"
              onClick={onRefresh}
              disabled={loading}
              aria-label="刷新"
            >
              <RefreshCw size={16} className={loading ? 'rc-spin' : ''} />
            </button>
            <button type="button" className="rc-icon-btn" onClick={onClose} aria-label="关闭">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="rc-segment" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'todos'}
            className={`rc-segment-item ${tab === 'todos' ? 'active' : ''}`}
            onClick={() => setTab('todos')}
          >
            <ListTodo size={14} />
            <span>任务清单</span>
            {todos.length > 0 && <span className="rc-count-pill">{todos.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'diffs'}
            className={`rc-segment-item ${tab === 'diffs' ? 'active' : ''}`}
            onClick={() => setTab('diffs')}
          >
            <FileDiff size={14} />
            <span>本轮改动</span>
            {files.length > 0 && <span className="rc-count-pill">{files.length}</span>}
          </button>
        </div>

        <div className="rc-sheet-scroll">
          {tab === 'todos' ? (
            todos.length === 0 ? (
              <div className="rc-sheet-empty">当前会话暂无任务项</div>
            ) : (
              <div className="rc-todo-list">
                {todos.map((item, idx) => {
                  const status = String(item.status || (item.completed ? 'completed' : 'pending')).toLowerCase();
                  const done = status === 'done' || status === 'completed';
                  const inProgress = status === 'in_progress' || status === 'running';
                  const label = item.title || item.content || item.text || '未命名任务';
                  return (
                    <div key={item.id || idx} className={`rc-todo-row ${done ? 'done' : ''}`}>
                      <span className={`rc-todo-icon ${done ? 'done' : inProgress ? 'active' : ''}`}>
                        {done ? (
                          <CheckCircle2 size={16} />
                        ) : inProgress ? (
                          <Clock3 size={16} />
                        ) : (
                          <Circle size={16} />
                        )}
                      </span>
                      <span className="rc-todo-text">{label}</span>
                    </div>
                  );
                })}
              </div>
            )
          ) : files.length === 0 ? (
            <div className="rc-sheet-empty">当前会话暂无文件改动记录</div>
          ) : (
            <div className="rc-diff-list">
              {files.map((file, idx) => {
                const path = file.path || file.filePath || '未知文件';
                const add = Number(file.additions) || 0;
                const del = Number(file.deletions) || 0;
                return (
                  <div key={`${path}-${idx}`} className="rc-diff-row">
                    <span className="rc-diff-path">{path}</span>
                    <span className="rc-diff-stats">
                      {add > 0 && <span className="rc-diff-add">+{add}</span>}
                      {del > 0 && <span className="rc-diff-del">-{del}</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
