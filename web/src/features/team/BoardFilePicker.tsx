import { useEffect, useRef, useState } from 'react';
import { Check, FileCode2, FolderSearch, Paperclip, Search, Upload } from 'lucide-react';
import type { ComposerFile } from '../../types/chat-types';
import type { BoardFileRef } from '../../types/team';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';

export async function pickLocalBoardFiles(): Promise<BoardFileRef[]> {
  if (!window.piApi?.pickAttachments) return [];
  const res = await window.piApi.pickAttachments({});
  const out: BoardFileRef[] = [];
  for (const item of res?.attachments || []) {
    if (item.kind === 'image' && item.data && window.piApi.saveUpload) {
      const saved = await window.piApi.saveUpload({
        name: item.name,
        mime: item.mime || 'image/png',
        data: item.data,
      });
      out.push({
        kind: 'attachment',
        path: saved.path,
        name: saved.name || item.name,
        marker: saved.marker,
      });
    } else if (item.path) {
      out.push({
        kind: 'attachment',
        path: item.path,
        name: item.name || item.path.split('/').pop() || item.path,
        marker: item.marker,
      });
    }
  }
  return out;
}

export function mergeBoardFiles(existing: readonly BoardFileRef[], incoming: readonly BoardFileRef[], limit = 16): BoardFileRef[] {
  const seen = new Set<string>();
  const out: BoardFileRef[] = [];
  for (const item of [...existing, ...incoming]) {
    if (out.length >= limit) break;
    const key = `${item.kind}:${item.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function splitFileDisplay(path: string): { name: string; dir: string } {
  const normalized = path.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx < 0) return { name: normalized, dir: '' };
  return { name: normalized.slice(idx + 1), dir: normalized.slice(0, idx) };
}

export function useWorkspaceFileSearch(cwd: string | undefined, query: string, active: boolean) {
  const [files, setFiles] = useState<ComposerFile[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!active || !cwd || !window.piApi?.searchFiles) {
      setFiles([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void window.piApi.searchFiles({ cwd, query: query.trim() })
        .then(res => {
          if (cancelled) return;
          const items = (res?.files || [])
            .filter(item => item.type === 'file' || item.type === 'directory')
            .slice(0, 40);
          setFiles(items);
        })
        .catch(() => {
          if (!cancelled) setFiles([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, query.trim() ? 110 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cwd, query, active]);

  return { files, loading };
}

export function BoardFilePickerButton({
  cwd,
  files,
  disabled = false,
  onChange,
}: {
  cwd?: string;
  files: BoardFileRef[];
  disabled?: boolean;
  onChange: (next: BoardFileRef[]) => void;
}) {
  const toast = useToast();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState(false);
  const { files: results, loading } = useWorkspaceFileSearch(cwd, query, open);

  useEffect(() => {
    if (!open) return;
    window.requestAnimationFrame(() => inputRef.current?.focus());
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const selectedSet = new Set(files.filter(f => f.kind === 'workspace').map(f => f.path));

  const toggleWorkspaceFile = (filePath: string) => {
    if (selectedSet.has(filePath)) {
      onChange(files.filter(f => !(f.kind === 'workspace' && f.path === filePath)));
    } else {
      const { name } = splitFileDisplay(filePath);
      onChange(mergeBoardFiles(files, [{ kind: 'workspace', path: filePath, name }]));
    }
  };

  const handlePickLocal = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const picked = await pickLocalBoardFiles();
      if (picked.length) {
        onChange(mergeBoardFiles(files, picked));
        setOpen(false);
      }
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setPicking(false);
    }
  };

  return (
    <div className="board-file-picker" ref={rootRef} data-has-files={files.length > 0 ? 'true' : undefined}>
      <button
        type="button"
        className="board-file-trigger"
        disabled={disabled}
        aria-expanded={open}
        title="引用当前项目文件或添加本地文件（输入框中也支持输入 @ 快速搜索）"
        onClick={() => setOpen(v => !v)}
      >
        <Paperclip size={14} />
        <span>{files.length > 0 ? `文件 · ${files.length}` : '文件'}</span>
      </button>

      {open && (
        <div className="board-file-popover" role="dialog" aria-label="引用项目文件或本地附件">
          {cwd ? (
            <>
              <div className="board-file-search">
                <Search size={13} aria-hidden="true" />
                <input
                  ref={inputRef}
                  type="text"
                  value={query}
                  placeholder="搜索当前项目文件…"
                  aria-label="搜索当前项目文件"
                  onChange={e => setQuery(e.target.value)}
                />
              </div>
              <ul className="board-file-list" role="listbox" aria-label="项目文件列表">
                {loading && results.length === 0 ? (
                  <li className="board-file-empty">正在搜索项目文件…</li>
                ) : results.length === 0 ? (
                  <li className="board-file-empty">
                    <FolderSearch size={14} />
                    <span>{query.trim() ? '未找到匹配的项目文件' : '当前项目暂无可引用文件'}</span>
                  </li>
                ) : results.map(item => {
                  const checked = selectedSet.has(item.path);
                  const { name, dir } = splitFileDisplay(item.path);
                  return (
                    <li key={item.path}>
                      <button
                        type="button"
                        className={`board-file-row${checked ? ' is-selected' : ''}`}
                        aria-selected={checked}
                        title={item.path}
                        onClick={() => toggleWorkspaceFile(item.path)}
                      >
                        <span className="board-file-check" aria-hidden="true">
                          {checked && <Check size={11} />}
                        </span>
                        <FileCode2 size={13} className="board-file-icon" aria-hidden="true" />
                        <span className="board-file-meta">
                          <span className="board-file-name">{name}</span>
                          {dir && <span className="board-file-dir">{dir}</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <div className="board-file-empty">当前线程未绑定项目目录</div>
          )}

          <div className="board-file-popover-footer">
            <button
              type="button"
              className="board-file-local-btn"
              disabled={picking}
              onClick={() => void handlePickLocal()}
            >
              <Upload size={13} />
              <span>{picking ? '正在读取…' : '从电脑选择本地文件 / 图片…'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
