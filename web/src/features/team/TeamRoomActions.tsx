import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { errorText } from '../../shared/lib/error-text';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { useToast } from '../../shared/ui/Toast';

export function TeamRoomActions({
  cwd,
  roomId,
  name,
  onAfterDelete,
}: {
  cwd: string;
  roomId: string;
  name: string;
  onAfterDelete?: () => void;
}) {
  const toast = useToast();
  const surfaceActive = useSurfaceActive();
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const interacting = Boolean(position || renaming || confirmingDelete || busy);

  useEffect(() => {
    if (!surfaceActive) setPosition(null);
  }, [surfaceActive]);

  // Listen for right-click context menu events dispatched on the parent row shell.
  useEffect(() => {
    const shell = triggerRef.current?.closest('.sidebar-row-shell');
    if (!shell) return undefined;
    const onOpenContext = (event: Event) => {
      const detail = (event as CustomEvent<{ x: number; y: number }>).detail;
      if (!detail || busy) return;
      setError(null);
      setPosition({
        left: Math.max(8, Math.min(detail.x, window.innerWidth - 208)),
        top: Math.max(8, detail.y),
      });
    };
    shell.addEventListener('pi:open-sidebar-context-menu', onOpenContext);
    return () => shell.removeEventListener('pi:open-sidebar-context-menu', onOpenContext);
  }, [busy]);

  useLayoutEffect(() => {
    if (!position || !menuRef.current) return;
    const box = menuRef.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(position.left, window.innerWidth - box.width - 8));
    const top = Math.max(8, Math.min(position.top, window.innerHeight - box.height - 8));
    if (left !== position.left || top !== position.top) {
      setPosition({ left, top });
      return;
    }
    const first = menuRef.current.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, [position]);

  useEffect(() => {
    if (!position) return undefined;
    const onOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) {
        setPosition(null);
      }
    };
    const onClose = () => setPosition(null);
    document.addEventListener('pointerdown', onOutside);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [position]);

  function openMenuFromButton() {
    const btn = triggerRef.current;
    if (!btn || busy) return;
    const rect = btn.getBoundingClientRect();
    setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 208)), top: rect.bottom + 5 });
  }

  async function handleRename(dismiss: (finish: () => void) => Promise<void>) {
    const nextName = value.trim();
    if (!nextName || busy) return;
    setBusy(true);
    setError(null);
    try {
      await window.piApi.teamRenameRoom(cwd, roomId, nextName);
      toast.success('群聊已重命名');
      await dismiss(() => setRenaming(false));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(dismiss: (finish: () => void) => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await window.piApi.teamDeleteRoom(cwd, roomId);
      toast.success(`已删除群聊「${name}」`);
      await dismiss(() => setConfirmingDelete(false));
      onAfterDelete?.();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`sidebar-row-actions ${interacting ? 'is-open' : ''}`} data-interaction-active={interacting || undefined}>
      <button
        ref={triggerRef}
        type="button"
        disabled={busy}
        title="更多操作"
        aria-label={`${name}的更多操作`}
        aria-haspopup="menu"
        aria-controls={position ? menuId : undefined}
        aria-expanded={Boolean(position)}
        onClick={(event) => {
          event.stopPropagation();
          if (position) setPosition(null);
          else openMenuFromButton();
        }}
      >
        <MoreHorizontal />
      </button>
      <button
        type="button"
        disabled={busy}
        title="删除群聊"
        aria-label={`删除群聊：${name}`}
        onClick={(event) => {
          event.stopPropagation();
          setPosition(null);
          setError(null);
          setConfirmingDelete(true);
        }}
      >
        <Trash2 />
      </button>

      {surfaceActive && position && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className="sidebar-action-menu"
          role="menu"
          aria-label={`群聊 ${name} 的操作`}
          style={position}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setPosition(null);
            }
          }}
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setPosition(null);
              setValue(name);
              setError(null);
              setRenaming(true);
            }}
          >
            <Pencil />
            重命名群聊
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="is-danger"
            onClick={() => {
              setPosition(null);
              setError(null);
              setConfirmingDelete(true);
            }}
          >
            <Trash2 />
            删除群聊
          </button>
        </div>,
        document.body,
      )}

      {renaming && createPortal(
        <SettingsDialog
          title="重命名群聊"
          action="保存"
          busy={busy}
          loading={false}
          error={error}
          onClose={() => { setRenaming(false); setError(null); }}
          onSubmit={(dismiss) => void handleRename(dismiss)}
        >
          <label className="sidebar-rename-field">
            群聊名称
            <input required maxLength={100} value={value} onChange={(event) => setValue(event.target.value)} />
          </label>
        </SettingsDialog>,
        document.body,
      )}

      {confirmingDelete && createPortal(
        <SettingsDialog
          title="删除这个团队群聊？"
          description="将永久删除该群聊及频道内的聊天消息；已关联的看板任务会保留在协作看板中。此操作无法恢复。"
          action="删除群聊"
          busy={busy}
          loading={false}
          error={error}
          onClose={() => { setConfirmingDelete(false); setError(null); }}
          onSubmit={(dismiss) => void handleDelete(dismiss)}
        >
          <p className="sidebar-confirm-name">{name}</p>
        </SettingsDialog>,
        document.body,
      )}
    </div>
  );
}
