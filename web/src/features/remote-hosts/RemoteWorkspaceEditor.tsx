import { useMemo, useRef, useState } from 'react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { Select } from '../../shared/ui/Select';
import { errorText } from '../../shared/lib/error-text';
import type { RemoteHost, RemoteWorkspace, RemoteWorkspaceInput } from '../../types/remote-hosts';

export function RemoteWorkspaceEditor({
  workspace,
  hosts,
  fixedHostId,
  onClose,
  onSaved,
}: {
  workspace?: RemoteWorkspace;
  hosts: RemoteHost[];
  fixedHostId?: string;
  onClose: () => void;
  onSaved: (saved: RemoteWorkspace) => void;
}) {
  const initialHostId = workspace?.hostId || fixedHostId || hosts[0]?.id || '';
  const initialHost = hosts.find((item) => item.id === initialHostId);
  const [hostId, setHostId] = useState(initialHostId);
  const [name, setName] = useState(workspace?.name || '');
  const [remotePath, setRemotePath] = useState(workspace?.remotePath || initialHost?.defaultWorkdir || '/srv/workspace');
  const [description, setDescription] = useState(workspace?.description || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hostOptions = useMemo(
    () => hosts.map((item) => ({ value: item.id, label: `${item.name} (${item.username}@${item.host})` })),
    [hosts],
  );

  const handleHostChange = (nextHostId: string) => {
    setHostId(nextHostId);
    if (!workspace) {
      const picked = hosts.find((item) => item.id === nextHostId);
      if (picked?.defaultWorkdir) setRemotePath(picked.defaultWorkdir);
    }
  };

  const handleSubmit = async () => {
    const trimmedPath = remotePath.trim();
    if (!trimmedPath.startsWith('/')) {
      setError('文件夹路径必须是以 / 开头的完整服务器路径，例如 /data/project');
      return;
    }
    const payload: RemoteWorkspaceInput = {
      ...(workspace?.id ? { id: workspace.id } : {}),
      hostId,
      name: name.trim(),
      remotePath: trimmedPath,
      description: description.trim(),
    };
    setBusy(true);
    setError(null);
    try {
      const saved = await window.piApi.remoteWorkspaceSave(payload);
      onSaved(saved);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  const initialSnapshotRef = useRef<string | null>(null);
  const currentSnapshot = useMemo(
    () => JSON.stringify({ hostId, name, remotePath, description }),
    [hostId, name, remotePath, description],
  );
  if (initialSnapshotRef.current === null) initialSnapshotRef.current = currentSnapshot;
  const dirty = currentSnapshot !== initialSnapshotRef.current;
  useSettingsDraftGuard({ label: workspace ? '编辑远程文件夹' : '添加远程文件夹', dirty, saving: busy });

  return (
    <SettingsDialog
      className="remote-workspace-editor-dialog"
      title={workspace ? '编辑远程文件夹' : '添加远程文件夹'}
      description="记录常用远程目录，方便直接浏览与编辑文件。"
      action="保存"
      busyAction="正在保存…"
      busy={busy}
      dirty={dirty}
      loading={false}
      unavailable={!hostId}
      error={error}
      onClose={onClose}
      onSubmit={() => { void handleSubmit(); }}
    >
      <div className="remote-form-sections">
        <section className="remote-form-section">
          <label className="remote-field">
            <span>名称</span>
            <input
              type="text"
              required
              placeholder="起个好记的名字，例如：官网代码目录"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>

          {!fixedHostId && (
            <label className="remote-field">
              <span>所属服务器</span>
              <Select
                value={hostId}
                options={hostOptions}
                onChange={handleHostChange}
                label="所属服务器"
              />
            </label>
          )}

          <label className="remote-field">
            <span>服务器文件夹路径</span>
            <input
              type="text"
              required
              placeholder="/data/projects/my-app"
              value={remotePath}
              onChange={(event) => setRemotePath(event.target.value)}
            />
            <small>请填写以 / 开头的完整路径；为防止误改系统文件，浏览和编辑仅限该文件夹内部。</small>
          </label>

          <label className="remote-field">
            <span>备注（可选）</span>
            <input
              type="text"
              placeholder="简单记录这个目录的用途"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
        </section>
      </div>
    </SettingsDialog>
  );
}
