import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Check,
  ChevronRight,
  Copy,
  RefreshCw,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { PreferenceGroup } from '../../shared/settings/PreferenceGroup';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import type {
  TeamEngineHealthResult,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamEnginePreference,
  TeamEngineReasoning,
  TeamSettings,
} from '../../types/team';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { copyTeamText, resolveEngineInstallAction } from './team-display';
import './styles/team-settings.css';

const REASONING_OPTIONS: Array<{ value: TeamEngineReasoning; label: string }> = [
  { value: 'default', label: '沿用 CLI 默认' },
  { value: 'off', label: '关闭思考' },
  { value: 'low', label: 'Low（轻量）' },
  { value: 'medium', label: 'Medium（均衡）' },
  { value: 'high', label: 'High（深入）' },
  { value: 'max', label: 'Max（最高）' },
];

const PERMISSION_OPTIONS: Array<{ value: TeamEnginePermissionMode; label: string }> = [
  { value: 'cli_default', label: '沿用 CLI 默认权限' },
  { value: 'workspace_auto', label: '工作区自动编辑' },
  { value: 'full_auto', label: 'Worktree 全自动' },
];

const PROTOCOL_LABEL: Record<string, string> = {
  builtin: 'Pi Durable 内置',
  acp: 'ACP 协议',
  'stream-json': 'Stream JSON',
  pty: '交互终端 PTY',
};

function defaultEnginePref(): TeamEnginePreference {
  return {
    enabled: true,
    defaultModel: '',
    defaultReasoning: 'default',
    defaultPermissionMode: 'cli_default',
    extraArgs: '',
    binaryOverride: '',
  };
}

function isSameEnginePref(a: TeamEnginePreference, b: TeamEnginePreference): boolean {
  return a.enabled === b.enabled
    && a.defaultModel.trim() === b.defaultModel.trim()
    && a.defaultReasoning === b.defaultReasoning
    && a.defaultPermissionMode === b.defaultPermissionMode
    && a.extraArgs.trim() === b.extraArgs.trim()
    && a.binaryOverride.trim() === b.binaryOverride.trim();
}

export function TeamEnginesSettings({
  onOpenOrchestration,
}: {
  onOpenOrchestration?: () => void;
}) {
  const toast = useToast();
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [settings, setSettings] = useState<TeamSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, TeamEnginePreference>>({});
  const [savingId, setSavingId] = useState<string>('');
  const [probingId, setProbingId] = useState<string>('');
  const [healthMap, setHealthMap] = useState<Record<string, TeamEngineHealthResult>>({});
  const [copiedCmd, setCopiedCmd] = useState<string>('');

  const loadAll = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setScanning(true);
    else setLoading(true);
    try {
      const [engineList, overview] = await Promise.all([
        window.piApi.teamEngines({ forceRefresh }),
        window.piApi.teamOverview(),
      ]);
      setEngines(engineList);
      setSettings(overview.settings);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setLoading(false);
      setScanning(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (!copiedCmd) return;
    const timer = setTimeout(() => setCopiedCmd(''), 1600);
    return () => clearTimeout(timer);
  }, [copiedCmd]);

  const officialEngines = useMemo(
    () => engines.filter((e) => e.group !== 'custom'),
    [engines],
  );
  const installedEngines = useMemo(
    () => officialEngines.filter((e) => e.available),
    [officialEngines],
  );
  const uninstalledEngines = useMemo(
    () => officialEngines.filter((e) => !e.available),
    [officialEngines],
  );

  function getSavedPref(engineId: string): TeamEnginePreference {
    return {
      ...defaultEnginePref(),
      ...(settings?.engines?.[engineId] || {}),
    };
  }

  function getDraft(engineId: string): TeamEnginePreference {
    return drafts[engineId] || getSavedPref(engineId);
  }

  function patchDraft(engineId: string, patch: Partial<TeamEnginePreference>) {
    setDrafts((current) => ({
      ...current,
      [engineId]: {
        ...(current[engineId] || getSavedPref(engineId)),
        ...patch,
      },
    }));
  }

  async function toggleEnabled(engineId: string, nextEnabled: boolean) {
    if (engineId === 'pi-studio') return;
    const prev = getSavedPref(engineId);
    const updatedPref = { ...prev, enabled: nextEnabled };
    try {
      const next = await window.piApi.teamSaveSettings({
        engines: {
          [engineId]: updatedPref,
        },
      });
      setSettings(next);
      setDrafts((current) => (current[engineId] ? { ...current, [engineId]: updatedPref } : current));
      toast.success(nextEnabled ? `已启用 ${ENGINE_META[engineId]?.shortName || engineId}` : `已停用 ${ENGINE_META[engineId]?.shortName || engineId}`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function saveEngineDraft(engineId: string) {
    const draft = getDraft(engineId);
    const prevOverride = getSavedPref(engineId).binaryOverride;
    setSavingId(engineId);
    try {
      const next = await window.piApi.teamSaveSettings({
        engines: { [engineId]: draft },
      });
      setSettings(next);
      setDrafts((current) => {
        const copy = { ...current };
        delete copy[engineId];
        return copy;
      });
      if (draft.binaryOverride.trim() !== prevOverride.trim()) {
        setHealthMap((current) => {
          const copy = { ...current };
          delete copy[engineId];
          return copy;
        });
        const refreshed = await window.piApi.teamEngines({ forceRefresh: true });
        setEngines(refreshed);
      }
      toast.success(`已保存 ${ENGINE_META[engineId]?.shortName || engineId} 引擎默认配置`);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSavingId('');
    }
  }

  async function handleProbe(engineId: string) {
    if (typeof window.piApi.teamProbeEngine !== 'function') return;
    setProbingId(engineId);
    try {
      const customBinary = getDraft(engineId).binaryOverride;
      const result = await window.piApi.teamProbeEngine(engineId, { customBinary });
      setHealthMap((current) => ({ ...current, [engineId]: result }));
      if (result.ok) {
        toast.success(`${ENGINE_META[engineId]?.shortName || engineId} 检测通过（${result.durationMs}ms）`);
      } else {
        toast.error(result.authDetail || '引擎自检未通过');
      }
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setProbingId('');
    }
  }

  function renderEngineRow(engine: TeamEngineInfo, installed: boolean) {
    const saved = getSavedPref(engine.id);
    const draft = getDraft(engine.id);
    const enabled = engine.id === 'pi-studio' ? true : saved.enabled;
    const isExpanded = expandedId === engine.id;
    const health = healthMap[engine.id];
    const isProbing = probingId === engine.id;
    const isSaving = savingId === engine.id;
    const installAction = resolveEngineInstallAction(engine);
    const hasDraftChanges = !isSameEnginePref(draft, saved);
    const mcpSupported = Boolean(engine.mcpInjection && engine.mcpInjection !== 'prompt_only');

    return (
      <div
        key={engine.id}
        className={`team-engine-row${!enabled && installed ? ' is-disabled' : ''}`}
      >
        <div className="team-engine-row-head">
          <div className="team-engine-row-main">
            <TeamEngineIcon engineId={engine.id} size={32} variant="framed" />
            <div className="team-engine-row-copy">
              <div className="team-engine-row-title">
                <strong>{engine.name}</strong>
                <span className="team-engine-tag">{ENGINE_META[engine.id]?.badge || engine.vendor}</span>
                {installed && engine.version && (
                  <span className="team-engine-tag">{engine.version}</span>
                )}
                {installed && (
                  <span className={`team-engine-tag${mcpSupported ? ' is-ok' : ''}`}>
                    {engine.id === 'pi-studio' ? '原生 Durable' : mcpSupported ? 'Team MCP' : '基础 CLI'}
                  </span>
                )}
                {health && (
                  <span
                    className={`team-engine-tag ${
                      health.ok
                        ? health.authStatus === 'ready'
                          ? 'is-ok'
                          : 'is-warn'
                        : 'is-error'
                    }`}
                    title={health.authDetail}
                  >
                    {health.ok
                      ? health.authStatus === 'ready'
                        ? `就绪 · ${health.durationMs}ms`
                        : `可执行 · ${health.durationMs}ms`
                      : '检测异常'}
                  </span>
                )}
              </div>
              <div className="team-engine-row-meta">
                {installed
                  ? (saved.defaultModel
                      ? `默认模型：${saved.defaultModel} · ${PROTOCOL_LABEL[engine.protocol] || engine.protocol}`
                      : `${PROTOCOL_LABEL[engine.protocol] || engine.protocol}${engine.binaryPath && engine.binaryPath !== 'builtin' ? ` · ${engine.binaryPath}` : ''}`)
                  : `${PROTOCOL_LABEL[engine.protocol] || engine.protocol} · ${engine.description || '安装后即可在团队中创建对应 AI 成员'}`}
              </div>
            </div>
          </div>

          <div className="team-engine-row-controls">
            {installed ? (
              <>
                <button
                  type="button"
                  className="team-engine-probe-btn"
                  disabled={isProbing}
                  onClick={() => void handleProbe(engine.id)}
                >
                  <Activity size={13} aria-hidden="true" />
                  <span>{isProbing ? '检测中…' : '自检'}</span>
                </button>
                {engine.id !== 'pi-studio' && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={`${enabled ? '停用' : '启用'} ${engine.name}`}
                    className={`switch ${enabled ? 'is-on' : ''}`}
                    onClick={() => void toggleEnabled(engine.id, !enabled)}
                  >
                    <span />
                  </button>
                )}
              </>
            ) : installAction.kind === 'command' ? (
              <button
                type="button"
                className="team-engine-install-cmd"
                title={`复制安装命令：${installAction.command}`}
                onClick={() => {
                  void copyTeamText(installAction.command).then((ok) => {
                    if (!ok) return;
                    setCopiedCmd(engine.id);
                    toast.success('已复制安装命令');
                  });
                }}
              >
                {copiedCmd === engine.id ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{installAction.command}</span>
              </button>
            ) : installAction.kind === 'note' ? (
              <span className="team-engine-install-note" title={installAction.hint}>
                {installAction.hint}
              </span>
            ) : null}
            {engine.id !== 'pi-studio' && (
              <button
                type="button"
                className={`team-engine-expand-btn${isExpanded ? ' is-open' : ''}`}
                aria-expanded={isExpanded}
                aria-label={`${isExpanded ? '收起' : '展开'} ${engine.name} 配置`}
                onClick={() => setExpandedId(isExpanded ? null : engine.id)}
              >
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {isExpanded && engine.id !== 'pi-studio' && (
          <div className="team-engine-drawer">
            {engine.binaryPath && (
              <div className="team-engine-path-row">
                <span>当前解析路径</span>
                <code title={engine.binaryPath}>{engine.binaryPath}</code>
              </div>
            )}
            {health && (
              <div className={`team-engine-health-note ${health.ok ? 'is-ok' : 'is-error'}`}>
                <Activity size={14} aria-hidden="true" />
                <span>{health.authDetail}</span>
              </div>
            )}
            <div className="team-engine-form-grid">
              <label className="team-engine-field">
                <span>默认模型（新建成员时预填，留空沿用 CLI 默认）</span>
                <input
                  value={draft.defaultModel}
                  placeholder="例如：claude-sonnet-4-6 / opencode-go/deepseek-v4.1-flash"
                  onChange={(e) => patchDraft(engine.id, { defaultModel: e.target.value })}
                />
              </label>
              <div className="team-engine-field">
                <span>默认思考强度</span>
                <Select
                  label={`${engine.name} 默认思考强度`}
                  value={draft.defaultReasoning}
                  onChange={(val) => patchDraft(engine.id, { defaultReasoning: val as TeamEngineReasoning })}
                  options={REASONING_OPTIONS}
                />
              </div>
              <div className="team-engine-field">
                <span>默认权限档位</span>
                <Select
                  label={`${engine.name} 默认权限档位`}
                  value={draft.defaultPermissionMode}
                  onChange={(val) => patchDraft(engine.id, { defaultPermissionMode: val as TeamEnginePermissionMode })}
                  options={PERMISSION_OPTIONS}
                />
              </div>
              <label className="team-engine-field">
                <span>自定义可执行文件路径（可选，未在 PATH 时指定）</span>
                <input
                  value={draft.binaryOverride}
                  placeholder="留空自动从本机 PATH 发现"
                  onChange={(e) => patchDraft(engine.id, { binaryOverride: e.target.value })}
                />
              </label>
              <label className="team-engine-field is-wide">
                <span>附加启动参数（Extra CLI Args，可选）</span>
                <input
                  value={draft.extraArgs}
                  placeholder="例如：--profile dev"
                  onChange={(e) => patchDraft(engine.id, { extraArgs: e.target.value })}
                />
              </label>
            </div>
            <div className="team-engine-drawer-foot">
              {hasDraftChanges && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setDrafts((current) => {
                    const copy = { ...current };
                    delete copy[engine.id];
                    return copy;
                  })}
                >
                  取消修改
                </button>
              )}
              <button
                type="button"
                className="primary-button"
                disabled={isSaving || !hasDraftChanges}
                onClick={() => void saveEngineDraft(engine.id)}
              >
                {isSaving ? '保存中…' : '保存默认配置'}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="team-settings-page">
      <SettingsPageHeader
        title="外部 CLI 引擎"
        iconName="terminal"
        iconPosition="end"
        meta={
          <>
            管理本机已安装的官方 Coding Agent CLI 启停、连通性自检与默认参数。协作桥接与并发策略可在
            {onOpenOrchestration ? (
              <>
                {' '}
                <button
                  type="button"
                  className="team-settings-inline-link"
                  onClick={onOpenOrchestration}
                >
                  团队编排
                </button>
                {' '}
              </>
            ) : '「团队编排」'}
            中统一配置。
          </>
        }
      />

      {loading ? (
        <LoadingState variant="section">正在探测本机官方 CLI 引擎…</LoadingState>
      ) : (
        <>
          <PreferenceGroup
            title={`已安装与可用（${installedEngines.length}）`}
            description="启用的引擎会出现在新建 AI 成员与快速派发选择器中；点击「自检」可验证可执行状态与登录环境。"
            actions={
              <button
                type="button"
                className="secondary-button team-settings-group-btn"
                disabled={scanning}
                onClick={() => void loadAll(true)}
              >
                <RefreshCw size={13} className={scanning ? 'spin' : undefined} aria-hidden="true" />
                <span>{scanning ? '扫描中…' : '重新扫描 CLI'}</span>
              </button>
            }
          >
            <div className="team-engine-list">
              {installedEngines.map((engine) => renderEngineRow(engine, true))}
            </div>
          </PreferenceGroup>

          {uninstalledEngines.length > 0 && (
            <PreferenceGroup
              title={`未安装 / 支持生态（${uninstalledEngines.length}）`}
              description="安装任意官方 CLI 后点击右上角重新扫描，或展开条目手动指定自定义可执行文件路径。"
            >
              <div className="team-engine-list">
                {uninstalledEngines.map((engine) => renderEngineRow(engine, false))}
              </div>
            </PreferenceGroup>
          )}
        </>
      )}
    </div>
  );
}
