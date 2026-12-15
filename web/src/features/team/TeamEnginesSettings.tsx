import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  RefreshCw,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import type { HarnessProfile } from '../../types/harness-types';
import type {
  TeamEngineHealthResult,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamEnginePreference,
  TeamSettings,
} from '../../types/team';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { copyTeamText, resolveEngineInstallAction } from './team-display';
import '../agents/styles/agents-settings.css';
import './styles/team-settings.css';

import { ThreadModelPicker } from './ThreadModelPicker';

const PERMISSION_OPTIONS: Array<{ value: TeamEnginePermissionMode; label: string }> = [
  { value: 'cli_default', label: '沿用工具默认权限' },
  { value: 'workspace_auto', label: '工作区自动编辑' },
  { value: 'full_auto', label: '独立副本全自动' },
];

const PROTOCOL_LABEL: Record<string, string> = {
  durable: 'Weave 内置',
  builtin: 'Weave 内置',
  acp: '常驻连接',
  'stream-json': '标准协议',
  pty: '终端模式',
};

function defaultEnginePref(): TeamEnginePreference {
  return {
    enabled: true,
    defaultModel: '',
    defaultReasoning: 'default',
    defaultPermissionMode: 'cli_default',
    harnessProfileId: '',
    extraArgs: '',
    binaryOverride: '',
  };
}

function isSameEnginePref(a: TeamEnginePreference, b: TeamEnginePreference): boolean {
  return a.enabled === b.enabled
    && a.defaultModel.trim() === b.defaultModel.trim()
    && a.defaultReasoning === b.defaultReasoning
    && a.defaultPermissionMode === b.defaultPermissionMode
    && (a.harnessProfileId || '').trim() === (b.harnessProfileId || '').trim()
    && a.extraArgs.trim() === b.extraArgs.trim()
    && a.binaryOverride.trim() === b.binaryOverride.trim();
}

export function TeamEnginesSettings({
  onOpenOrchestration,
  embedded = false,
}: {
  onOpenOrchestration?: () => void;
  embedded?: boolean;
}) {
  const toast = useToast();
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [settings, setSettings] = useState<TeamSettings | null>(null);
  const [harnessProfiles, setHarnessProfiles] = useState<HarnessProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [uninstalledOpen, setUninstalledOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, TeamEnginePreference>>({});
  const [savingId, setSavingId] = useState<string>('');
  const [probingId, setProbingId] = useState<string>('');
  const [healthMap, setHealthMap] = useState<Record<string, TeamEngineHealthResult>>({});
  const [copiedCmd, setCopiedCmd] = useState<string>('');

  const loadAll = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setScanning(true);
    else setLoading(true);
    try {
      const [engineList, nextSettings, harnessSnapshot] = await Promise.all([
        window.piApi.teamEngines({ forceRefresh }),
        window.piApi.teamSettings(),
        window.piApi.harnessSettings?.('').catch(() => null),
      ]);
      setEngines(engineList);
      setSettings(nextSettings);
      if (harnessSnapshot?.profiles) setHarnessProfiles(harnessSnapshot.profiles);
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
    const mcpSupported = Boolean(
      (engine.mcpInjection && engine.mcpInjection !== 'prompt_only') || engine.acpAvailable,
    );
    const effectiveProtocolLabel = engine.id === 'pi-studio'
      ? 'Weave 内置'
      : installed && engine.acpAvailable
        ? (engine.acpMode === 'bridge' ? 'ACP 桥接' : 'ACP 常驻')
        : (PROTOCOL_LABEL[engine.protocol] || engine.protocol);

    const subtitle = (() => {
      if (!installed) {
        return engine.description || '安装后即可在角色管理与新建任务中使用';
      }
      if (engine.id === 'pi-studio') {
        return '内置引擎 · 使用「模型配置」中的默认模型';
      }
      const vendor = ENGINE_META[engine.id]?.badge || engine.vendor;
      const parts: string[] = [];
      if (saved.defaultModel) {
        parts.push(`默认模型：${saved.defaultModel}`);
      } else if (vendor && vendor !== '外部' && vendor !== '内置') {
        parts.push(vendor);
      }
      if (engine.acpAvailable) parts.push('支持实时常驻');
      if (mcpSupported) parts.push('支持团队协作');
      if (!parts.length) parts.push('已就绪');
      return parts.join(' · ');
    })();

    return (
      <div
        key={engine.id}
        className={`engines-deck-item${!enabled && installed ? ' is-disabled' : ''}`}
      >
        <div className="agents-deck-row engines-deck-row">
          <span className="agents-row-badge" aria-hidden="true">
            <TeamEngineIcon engineId={engine.id} size={22} />
          </span>
          <div className="agents-row-copy">
            <div className="agents-row-head">
              <h3>{engine.name}</h3>
              {installed && engine.version && engine.id !== 'pi-studio' && (
                <span className="engines-version">v{engine.version.replace(/^v/i, '')}</span>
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
            <p title={engine.binaryPath && engine.binaryPath !== 'builtin' ? `${subtitle} (${engine.binaryPath})` : subtitle}>
              {subtitle}
            </p>
          </div>

          <div className="agents-row-controls engines-row-controls">
            {installed ? (
              <>
                <button
                  type="button"
                  className="agents-slot-link engines-probe-link"
                  disabled={isProbing}
                  onClick={() => void handleProbe(engine.id)}
                >
                  <Activity aria-hidden="true" />
                  <span>{isProbing ? '检测中…' : '检测'}</span>
                </button>
                {engine.id === 'pi-studio' ? (
                  <span className="engines-builtin-state">始终启用</span>
                ) : (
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
          <div className="team-engine-drawer engines-drawer">
            {engine.binaryPath && (
              <div className="team-engine-path-row">
                <span>可执行路径（{effectiveProtocolLabel}）</span>
                <code title={engine.binaryPath}>{engine.binaryPath}</code>
              </div>
            )}
            {installed && !engine.acpAvailable && engine.acpInstallHint && (
              <div className="team-engine-path-row">
                <span>可选 ACP 桥接</span>
                <code title="安装后可升级为 ACP 常驻会话与线程内权限审批">{engine.acpInstallHint}</code>
              </div>
            )}
            {health && (
              <div className={`team-engine-health-note ${health.ok ? 'is-ok' : 'is-error'}`}>
                <Activity size={14} aria-hidden="true" />
                <span>{health.authDetail}</span>
              </div>
            )}
            <div className="team-engine-form-grid">
              <div className="team-engine-field">
                <span>默认模型与思考强度</span>
                <ThreadModelPicker locked cwd="" label={engine.name + ' 默认模型'}
                  executors={[{ value: engine.id, engineId: engine.id, label: engine.name }]}
                  value={{ actor: engine.id, model: draft.defaultModel, reasoning: draft.defaultReasoning }}
                  onChange={next => patchDraft(engine.id, {
                    defaultModel: next.model, defaultReasoning: next.reasoning ?? 'default',
                  })} />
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
              <div className="team-engine-field">
                <span>附加提示词方案（可选）</span>
                <Select
                  label={`${engine.name} 附加提示词方案`}
                  value={draft.harnessProfileId || ''}
                  onChange={(val) => patchDraft(engine.id, { harnessProfileId: val })}
                  options={(() => {
                    const base = [
                      {
                        value: '',
                        label: '不追加（使用引擎自带提示词）',
                        description: '不额外注入自定义指令',
                      },
                      ...harnessProfiles.map((profile) => {
                        const text = profile.customInstructions.trim();
                        const disabled = profile.sections?.addendum === false;
                        return {
                          value: profile.id,
                          label: profile.name,
                          description: !text
                            ? '当前未填写附加指令'
                            : disabled
                              ? '该方案已关闭「自定义补充」开关'
                              : `追加附加指令 · ${text.length} 字`,
                        };
                      }),
                    ];
                    const selected = (draft.harnessProfileId || '').trim();
                    if (selected && !base.some((o) => o.value === selected)) {
                      base.push({
                        value: selected,
                        label: '原方案已删除（将不追加）',
                        description: '可重新选择或切回「不追加」',
                      });
                    }
                    return base;
                  })()}
                />
              </div>
              <label className="team-engine-field">
                <span>自定义程序路径（可选）</span>
                <input
                  value={draft.binaryOverride}
                  placeholder="留空则自动查找已安装的命令行工具"
                  onChange={(e) => patchDraft(engine.id, { binaryOverride: e.target.value })}
                />
              </label>
              <label className="team-engine-field is-wide">
                <span>附加启动参数（可选）</span>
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

  const defaultEngineOptions = useMemo(() => {
    const list: Array<{ value: string; label: string }> = [
      { value: '', label: '自动选择（优先已启用引擎）' },
    ];
    for (const engine of installedEngines) {
      const pref = settings?.engines?.[engine.id];
      if (engine.id !== 'pi-studio' && pref?.enabled === false) continue;
      list.push({
        value: engine.id,
        label: engine.id === 'pi-studio' ? 'Weave 内置' : engine.name,
      });
    }
    return list;
  }, [installedEngines, settings?.engines]);

  async function changeDefaultEngine(nextEngineId: string) {
    try {
      const updated = await window.piApi.teamSaveSettings({ defaultEngineId: nextEngineId });
      setSettings(updated);
      const picked = defaultEngineOptions.find((o) => o.value === nextEngineId)?.label || '自动选择';
      toast.success(`默认执行引擎已切换为 ${picked}`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  return (
    <div className={embedded ? 'agents-settings engines-settings-page is-embedded' : 'settings-preference-page agents-settings engines-settings-page'}>
      {!embedded && (
        <SettingsPageHeader
          title="执行引擎"
          iconName="terminal"
          iconPosition="end"
          meta={
            <>
              管理内置引擎与本机已安装的命令行 AI 工具；并发与代码隔离策略请在
              {onOpenOrchestration ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className="team-settings-inline-link"
                    onClick={onOpenOrchestration}
                  >
                    多任务与画板
                  </button>
                  {' '}
                </>
              ) : '「多任务与画板」'}
              中设置。
            </>
          }
        />
      )}

      {loading ? (
        <div className="settings-loading-card">
          <LoadingState variant="section">正在检测本机已安装引擎…</LoadingState>
        </div>
      ) : (
        <div className="agents-rig-stack">
          <section className="settings-preference-card agents-deck" aria-label="默认执行引擎">
            <div className="agents-deck-row">
              <span className="agents-row-badge" aria-hidden="true">
                <TeamEngineIcon engineId={settings?.defaultEngineId || 'pi-studio'} size={22} />
              </span>
              <div className="agents-row-copy">
                <div className="agents-row-head">
                  <h3>新建任务默认引擎</h3>
                </div>
                <p>在项目中新建画板且未指定角色时，优先使用该引擎。</p>
              </div>
              <div className="agents-row-controls">
                <Select
                  label="新建任务默认引擎"
                  value={settings?.defaultEngineId || ''}
                  options={defaultEngineOptions}
                  onChange={(val) => void changeDefaultEngine(val)}
                />
              </div>
            </div>
          </section>

          <div className="engines-section-bar">
            <span className="agents-deck-label">已安装 · {installedEngines.length}</span>
            <button
              type="button"
              className="agents-slot-link"
              disabled={scanning}
              onClick={() => void loadAll(true)}
            >
              <RefreshCw className={scanning ? 'spin' : undefined} aria-hidden="true" />
              <span>{scanning ? '扫描中…' : '重新扫描'}</span>
            </button>
          </div>

          <section className="settings-preference-card agents-deck" aria-label="已安装引擎">
            {installedEngines.map((engine) => renderEngineRow(engine, true))}
          </section>

          {uninstalledEngines.length > 0 && (
            <>
              <div className="engines-section-bar">
                <span className="agents-deck-label">未安装的其他引擎 · {uninstalledEngines.length}</span>
                <button
                  type="button"
                  className={`agents-slot-link agents-summary-toggle${uninstalledOpen ? ' is-open' : ''}`}
                  aria-expanded={uninstalledOpen}
                  onClick={() => setUninstalledOpen((open) => !open)}
                >
                  <span>{uninstalledOpen ? '收起' : '展开查看'}</span>
                  <ChevronDown aria-hidden="true" />
                </button>
              </div>
              {uninstalledOpen && (
                <section className="settings-preference-card agents-deck" aria-label="未安装引擎">
                  {uninstalledEngines.map((engine) => renderEngineRow(engine, false))}
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
