import { useMemo, useState } from 'react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { Select } from '../../shared/ui/Select';
import { errorText } from '../../shared/lib/error-text';
import type {
  RemoteHost,
  RemotePlacementActionResult,
  RemotePlacementDriver,
} from '../../types/remote-hosts';

const DRIVER_OPTIONS: Array<{ value: RemotePlacementDriver; label: string }> = [
  { value: 'claude', label: 'Claude Code CLI' },
  { value: 'codex', label: 'Codex CLI' },
  { value: 'opencode', label: 'OpenCode CLI' },
  { value: 'pi', label: 'Pi CLI' },
  { value: 'custom', label: '自定义命令' },
];

export function RemotePlacementLaunchDialog({
  hosts,
  fixedHostId,
  onClose,
  onResult,
}: {
  hosts: RemoteHost[];
  fixedHostId?: string;
  onClose: () => void;
  onResult: (result: RemotePlacementActionResult, input: {
    hostId: string;
    taskTitle: string;
    driver: RemotePlacementDriver;
    workdir: string;
    command: string;
    forceTakeover: boolean;
    allowStaleBase: boolean;
  }) => void;
}) {
  const initialHostId = fixedHostId || hosts[0]?.id || '';
  const initialHost = hosts.find((item) => item.id === initialHostId);
  const [hostId, setHostId] = useState(initialHostId);
  const [driver, setDriver] = useState<RemotePlacementDriver>('claude');
  const [taskTitle, setTaskTitle] = useState('');
  const [workdir, setWorkdir] = useState(initialHost?.defaultWorkdir || '');
  const [command, setCommand] = useState('');
  const [forceTakeover, setForceTakeover] = useState(false);
  const [allowStaleBase, setAllowStaleBase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hostOptions = useMemo(
    () => hosts.map((item) => ({ value: item.id, label: `${item.name} (${item.username}@${item.host})` })),
    [hosts],
  );

  const handleHostChange = (nextId: string) => {
    setHostId(nextId);
    const picked = hosts.find((item) => item.id === nextId);
    if (picked?.defaultWorkdir) setWorkdir(picked.defaultWorkdir);
  };

  const handleSubmit = async () => {
    const input = {
      hostId,
      taskTitle: taskTitle.trim(),
      driver,
      workdir: workdir.trim(),
      command: command.trim(),
      forceTakeover,
      allowStaleBase,
    };
    setBusy(true);
    setError(null);
    try {
      const res = await window.piApi.remotePlacementLaunch(input);
      if (res.ok || res.challenge) {
        onResult(res, input);
      } else {
        setError(res.message || '启动后台任务失败');
        setBusy(false);
      }
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <SettingsDialog
      wide
      className="remote-placement-launch-dialog"
      title="新建后台任务"
      description="在远程服务器启动命令行或 AI 任务并实时查看输出。"
      action="立即运行"
      busyAction="正在启动任务…"
      busy={busy}
      loading={false}
      unavailable={!hostId || !taskTitle.trim() || !command.trim()}
      error={error}
      onClose={onClose}
      onSubmit={() => { void handleSubmit(); }}
    >
      <div className="remote-form-sections">
        <section className="remote-form-section">
          <h3>任务信息</h3>
          <div className="remote-editor-grid">
            <label className="remote-field">
              <span>任务名称</span>
              <input
                type="text"
                required
                placeholder="例如：帮我检查并修复测试报错"
                value={taskTitle}
                onChange={(event) => setTaskTitle(event.target.value)}
              />
            </label>

            <label className="remote-field">
              <span>使用的工具</span>
              <Select
                value={driver}
                options={DRIVER_OPTIONS}
                onChange={(value) => setDriver(value as RemotePlacementDriver)}
                label="使用的工具"
              />
            </label>
          </div>

          <div className="remote-editor-grid">
            {!fixedHostId && (
              <label className="remote-field">
                <span>运行服务器</span>
                <Select
                  value={hostId}
                  options={hostOptions}
                  onChange={handleHostChange}
                  label="运行服务器"
                />
              </label>
            )}

            <label className="remote-field">
              <span>执行目录（可选）</span>
              <input
                type="text"
                placeholder="例如：/data/projects/my-app"
                value={workdir}
                onChange={(event) => setWorkdir(event.target.value)}
              />
            </label>
          </div>
        </section>

        <section className="remote-form-section">
          <h3>执行命令与安全选项</h3>
          <label className="remote-field">
            <span>要在服务器上执行的命令</span>
            <textarea
              rows={3}
              required
              placeholder="例如：claude -p '检查并修复单测失败'"
              value={command}
              onChange={(event) => setCommand(event.target.value)}
            />
            <small>任务会在服务器后台独立运行，关闭当前页面也不会中断。</small>
          </label>

          <label className="remote-fp-checkbox">
            <input
              type="checkbox"
              checked={allowStaleBase}
              onChange={(event) => setAllowStaleBase(event.target.checked)}
            />
            <span>即使服务器上的代码落后最新版本较多，也继续执行</span>
          </label>

          <label className="remote-fp-checkbox">
            <input
              type="checkbox"
              checked={forceTakeover}
              onChange={(event) => setForceTakeover(event.target.checked)}
            />
            <span>如果这台服务器正被你的另一台电脑控制，强制切换为由本机接管</span>
          </label>
        </section>
      </div>
    </SettingsDialog>
  );
}
