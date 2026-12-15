import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CalendarClock, Clock3, FolderOpen, Plus, Shield, X } from 'lucide-react';
import { DatePicker } from '../../shared/ui/DatePicker';
import { addPickerDays, todayIsoDay } from '../../shared/ui/date-picker';
import { errorText } from '../../shared/lib/error-text';
import { customIconBadgeSrc, type IconBadgeValue } from '../../shared/ui/IconBadge';
import { IconBadgePicker } from '../../shared/ui/IconBadgePicker';
import { Select } from '../../shared/ui/Select';
import { compactWorkspaceParent, shortenHomePath } from '../../shared/lib/workspace-path';
import { TimePicker } from '../../shared/ui/TimePicker';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import type { ModelOption } from '../../types/model-types';
import type {
  PlanCapabilityAllowMap,
  PlanMisfirePolicy,
  PlanRiskPreview,
  PlanSchedule,
  StudioPlan,
} from '../../types/plans';
import { localZone, stamp, weekdayNames, workingDays } from './plan-display';
import {
  defaultPlanBadgeFallback,
  getPlanIcon,
  isManagedPlanIconUrl,
  PLAN_ICON_PRESETS,
  removeManagedPlanIcon,
  setPlanIcon,
} from './plan-icons';

type Cadence = PlanSchedule['kind'] | 'workdays';
type PermissionMode = 'safe' | 'workspace' | 'custom';

const frequencies: { value: Cadence; label: string }[] = [
  { value: 'once', label: '仅一次' }, { value: 'daily', label: '每天' }, { value: 'workdays', label: '工作日' },
  { value: 'weekly', label: '每周' }, { value: 'monthly', label: '每月' }, { value: 'interval', label: '固定间隔' },
];
const monthDays = [
  { value: 'last', label: '最后一天' },
  ...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} 日` })),
];
const misfireOptions: { value: PlanMisfirePolicy; label: string; description: string }[] = [
  { value: 'coalesce', label: '合并补跑一次', description: '休眠或退出期间错过的多次执行合并补跑一次' },
  { value: 'skip', label: '跳过错过批次', description: '超过 5 分钟宽限期则直接跳过，等待下次到点' },
];
const permissionModeOptions: { value: PermissionMode; label: string; description: string }[] = [
  { value: 'safe', label: '安全模式（默认）', description: '仅允许本地读取与写入本次托管产出目录' },
  { value: 'workspace', label: '工作区模式', description: '允许项目工作目录写入与本地命令执行' },
  { value: 'custom', label: '自定义白名单', description: '按能力类别精细控制无人值守权限' },
];

const CUSTOM_CAPABILITIES: ReadonlyArray<{
  key: keyof PlanCapabilityAllowMap;
  label: string;
  hint: string;
}> = [
  { key: 'local_write', label: '工作目录写入', hint: '允许在工作目录创建或修改文件' },
  { key: 'external_read', label: '外部读取', hint: '允许网页浏览或只读外部 MCP 查询' },
  { key: 'shell', label: '命令执行（bash）', hint: '非 OS 级沙箱，可读取账户下全部可读文件' },
  { key: 'external_write', label: '外部写入', hint: '受规则 B 约束，含私有根+不可信输入时自动拦截' },
  { key: 'messaging', label: '消息发送', hint: '拦截时可引导生成草稿至产出目录' },
  { key: 'browser_interact', label: '浏览器交互', hint: '点击、输入或执行页面脚本' },
  { key: 'desktop_read', label: '桌面读取', hint: '读取窗口与屏幕截图（可能含敏感信息）' },
  { key: 'desktop_control', label: '桌面操控', hint: '模拟键鼠操控桌面应用' },
];

export function PlanEditor({ initial, quick, workspaces, currentWorkspace, onChooseWorkspace, onClose }: {
  quick?: boolean; initial: Partial<StudioPlan>; workspaces: { cwd: string; name: string }[]; currentWorkspace: string;
  onChooseWorkspace: () => Promise<string | null | undefined>; onClose: (saved?: boolean) => void;
}) {
  const [compact, setCompact] = useState(!!quick);
  const rule = initial.schedule;
  const initialPolicy = initial.permissionPolicy;
  const initialMode: PermissionMode = initialPolicy?.mode === 'workspace' || initialPolicy?.mode === 'custom'
    ? initialPolicy.mode
    : 'safe';

  const [name, setName] = useState(initial.name ?? '');
  const [prompt, setPrompt] = useState(initial.prompt ?? '');
  const [projectCwd, setProjectCwd] = useState<string>(() => {
    if (initial.id) return initial.projectCwd ?? '';
    if (initial.projectCwd !== undefined) return initial.projectCwd ?? '';
    if (initial.workspace) return workspaces.find((p) => p.cwd === initial.workspace)?.cwd || '';
    return workspaces.find((p) => p.cwd === currentWorkspace)?.cwd || '';
  });
  const [outputDir, setOutputDir] = useState(initial.outputDir ?? '');
  const [readRoots, setReadRoots] = useState<string[]>(Array.isArray(initial.readRoots) ? initial.readRoots : []);
  const [readRootDraft, setReadRootDraft] = useState('');
  const [modelRef, setModelRef] = useState(initial.modelRef ?? '');
  const [models, setModels] = useState<ModelOption[]>([]);
  const [misfirePolicy, setMisfirePolicy] = useState<PlanMisfirePolicy>(initial.misfirePolicy ?? 'coalesce');
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(initialMode);
  const [customAllow, setCustomAllow] = useState<PlanCapabilityAllowMap>(() => ({
    local_read: true,
    local_write: initialPolicy?.allow?.local_write ?? (initialMode !== 'custom'),
    orchestration: true,
    external_read: initialPolicy?.allow?.external_read ?? false,
    external_write: initialPolicy?.allow?.external_write ?? false,
    messaging: initialPolicy?.allow?.messaging ?? false,
    shell: initialPolicy?.allow?.shell ?? (initialMode === 'workspace'),
    browser_interact: initialPolicy?.allow?.browser_interact ?? false,
    browser_external: initialPolicy?.allow?.browser_external ?? false,
    desktop_read: initialPolicy?.allow?.desktop_read ?? false,
    desktop_control: initialPolicy?.allow?.desktop_control ?? false,
  }));
  const [draftFallback, setDraftFallback] = useState(initialPolicy?.draftFallback !== false);
  const [allowUnmanagedReadWithShell, setAllowUnmanagedReadWithShell] = useState(
    initialPolicy?.allowUnmanagedReadWithShell === true,
  );
  const [acknowledgeRisk, setAcknowledgeRisk] = useState(false);
  const [riskPreview, setRiskPreview] = useState<PlanRiskPreview | null>(null);

  const [cadence, setCadence] = useState<Cadence>(
    rule?.kind === 'weekly' && rule.days.join(',') === workingDays.join(',') ? 'workdays' : rule?.kind ?? 'daily',
  );
  const [days, setDays] = useState(rule?.kind === 'weekly' ? rule.days : [1]);
  const [monthDay, setMonthDay] = useState(String(rule?.kind === 'monthly' ? rule.day : 1));
  const [time, setTime] = useState(rule && 'time' in rule ? rule.time : '09:00');
  const [date, setDate] = useState(rule?.kind === 'once' ? rule.date : addPickerDays(todayIsoDay(), 1));
  const [minutes, setMinutes] = useState(String(rule?.kind === 'interval' ? rule.minutes : 60));
  const [endDate, setEndDate] = useState(rule?.endDate || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const [iconChoice, setIconChoice] = useState<IconBadgeValue | null>(() => getPlanIcon(initial.id));
  const initialCustomIconUrlRef = useRef<string>(customIconBadgeSrc(getPlanIcon(initial.id)));
  const stagedIconUrlsRef = useRef<string[]>([]);
  const zone = rule?.zone || localZone();

  const schedule = useMemo<PlanSchedule>(() => {
    const common = { zone, ...(endDate ? { endDate } : {}) };
    switch (cadence) {
      case 'once': return { kind: 'once', zone, time, date };
      case 'interval': return { ...common, kind: 'interval', minutes: Number(minutes) };
      case 'daily': return { ...common, kind: 'daily', time };
      case 'monthly': return { ...common, kind: 'monthly', day: monthDay === 'last' ? 'last' : Number(monthDay), time };
      default: return { ...common, kind: 'weekly', days: cadence === 'workdays' ? workingDays : days, time };
    }
  }, [cadence, time, date, minutes, days, monthDay, endDate, zone]);

  const permissionPolicy = useMemo(() => ({
    mode: permissionMode,
    ...(permissionMode === 'custom' ? { allow: customAllow } : {}),
    draftFallback,
    allowUnmanagedReadWithShell,
  }), [permissionMode, customAllow, draftFallback, allowUnmanagedReadWithShell]);

  useEffect(() => {
    let active = true;
    if (typeof window.piApi.models !== 'function') return;
    void window.piApi.models(projectCwd || undefined).then((catalog) => {
      if (!active || !catalog?.models) return;
      const enabledSet = catalog.enabled?.length ? new Set(catalog.enabled) : null;
      const list = enabledSet
        ? catalog.models.filter((item) => enabledSet.has(item.id))
        : catalog.models;
      setModels(list);
    }).catch(() => {
      if (active) setModels([]);
    });
    return () => { active = false; };
  }, [projectCwd]);

  useEffect(() => {
    let active = true;
    setPreview('');
    void window.piApi.planPreview(schedule, initial.id).then((at) => {
      const label = initial.status === 'paused' ? '现在恢复，首次执行' : '下次执行';
      if (active) setPreview(at ? `${label}${zone === localZone() ? '' : '（本机时间）'} · ${stamp(at)}` : '没有未来的执行时间');
    }).catch((cause) => { if (active) setPreview(errorText(cause)); });
    return () => { active = false; };
  }, [schedule, zone, initial.id, initial.status]);

  useEffect(() => {
    let active = true;
    if (typeof window.piApi.planRiskPreview !== 'function') return;
    const timer = window.setTimeout(() => {
      void window.piApi.planRiskPreview({
        projectCwd: projectCwd || null,
        workdir: projectCwd || '',
        outputDir,
        readRoots,
        prompt,
        modelRef,
        permissionPolicy,
      }).then((result) => {
        if (!active) return;
        setRiskPreview(result);
        // Auto-precheck only if the exact fingerprint was ALREADY acknowledged on this saved plan.
        if (initial.riskAckFingerprint && initial.riskAckFingerprint === result.fingerprint) {
          setAcknowledgeRisk(true);
        } else {
          setAcknowledgeRisk(false);
        }
      }).catch(() => {
        if (active) setRiskPreview(null);
      });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [projectCwd, initial.riskAckFingerprint, outputDir, readRoots, prompt, modelRef, permissionPolicy]);

  function addReadRoot(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return;
    setReadRoots((current) => (current.includes(trimmed) ? current : [...current, trimmed]));
    setReadRootDraft('');
  }

  async function pickDirectory(title: string, onPicked: (dir: string) => void) {
    try {
      const picked = typeof window.piApi.planPickDirectory === 'function'
        ? await window.piApi.planPickDirectory(title)
        : undefined;
      if (picked) onPicked(picked);
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  const shellRequestedWithReadRoots = readRoots.length > 0 && (
    permissionMode === 'workspace' || (permissionMode === 'custom' && Boolean(customAllow.shell))
  );
  const autoIconFallback = useMemo(
    () => defaultPlanBadgeFallback({ name, schedule }),
    [name, schedule],
  );
  const initialSnapshotRef = useRef<string | null>(null);
  const currentSnapshot = useMemo(
    () => JSON.stringify({
      name,
      prompt,
      projectCwd,
      outputDir,
      readRoots,
      modelRef,
      misfirePolicy,
      permissionPolicy,
      schedule,
      iconChoice,
    }),
    [name, prompt, projectCwd, outputDir, readRoots, modelRef, misfirePolicy, permissionPolicy, schedule, iconChoice],
  );
  if (initialSnapshotRef.current === null) {
    initialSnapshotRef.current = currentSnapshot;
  }
  const dirty = currentSnapshot !== initialSnapshotRef.current;
  useSettingsDraftGuard({ label: initial.id ? '编辑计划' : '新建计划', dirty, saving: busy });

  function handleCancelClose() {
    const toDiscard = stagedIconUrlsRef.current.splice(0);
    for (const url of toDiscard) {
      void removeManagedPlanIcon(url);
    }
    onClose();
  }

  async function pickCustomPlanIcon() {
    if (typeof window.piApi.planChooseIcon !== 'function') return null;
    const media = await window.piApi.planChooseIcon();
    if (media?.url) {
      stagedIconUrlsRef.current.push(media.url);
    }
    return media;
  }

  return (
    <SettingsDialog
      className="plan-editor"
      layout={compact ? 'sheet' : 'page'}
      sheetAnchor=".plan-detail-drawer"
      footerHint={compact && <button type="button" className="settings-outline" disabled={busy} onClick={() => setCompact(false)}>完整编辑</button>}
      title={initial.id ? '编辑计划' : '新建计划'}
      action={initial.id ? '保存更改' : '创建计划'}
      loading={false}
      busy={busy}
      dirty={dirty}
      error={error || null}
      unavailable={!name.trim() || !prompt.trim()}
      onClose={handleCancelClose}
      onSubmit={async (dismiss) => {
        setBusy(true); setError('');
        try {
          const savedId = await window.piApi.planSave({
            id: initial.id,
            name,
            prompt,
            projectCwd: projectCwd || null,
            outputDir,
            readRoots,
            modelRef,
            misfirePolicy,
            permissionPolicy,
            schedule,
            acknowledgeRisk: acknowledgeRisk && Boolean(riskPreview?.requiresConfirmation),
            ...(acknowledgeRisk && riskPreview?.fingerprint ? { riskAckFingerprint: riskPreview.fingerprint } : {}),
          });
          const resolvedId = savedId || initial.id;
          if (resolvedId) {
            setPlanIcon(resolvedId, iconChoice);
          }
          const finalUrl = customIconBadgeSrc(iconChoice);
          const staged = stagedIconUrlsRef.current.splice(0);
          for (const url of staged) {
            if (url !== finalUrl) {
              void removeManagedPlanIcon(url);
            }
          }
          if (isManagedPlanIconUrl(initialCustomIconUrlRef.current) && initialCustomIconUrlRef.current !== finalUrl) {
            void removeManagedPlanIcon(initialCustomIconUrlRef.current);
          }
          await dismiss(() => onClose(true));
        } catch (cause) {
          setBusy(false);
          setError(errorText(cause));
        }
      }}
    >
      <div className="plan-form">
        <section className="plan-editor-section" aria-labelledby="plan-basics-heading">
          <h3 id="plan-basics-heading">基本信息</h3>
          <div className="plan-form-pair">
            <label className="settings-field">
              <span>计划名称</span>
              <input required maxLength={100} value={name} placeholder="例如，工作日项目简报" onChange={(e) => setName(e.target.value)} />
            </label>
            {!compact && <div className="settings-field">
              <span>归属项目（可选）</span>
              <div className="plan-project-picker">
                <Select
                  label="归属项目"
                  value={projectCwd}
                  onChange={setProjectCwd}
                  options={[
                    { value: '', label: '独立计划（不关联项目）', description: '在托管隔离目录中运行，产出按次归档' },
                    ...workspaces.map((p) => ({
                      value: p.cwd,
                      label: p.name,
                      description: compactWorkspaceParent(p.cwd, p.name, workspaces) || undefined,
                      title: shortenHomePath(p.cwd),
                    })),
                  ]}
                />
                <button
                  type="button"
                  className="settings-outline"
                  aria-label="打开项目文件夹"
                  title="打开项目文件夹"
                  onClick={async () => {
                    try { const cwd = await onChooseWorkspace(); if (cwd) setProjectCwd(cwd); }
                    catch (cause) { setError(errorText(cause)); }
                  }}
                >
                  <FolderOpen size={16} />
                </button>
              </div>
            </div>}
          </div>

          {!compact && <label className="settings-field">
            <span>执行指令</span>
            <textarea
              required
              rows={3}
              maxLength={32000}
              value={prompt}
              placeholder={projectCwd ? '希望 Agent 在这个项目中完成什么？' : '希望 Agent 定期调研、整理或生成什么内容？'}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>}
        </section>

        <section className="plan-timing" aria-labelledby="plan-timing-heading">
          <h3 id="plan-timing-heading"><CalendarClock aria-hidden="true" />执行安排</h3>
          <div className="plan-form-pair">
            <div className="settings-field">
              <span>执行频率</span>
              <Select label="执行频率" options={frequencies} value={cadence} onChange={(v) => setCadence(v as Cadence)} />
            </div>
            {cadence === 'interval' ? (
              <label className="settings-field">
                <span>间隔分钟数</span>
                <input type="number" min="1" max="10080" required value={minutes} onChange={(e) => setMinutes(e.target.value)} />
              </label>
            ) : (
              <div className="settings-field">
                <span>执行时间</span>
                <TimePicker value={time} label="执行时间" onChange={setTime} />
              </div>
            )}
          </div>
          {cadence === 'weekly' && (
            <div className="plan-weekdays" role="group" aria-label="执行日">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-label={`星期${weekdayNames[d]}`}
                  aria-pressed={days.includes(d)}
                  onClick={() => setDays((current) => current.includes(d) ? current.filter((n) => n !== d) : [...current, d])}
                >
                  {weekdayNames[d]}
                </button>
              ))}
            </div>
          )}
          {cadence === 'monthly' && (
            <div className="settings-field">
              <span>每月执行日</span>
              <Select label="每月执行日" options={monthDays} value={monthDay} onChange={setMonthDay} />
              {Number(monthDay) >= 29 && <small>没有这一天的月份会跳过。</small>}
            </div>
          )}
          <div className="plan-form-pair">
            {cadence === 'once' ? (
              <div className="settings-field">
                <span>执行日期</span>
                <DatePicker value={date} label="执行日期" onChange={setDate} />
              </div>
            ) : (
              <div className="plan-end-date">
                <label>
                  <input
                    type="checkbox"
                    checked={!!endDate}
                    onChange={(e) => setEndDate(e.target.checked ? addPickerDays(todayIsoDay(), 30) : '')}
                  />
                  设置结束日期
                </label>
                {endDate && <DatePicker value={endDate} label="结束日期（含当天）" onChange={setEndDate} />}
              </div>
            )}
            <div className="settings-field">
              <span>错过执行策略</span>
              <Select
                label="错过执行策略"
                value={misfirePolicy}
                onChange={(v) => setMisfirePolicy(v as PlanMisfirePolicy)}
                options={misfireOptions}
              />
            </div>
          </div>
          <div className="plan-form-footnote" role="status">
            <Clock3 aria-hidden="true" />
            <div>
              <strong>{preview || '正在计算执行时间…'}</strong>
              <span>计划时区 {zone} · 运行开始时冻结配置快照</span>
            </div>
          </div>
        </section>
        {!compact && <>

        <section className="plan-editor-section plan-editor-appearance" aria-label="计划图标与配色">
          <IconBadgePicker
            label="计划图标与配色"
            value={iconChoice}
            onChange={setIconChoice}
            presets={PLAN_ICON_PRESETS}
            defaultIcon={autoIconFallback.icon}
            defaultColor={autoIconFallback.color}
            onPickCustomImage={typeof window.piApi.planChooseIcon === 'function' ? pickCustomPlanIcon : undefined}
            onError={(msg) => setError(msg)}
          />
        </section>

        <section className="plan-editor-section" aria-labelledby="plan-runtime-config-heading">
          <h3 id="plan-runtime-config-heading"><FolderOpen aria-hidden="true" />模型与目录边界</h3>
          <div className="plan-form-pair">
            <div className="settings-field">
              <span>固定模型（可选）</span>
              <Select
                label="固定模型"
                value={modelRef}
                onChange={setModelRef}
                options={[
                  { value: '', label: '默认跟随应用/项目模型' },
                  ...(modelRef && !models.some((m) => m.id === modelRef)
                    ? [{ value: modelRef, label: modelRef, description: '当前已保存的模型' }]
                    : []),
                  ...models.map((m) => ({ value: m.id, label: m.name, description: `${m.providerName} · ${m.id}` })),
                ]}
              />
            </div>
            <div className="settings-field">
              <span>产出目录（留空使用按次托管目录）</span>
              <div className="plan-dir-row">
                <input
                  value={outputDir}
                  placeholder="默认：每次运行独立 files/ 目录"
                  onChange={(e) => setOutputDir(e.target.value)}
                />
                <button
                  type="button"
                  className="settings-outline"
                  aria-label="选择产出目录"
                  title="选择产出目录"
                  onClick={() => void pickDirectory('选择产出目录', setOutputDir)}
                >
                  <FolderOpen size={15} />
                </button>
              </div>
            </div>
          </div>

          <div className="settings-field">
            <span>额外可读目录（严格只读白名单）</span>
            <div className="plan-dir-row">
              <input
                value={readRootDraft}
                placeholder="输入绝对路径或点击右侧按钮添加只读目录"
                onChange={(e) => setReadRootDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addReadRoot(readRootDraft);
                  }
                }}
              />
              <div className="plans-heading-actions">
                <button
                  type="button"
                  className="settings-outline"
                  aria-label="添加可读目录路径"
                  title="添加路径"
                  disabled={!readRootDraft.trim()}
                  onClick={() => addReadRoot(readRootDraft)}
                >
                  <Plus size={15} />
                </button>
                <button
                  type="button"
                  className="settings-outline"
                  aria-label="浏览并添加可读目录"
                  title="浏览目录"
                  onClick={() => void pickDirectory('选择额外可读目录', addReadRoot)}
                >
                  <FolderOpen size={15} />
                </button>
              </div>
            </div>
            <p className="plan-field-hint">
              额外可读目录仅允许只读访问，且通过 realpath 校验拦截指向 ~/.ssh、.env、Keychain 等敏感目录的软链接。
            </p>
            {readRoots.length > 0 && (
              <ul className="plan-read-roots-list">
                {readRoots.map((root) => (
                  <li key={root} className="plan-read-root-chip">
                    <span title={root}>{root}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${root}`}
                      onClick={() => setReadRoots((current) => current.filter((item) => item !== root))}
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        </>}
        {(!compact || riskPreview?.requiresConfirmation) && <section className="plan-editor-section" aria-labelledby="plan-security-heading">
          <h3 id="plan-security-heading"><Shield aria-hidden="true" />无人值守权限与风险确认</h3>
          <div className="settings-field">
            <span>权限模式</span>
            <Select
              label="权限模式"
              value={permissionMode}
              onChange={(v) => setPermissionMode(v as PermissionMode)}
              options={permissionModeOptions}
            />
          </div>

          {permissionMode === 'custom' && (
            <div className="plan-capability-grid" role="group" aria-label="自定义能力白名单">
              {CUSTOM_CAPABILITIES.map((cap) => (
                <label key={cap.key} className="plan-capability-toggle">
                  <input
                    type="checkbox"
                    checked={Boolean(customAllow[cap.key])}
                    onChange={(e) => setCustomAllow((current) => ({ ...current, [cap.key]: e.target.checked }))}
                  />
                  <span>
                    {cap.label}
                    <small>{cap.hint}</small>
                  </span>
                </label>
              ))}
            </div>
          )}

          <label className="plan-capability-toggle">
            <input
              type="checkbox"
              checked={draftFallback}
              onChange={(e) => setDraftFallback(e.target.checked)}
            />
            <span>
              外部发送/写入被拦截时生成草稿到产出目录
              <small>推荐开启：无人值守无法外发消息时，自动在产出目录保存待人工审阅草稿。</small>
            </span>
          </label>

          {shellRequestedWithReadRoots && (
            <label className="plan-capability-toggle">
              <input
                type="checkbox"
                checked={allowUnmanagedReadWithShell}
                onChange={(e) => setAllowUnmanagedReadWithShell(e.target.checked)}
              />
              <span>
                在存在非托管可读目录时仍显式允许命令执行（bash）
                <small>注意：此计划的命令执行可以读取你账户下的全部文件，目录白名单不属于 OS 级沙箱。</small>
              </span>
            </label>
          )}

          {riskPreview?.exfiltrationBlocked && (
            <div className="plan-risk-box" role="status">
              <div className="plan-risk-box-head">
                <span><AlertTriangle size={14} /> 规则 B 外泄组合保护已生效</span>
              </div>
              <p className="plan-field-hint">
                当前配置同时具备私有可读根、不可信输入源与对外通道；定时无人值守运行时所有对外输出将被强制拦截，无法绕过。
              </p>
            </div>
          )}

          {riskPreview?.shellAutoDisabledReason && (
            <p className="plan-field-hint">{riskPreview.shellAutoDisabledReason}</p>
          )}
          {riskPreview?.shellFullAccountWarning && (
            <p className="plan-row-warning">
              <AlertTriangle size={13} aria-hidden="true" />
              {riskPreview.shellFullAccountWarning}
            </p>
          )}

          {riskPreview?.requiresConfirmation && (
            <div className="plan-risk-box" role="region" aria-label="风险确认指纹">
              <div className="plan-risk-box-head">
                <span>需要风险确认</span>
                <code>指纹 {riskPreview.fingerprint.slice(0, 12)} · v{riskPreview.policyVersion}</code>
              </div>
              <ul className="plan-risk-reasons">
                {riskPreview.riskReasons.map((reason) => <li key={reason}>{reason}</li>)}
              </ul>
              <label className="plan-risk-ack">
                <input
                  type="checkbox"
                  checked={acknowledgeRisk}
                  onChange={(e) => setAcknowledgeRisk(e.target.checked)}
                />
                <span>我已了解上述无人值守风险，确认按当前指令、模型、目录与权限配置启用定时执行</span>
              </label>
              {!acknowledgeRisk && (
                <p className="plan-field-hint">未勾选时仍可保存计划，但状态会停留在「待确认风险」，不会自动定时触发。</p>
              )}
            </div>
          )}
        </section>}
      </div>
    </SettingsDialog>
  );
}
