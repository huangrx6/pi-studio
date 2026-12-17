import { useEffect, useState } from 'react';
import { Copy, Download, FileText, FolderOpen, RotateCw, Trash2 } from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { Select } from '../../shared/ui/Select';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useDeferredEnter } from '../../shared/ui/useDeferredEnter';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { formatFileSize } from '../../shared/files/filesize';
import { revealFileLabel } from '../../shared/lib/desktop-platform';
import type { DeviceStorageSnapshot, StorageCategory, StorageLocation } from '../../types/device-storage';
import type { LogSettingsPatch, LogStatusSummary } from '../../types/log-types';
import './styles/device-storage.css';

const RETENTION_OPTIONS = [
  { value: '7', label: '7 天' },
  { value: '14', label: '14 天' },
  { value: '30', label: '30 天' },
];

const MAX_TOTAL_MB_OPTIONS = [
  { value: '50', label: '50 MB' },
  { value: '100', label: '100 MB' },
  { value: '250', label: '250 MB' },
  { value: '500', label: '500 MB' },
];

function formatRemainingDebugMinutes(debugUntil: number | null): string {
  if (!debugUntil) return '';
  const remainingMs = debugUntil - Date.now();
  if (remainingMs <= 0) return '即将自动关闭';
  const mins = Math.max(1, Math.ceil(remainingMs / 60_000));
  return `剩余约 ${mins} 分钟后自动关闭`;
}

const categories: { id: StorageCategory; label: string }[] = [
  { id: 'database', label: '会话与数据库' }, { id: 'attachments', label: '会话附件' },
  { id: 'worktrees', label: '隔离工作树' }, { id: 'resources', label: '配置与扩展' },
  { id: 'media', label: '壁纸与下载' }, { id: 'client', label: '客户端数据' }, { id: 'other', label: '其他数据' },
];
const locationNames: Record<StorageLocation['kind'], string> = {
  studio: '应用数据', client: '客户端数据', session: '浏览器会话数据', database: '独立数据库',
  worktrees: '外置隔离工作树', project: '项目配置', updates: '更新缓存',
};
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });

function UsageBreakdown({ snapshot }: { snapshot: DeviceStorageSnapshot }) {
  const partial = snapshot.locations.some(row => row.status !== 'ready');
  const available = snapshot.locations.some(row => row.status !== 'unavailable');
  return <div className="storage-breakdown">
    <div className="storage-reading">
      <strong aria-live="polite">{available ? formatFileSize(snapshot.totalBytes) : '暂不可用'}</strong>
      <span>{(partial || snapshot.locationsIncomplete) && available ? '已统计部分位置 · ' : ''}更新于 <time dateTime={new Date(snapshot.measuredAt).toISOString()}>{timeFormat.format(snapshot.measuredAt)}</time></span>
    </div>
    {available && <>
      <div className="storage-meter" aria-hidden="true">
        {categories.filter(({ id }) => snapshot.categories[id] > 0).map(({ id }) =>
          <span key={id} data-category={id} style={{ flexGrow: snapshot.categories[id] / snapshot.totalBytes }} />)}
      </div>
      <dl className="storage-legend" aria-label="各类数据占用">
        {categories.map(({ id, label }) => <div key={id} data-category={id}>
          <dt><i aria-hidden="true" />{label}</dt><dd>{formatFileSize(snapshot.categories[id])}</dd>
        </div>)}
      </dl>
    </>}
    {partial && <p className="storage-partial" role="status">部分文件或位置无法读取。可在下方查看，连接磁盘后刷新。</p>}
    {snapshot.locationsIncomplete && <p className="storage-partial" role="status">部分存储位置未能识别，可刷新重试。</p>}
  </div>;
}

function LocationRow({ location }: { location: StorageLocation }) {
  const toast = useSettingsToast();
  const [busy, setBusy] = useState(false);
  const title = location.shared ? '应用与客户端数据' : locationNames[location.kind];
  const label = title + ' · ' + location.place + ' › ' + location.name;
  async function useLocation(action: 'open' | 'copy') {
    if (busy) return;
    setBusy(true);
    try {
      await window.piApi.deviceStorageLocation(location.id, action);
      if (action === 'copy') toast('已复制完整路径。');
    } catch (error) { toast(errorText(error), 'error'); }
    finally { setBusy(false); }
  }
  return <PreferenceRow title={title} description={<>{location.place}<span aria-hidden="true"> › </span>{location.name}</>}
    control={<>
      <span className="storage-location-size">{location.status === 'unavailable' ? '位置不可用'
        : (location.status === 'partial' ? '已统计 ' : '') + formatFileSize(location.bytes)}</span>
      <button type="button" className="icon-button" aria-label={'复制完整路径 · ' + label} title="复制完整路径"
        disabled={!location.canOpen || busy} onClick={() => void useLocation('copy')}><Copy aria-hidden="true" /></button>
      <button type="button" className="settings-outline" title={revealFileLabel()} aria-label={revealFileLabel() + ' · ' + label}
        disabled={!location.canOpen || busy} onClick={() => void useLocation('open')}>{location.kind === 'database' ? '定位文件' : '打开文件夹'}</button>
    </>} />;
}

let cachedStorageSnapshot: DeviceStorageSnapshot | undefined;

export function DeviceStorageSettings({
  onOpenArchives,
  onOpenWorktrees,
  onOpenLogs,
}: {
  onOpenArchives: () => void;
  onOpenWorktrees: () => void;
  onOpenLogs?: () => void;
}) {
  const toast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<DeviceStorageSnapshot | undefined>(cachedStorageSnapshot);
  const [logStatus, setLogStatus] = useState<LogStatusSummary | undefined>();
  const [logBusy, setLogBusy] = useState(false);
  const [, setDebugTick] = useState(0);
  const [busy, setBusy] = useState(!cachedStorageSnapshot);
  const [cleaning, setCleaning] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (snapshot) cachedStorageSnapshot = snapshot;
  }, [snapshot]);

  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    window.piApi.deviceStorage().then(
      next => { if (active) { cachedStorageSnapshot = next; setSnapshot(next); } },
      cause => { if (active) setError(errorText(cause)); },
    ).finally(() => { if (active) setBusy(false); });
    window.piApi.logsStatus?.().then(
      next => { if (active) setLogStatus(next); },
      () => {},
    );
    return () => { active = false; };
  }, [revision]);

  useEffect(() => {
    if (typeof window.piApi.onLogsEvent !== 'function') return undefined;
    return window.piApi.onLogsEvent((event) => {
      if (event?.status) setLogStatus(event.status);
    });
  }, []);

  useEffect(() => {
    if (logStatus?.level !== 'debug' || !logStatus.debugUntil) return undefined;
    const timer = window.setInterval(() => {
      setDebugTick((n) => n + 1);
      if (logStatus.debugUntil && Date.now() >= logStatus.debugUntil) {
        window.piApi.logsStatus?.().then(setLogStatus, () => {});
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [logStatus?.level, logStatus?.debugUntil]);

  const maintenance = snapshot?.maintenance;
  const cleanable = maintenance?.totalCleanableBytes || 0;
  const maintenanceParts = [
    maintenance?.oldBackupCount ? `旧备份 ${maintenance.oldBackupCount} 份（${formatFileSize(maintenance.oldBackupBytes)}）` : '',
    maintenance?.reclaimableDatabaseBytes ? `数据库空闲页 ${formatFileSize(maintenance.reclaimableDatabaseBytes)}` : '',
    maintenance?.cacheBytes ? `临时缓存 ${formatFileSize(maintenance.cacheBytes)}` : '',
    maintenance?.cleanableLogBytes ? `历史日志 ${formatFileSize(maintenance.cleanableLogBytes)}` : '',
  ].filter(Boolean);
  const cleanupDescription = cleanable > 0
    ? `当前可释放 ${formatFileSize(cleanable)}（${maintenanceParts.join('、')}）`
    : '空间紧凑，可手动清理缓存并压缩数据库';

  async function updateLogSettings(patch: LogSettingsPatch) {
    if (logBusy || typeof window.piApi.logsSettingsSave !== 'function') return;
    setLogBusy(true);
    try {
      const next = await window.piApi.logsSettingsSave(patch);
      setLogStatus(next);
      setRevision(value => value + 1);
      if (patch.debugEnabled === true) toast('已开启调试日志，将在 30 分钟后自动恢复默认级别。');
      else if (patch.debugEnabled === false) toast('已关闭调试日志。');
      else toast('日志策略已更新。');
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setLogBusy(false);
    }
  }

  async function clearHistoricalLogs() {
    if (logBusy || typeof window.piApi.logsClear !== 'function') return;
    const accepted = await confirmation.confirm({
      title: '清空历史应用日志？',
      description: '将删除今天之前的历史日志文件，当前活跃日志会继续保留。此操作不可撤销。',
      confirmLabel: '清空历史日志',
    });
    if (!accepted) return;
    setLogBusy(true);
    try {
      const result = await window.piApi.logsClear();
      setLogStatus(result.status);
      setRevision(value => value + 1);
      toast(result.removedCount > 0
        ? `已清理 ${result.removedCount} 个历史日志文件，释放 ${formatFileSize(result.freedBytes)}。`
        : '没有可清理的历史日志文件。');
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setLogBusy(false);
    }
  }

  async function openLogsDirectory() {
    if (typeof window.piApi.logsOpenDir !== 'function') return;
    try {
      await window.piApi.logsOpenDir();
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }

  async function exportDiagnosticLogs() {
    if (logBusy || typeof window.piApi.logsExportPreview !== 'function' || typeof window.piApi.logsExport !== 'function') return;
    setLogBusy(true);
    try {
      const preview = await window.piApi.logsExportPreview();
      const skeletonNotice = preview.secretCacheState !== 'ready'
        ? ' 注意：系统安全存储当前未就绪，导出条目仅为不含自由文本的安全骨架。'
        : '';
      const accepted = await confirmation.confirm({
        title: '导出诊断日志包？',
        description: `将导出最近 ${preview.daysIncluded} 天内共 ${preview.entryCount} 条已脱敏日志（错误 ${preview.errorCount} / 警告 ${preview.warnCount}，预计体积 ${formatFileSize(preview.estimatedBytes)}）。导出前会执行二次脱敏，不包含本地路径与凭据。${skeletonNotice}`,
        confirmLabel: '选择保存位置',
      });
      if (!accepted) return;
      const exported = await window.piApi.logsExport();
      if (exported.saved) {
        toast(`诊断日志包已导出（${exported.entryCount} 条，${formatFileSize(exported.bytes)}）。`);
      }
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setLogBusy(false);
    }
  }

  async function runCleanup() {
    if (cleaning || busy) return;
    const details = [
      maintenance?.oldBackupCount ? `旧迁移备份 ${maintenance.oldBackupCount} 份（${formatFileSize(maintenance.oldBackupBytes)}）` : '',
      maintenance?.reclaimableDatabaseBytes ? `数据库空闲页（${formatFileSize(maintenance.reclaimableDatabaseBytes)}）` : '',
      maintenance?.cacheBytes ? `模型目录与临时缓存（${formatFileSize(maintenance.cacheBytes)}）` : '',
      maintenance?.cleanableLogBytes ? `历史应用日志（${formatFileSize(maintenance.cleanableLogBytes)}）` : '',
    ].filter(Boolean);
    const accepted = await confirmation.confirm({
      title: '清理并优化存储空间？',
      description: `${details.length ? `将处理：${details.join('、')}，并保留最新一份数据库迁移快照。` : '将清理过期备份、临时缓存和空目录，并压缩数据库空间。'}不会删除任何会话记录、设置、插件、技能或扩展。`,
      confirmLabel: '开始整理',
    });
    if (!accepted) return;
    setCleaning(true);
    try {
      const result = await window.piApi.deviceStorageCleanup();
      setSnapshot(result.snapshot);
      const freed = result.summary.freedBytes;
      toast(freed > 0
        ? `存储整理完成，已释放 ${formatFileSize(freed)}。`
        : result.summary.removedEmptyDirs > 0
          ? `存储整理完成，已清理 ${result.summary.removedEmptyDirs} 个空目录。`
          : '存储空间已处于紧凑状态。');
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setCleaning(false);
    }
  }

  const revealData = useDeferredEnter(Boolean(snapshot));
  const debugActive = logStatus?.level === 'debug' && (!logStatus.debugUntil || logStatus.debugUntil > Date.now());
  const logBytes = maintenance?.logBytes ?? 0;
  const logFileCount = maintenance?.logFileCount ?? 0;
  const logUsageDesc = [
    logFileCount > 0 ? `当前共 ${logFileCount} 个日志文件，占用 ${formatFileSize(logBytes)}` : '尚无持久化日志文件',
    logStatus?.unreadErrorCount ? `${logStatus.unreadErrorCount} 条未读错误` : '',
    logStatus?.dailyQuotaReached ? '今日写入已达上限（仅保留错误日志）' : '',
  ].filter(Boolean).join(' · ');

  return <div className="settings-preference-page device-storage-settings">
    <SettingsPageHeader title="存储与日志" iconName="storage" iconPosition="end" meta="查看 Weave 在这台设备上的数据占用、应用日志策略与诊断导出。" />
    <div className="settings-preference-groups">
      <PreferenceGroup title="已用空间" actions={<button type="button" className="settings-outline" disabled={busy || cleaning}
        onClick={() => setRevision(value => value + 1)}><RotateCw className={busy ? 'spin' : ''} aria-hidden="true" />{busy ? '统计中' : '刷新'}</button>}>
        {!snapshot && busy && <LoadingState variant="section">正在统计文件大小…</LoadingState>}
        {error && <p className="storage-error" role="alert">{error}{snapshot ? ' 当前显示上次统计结果。' : ''}</p>}
        {snapshot && <div className={revealData ? 'settings-async-ready' : undefined}><UsageBreakdown snapshot={snapshot} /></div>}
      </PreferenceGroup>
      <PreferenceGroup title="应用日志与诊断" description="所有日志在写入与导出前均自动脱敏，不包含敏感凭据与消息正文">
        {logStatus && logStatus.secretCacheState !== 'ready' && (
          <p className="storage-error" role="alert">
            系统安全存储当前不可用，日志已切换为安全骨架模式（仅保留时间与事件名，不记录自由文本）。
          </p>
        )}
        <PreferenceRow title="日志记录" description={logUsageDesc}
          control={<div className="storage-log-actions">
            {onOpenLogs && <button type="button" className="settings-outline storage-management-action" onClick={onOpenLogs}>
              <FileText aria-hidden="true" />查看日志
            </button>}
            <button type="button" className="settings-outline storage-management-action" onClick={() => void openLogsDirectory()}>
              <FolderOpen aria-hidden="true" />打开目录
            </button>
          </div>} />
        <PreferenceRow title="保留天数" description="超过保留期的历史日志会自动清理"
          control={<Select
            label="日志保留天数"
            value={String(logStatus?.retentionDays ?? 14)}
            options={RETENTION_OPTIONS}
            disabled={logBusy}
            onChange={(value) => void updateLogSettings({ retentionDays: Number(value) })}
          />} />
        <PreferenceRow title="目录总容量上限" description="超过上限时优先淘汰最旧的非活跃日志文件"
          control={<Select
            label="日志目录容量上限"
            value={String(logStatus?.maxTotalMb ?? 100)}
            options={MAX_TOTAL_MB_OPTIONS}
            disabled={logBusy}
            onChange={(value) => void updateLogSettings({ maxTotalMb: Number(value) })}
          />} />
        <PreferenceRow
          title="临时调试日志"
          description={debugActive
            ? `已开启 debug 级别记录（${formatRemainingDebugMinutes(logStatus?.debugUntil ?? null)}）`
            : '临时记录更详细的排错信息，30 分钟后自动关闭'}
          control={<button
            type="button"
            className="settings-outline storage-management-action"
            disabled={logBusy}
            aria-pressed={debugActive}
            onClick={() => void updateLogSettings({ debugEnabled: !debugActive })}
          >{debugActive ? '关闭调试模式' : '开启 30 分钟'}</button>}
        />
        <PreferenceRow title="诊断日志包" description="导出最近 3 天（最多 2,000 条）经二次脱敏的 JSON 诊断包"
          control={<div className="storage-log-actions">
            <button type="button" className="settings-outline storage-management-action" disabled={logBusy} onClick={() => void exportDiagnosticLogs()}>
              <Download aria-hidden="true" />导出诊断包
            </button>
            <button type="button" className="settings-outline storage-management-action" disabled={logBusy} onClick={() => void clearHistoricalLogs()}>
              <Trash2 aria-hidden="true" />清空历史
            </button>
          </div>} />
      </PreferenceGroup>
      {snapshot && <PreferenceGroup title="存储位置" description={`工作区内仅统计 ${window.piApi.projectDataDir || '.weave'} 目录`}>
        <div className={`storage-locations${revealData ? ' settings-async-ready' : ''}`}>{snapshot.locations.map(location => <LocationRow key={location.id} location={location} />)}</div>
      </PreferenceGroup>}
      <PreferenceGroup title="数据管理">
        <PreferenceRow title="归档会话" description="查看或恢复已归档对话"
          control={<button type="button" className="settings-outline storage-management-action" onClick={onOpenArchives}>查看归档会话</button>} />
        <PreferenceRow title="临时代码副本" description="管理多任务运行时创建的临时代码副本"
          control={<button type="button" className="settings-outline storage-management-action" onClick={onOpenWorktrees}>管理代码副本</button>} />
        <PreferenceRow title="空间整理" description={cleanupDescription}
          control={<button type="button" className="settings-outline storage-management-action" disabled={busy || cleaning}
            onClick={() => void runCleanup()}>{cleaning ? '整理中…' : '清理与优化'}</button>} />
      </PreferenceGroup>
    </div>
    {confirmation.dialog}
  </div>;
}
