import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpCircle, Check, ChevronDown, CircleAlert, Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { errorText } from '../../shared/lib/error-text';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { UpdateSnapshot } from '../../types/update-types';
import {
  normalizeUpdateProgress,
  resolveUpdateFlowPhase,
  type UpdateFlowPhase,
} from './update-presentation';
import {
  parseReleaseNoteInline,
  parseReleaseNotes,
  shouldFoldReleaseNotes,
  type ReleaseNoteBlock,
} from './update-notes';
import './styles/update-dialog.css';

type UpdateAction = 'check' | 'download' | 'install';

function shortDate(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }).format(date);
}

function formatBytes(value?: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '';
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function kickerFor(snapshot: UpdateSnapshot): string {
  if (snapshot.state === 'checking') return '正在检查更新';
  if (snapshot.state === 'available') return snapshot.updateKind === 'same-version' ? '发现同版本新构建' : '发现新版本';
  if (snapshot.state === 'downloading') return '正在下载更新';
  if (snapshot.state === 'downloaded') return '已准备好安装';
  if (snapshot.state === 'up-to-date') return '已是最新版本';
  if (snapshot.state === 'error') return '更新未完成';
  if (snapshot.state === 'unsupported') return '当前环境不支持更新';
  return '检查应用更新';
}

function headlineFor(snapshot: UpdateSnapshot): string {
  const showsLatest = ['available', 'downloading', 'downloaded'].includes(snapshot.state);
  if (showsLatest && snapshot.latestVersion) return `v${snapshot.latestVersion}`;
  return snapshot.currentVersion ? `v${snapshot.currentVersion}` : 'Weave';
}

function renderInline(text: string) {
  return parseReleaseNoteInline(text).map((token, index) => {
    if (token.kind === 'strong') return <strong key={index}>{token.text}</strong>;
    if (token.kind === 'code') return <code key={index}>{token.text}</code>;
    return <span key={index}>{token.text}</span>;
  });
}


function flowStepClass(phase: UpdateFlowPhase | null, step: 'download' | 'verify' | 'install'): string | undefined {
  if (!phase) return undefined;
  if (step === 'download') {
    if (phase === 'connecting' || phase === 'downloading') return 'is-current';
    return 'is-done';
  }
  if (step === 'verify') {
    if (phase === 'verifying') return 'is-current';
    if (phase === 'ready' || phase === 'installing') return 'is-done';
    return undefined;
  }
  if (phase === 'ready' || phase === 'installing') return 'is-current';
  return undefined;
}

function UpdateFlowSteps({ phase }: { phase: UpdateFlowPhase | null }) {
  return <ol className="update-flow" aria-hidden="true">
    <li className={flowStepClass(phase, 'download')}>下载</li>
    <li className={flowStepClass(phase, 'verify')}>校验</li>
    <li className={flowStepClass(phase, 'install')}>安装</li>
  </ol>;
}

function ReleaseNoteBlocks({ blocks }: { blocks: ReleaseNoteBlock[] }) {
  return <>{blocks.map((block, index) => {
    if (block.kind === 'heading') return <h4 key={index} className="update-note-heading">{renderInline(block.text)}</h4>;
    if (block.kind === 'list') {
      return <ul key={index} className="update-note-list">
        {block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}
      </ul>;
    }
    return <p key={index} className="update-note-paragraph">{renderInline(block.text)}</p>;
  })}</>;
}

export function UpdateDialog({ snapshot, onClose, onCheck, onDownload, onInstall }: {
  snapshot: UpdateSnapshot;
  onClose: () => void;
  onCheck: () => Promise<void>;
  onDownload: () => Promise<void>;
  onInstall: () => Promise<void>;
}) {
  const showToast = useSettingsToast();
  const restart = useActionConfirmation();
  const [pendingAction, setPendingAction] = useState<UpdateAction | null>(null);
  const [notesExpanded, setNotesExpanded] = useState(false);
  const pendingRef = useRef<UpdateAction | null>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    // If quitAndInstall failed asynchronously (transitioning away from downloaded),
    // release the install lock so the user can inspect the error or retry.
    if (pendingRef.current === 'install' && snapshot.state !== 'downloaded') {
      pendingRef.current = null;
      setPendingAction(null);
    }
  }, [snapshot.state]);

  const progress = normalizeUpdateProgress(snapshot.progress);
  const speed = formatBytes(snapshot.bytesPerSecond);
  const transferred = formatBytes(snapshot.transferred);
  const packageSize = formatBytes(snapshot.packageSize);
  const total = formatBytes(snapshot.total);
  const published = shortDate(snapshot.publishedAt);
  const showRelease = ['available', 'downloading', 'downloaded'].includes(snapshot.state);
  const sameVersionBuild = showRelease && snapshot.updateKind === 'same-version';
  const latestVersion = showRelease && snapshot.latestVersion;

  // 下载字节到齐后，更新器还会校验安装包；这段时间没有流量，需要单独展示校验步骤。
  const flowPhase = resolveUpdateFlowPhase(snapshot.state, snapshot, pendingAction);
  const verifying = flowPhase === 'verifying';
  const connecting = flowPhase === 'connecting';
  const showDownloadProgress = snapshot.state === 'downloading';
  // 差分下载只传变化的块：总量远小于整包时，说明这是一次增量更新。
  const incremental = typeof snapshot.total === 'number' && typeof snapshot.packageSize === 'number'
    && snapshot.total > 0 && snapshot.total < snapshot.packageSize * 0.9;
  const downloadBadge = !showRelease ? '' : snapshot.state === 'downloading'
    ? (total && packageSize ? (incremental ? '增量更新' : '完整更新') : '')
    : snapshot.state === 'available' && packageSize ? `约 ${packageSize}` : '';

  const notes = useMemo(() => parseReleaseNotes(snapshot.releaseNotes), [snapshot.releaseNotes]);
  const folded = useMemo(() => shouldFoldReleaseNotes(notes), [notes]);
  const notesCollapsed = folded && !notesExpanded;

  const meta = showRelease ? [published, downloadBadge].filter(Boolean).join(' · ') : '';
  const subline = sameVersionBuild
    ? `构建 ${snapshot.currentBuildId || '未知'} → ${snapshot.latestBuildId || '未知'}`
    : latestVersion && snapshot.currentVersion ? `当前 v${snapshot.currentVersion}` : '';

  const transferLabel = connecting ? '建立连接'
    : transferred && total ? `${transferred} / ${total}` : transferred || '正在获取文件大小';
  // 校验阶段强制显示满格，避免还停在 99%。
  const barProgress = verifying ? 100 : progress;
  const problem = snapshot.state === 'error' || snapshot.state === 'unsupported';
  const StatusIcon = problem ? CircleAlert
    : snapshot.state === 'checking' ? RefreshCw
    : snapshot.state === 'up-to-date' ? ShieldCheck
    : snapshot.state === 'downloaded' ? Check
    : showDownloadProgress ? Download : ArrowUpCircle;

  async function run(action: UpdateAction, callback: () => Promise<void>) {
    // Event handlers can run twice before React commits the disabled button.
    if (!mountedRef.current || pendingRef.current) return;
    pendingRef.current = action;
    setPendingAction(action);
    let keepLocked = false;
    try {
      await callback();
      // installUpdate() returns immediately while Electron/Squirrel quits asynchronously.
      // Keep the button in its disabled "正在重启…" state until the app exits (or an error state arrives).
      if (action === 'install') keepLocked = true;
    } catch (cause) {
      if (mountedRef.current) showToast(errorText(cause), 'error');
    } finally {
      if (!keepLocked) {
        pendingRef.current = null;
        if (mountedRef.current) setPendingAction(null);
      }
    }
  }

  const installing = pendingAction === 'install';

  const reviewing = useRef(false);
  const confirmRestart = async () => {
    if (pendingRef.current || reviewing.current) return;
    reviewing.current = true;
    try {
      if (await restart.confirm({
        title: '现在重启并更新 Weave？', description: '将关闭所有窗口并中断正在进行的工作。请先保存修改。',
        confirmLabel: '重启并更新', cancelLabel: '稍后', kind: 'risk',
      })) void run('install', onInstall);
    } finally {
      reviewing.current = false;
    }
  };

  return <DetailDialog side icon={ArrowUpCircle} closeLabel="关闭更新窗口" className={`update-dialog is-${snapshot.state}`} onClose={onClose} label="应用更新" dismissable={!installing}>{close => <>
    <div className="update-body panel-body-scroll">
      <section className="update-summary">
        <header className="update-header">
          <div className="update-heading">
            <div className="update-status">
              <StatusIcon className={snapshot.state === 'checking' ? 'spin' : undefined} aria-hidden="true" />
              <p className="update-kicker" aria-live="polite">{kickerFor(snapshot)}</p>
            </div>
            <h2 className="update-title">{headlineFor(snapshot)}</h2>
            {subline && <p className="update-subline">{subline}</p>}
            {meta && <p className="update-meta">{meta}</p>}
          </div>
          <div className="update-satellite" aria-hidden="true" />
        </header>

        <div className="update-status-body" key={snapshot.state}>
          {snapshot.state === 'checking' && <>
            <div className="update-progress-track is-waiting" aria-hidden="true" />
            <p>正在查询新版本。关闭面板后，检查会在后台继续。</p>
          </>}
          {snapshot.state === 'up-to-date' && <p>
            {snapshot.checkedAt && Number.isFinite(new Date(snapshot.checkedAt).getTime())
              ? `上次检查于 ${shortDate(new Date(snapshot.checkedAt).toISOString())}。` : ''}
            有新版本时，顶栏会提醒你。
          </p>}
          {snapshot.state === 'idle' && <p>发现新版本后，你可以先阅读更新内容，再决定是否下载。</p>}
          {problem && <p className="update-error" role={snapshot.state === 'error' ? 'alert' : 'status'}>
            {snapshot.error || (snapshot.state === 'error' ? '请检查网络连接后重试。' : '请使用正式安装的桌面应用检查更新。')}
          </p>}

          {showDownloadProgress && <section className="update-download" aria-label="更新下载进度">
            <div className="update-download-head">
              <span>{verifying ? '校验安装包' : transferLabel}</span>
              {!verifying && !connecting && speed && <span className="update-speed">{speed}/s</span>}
              <strong>{barProgress === null ? '正在获取进度' : `${Math.round(barProgress)}%`}</strong>
            </div>
            <div className={`update-progress-track${barProgress === null ? ' is-waiting' : ''}`}
              role="progressbar" aria-label="更新下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={barProgress ?? undefined}>
              {barProgress !== null && <span style={{ transform: `scaleX(${barProgress / 100})` }} />}
            </div>
          </section>}
          {showRelease && <UpdateFlowSteps phase={flowPhase} />}
          {snapshot.state === 'available' && <p>下载将在后台进行，完成后可选择重启时间。</p>}
          {showDownloadProgress && <p>{verifying ? '正在校验安装包，完成后即可安装。' : '关闭此窗口后，下载仍会继续。可从顶栏查看进度。'}</p>}
          {snapshot.state === 'downloaded' && <p aria-live="polite">
            {installing ? '正在重启并安装更新，请勿强制退出。'
              : '下载与校验已完成。选择稍后安装，Weave 将在下次正常退出应用时安装更新。'}
          </p>}
        </div>
      </section>

      {showRelease && notes.length > 0 && <section className="update-notes" aria-label="发行说明">
        <div className="update-notes-head">
          <h3>更新内容</h3>
        </div>
        <div id="update-release-notes" className={`update-notes-body${notesCollapsed ? ' is-collapsed' : ''}`}>
          <ReleaseNoteBlocks blocks={notes} />
        </div>
        {folded && <button type="button" className="update-notes-toggle" aria-controls="update-release-notes" aria-expanded={notesExpanded} onClick={() => setNotesExpanded((value) => !value)}>
          {notesExpanded ? '收起' : '展开全部'}
          <ChevronDown className={notesExpanded ? 'is-flipped' : undefined} aria-hidden="true" />
        </button>}
      </section>}
    </div>

    <footer className="update-footer panel-footer detail-footer">
      <button type="button" className="settings-outline" disabled={installing} onClick={close}>{snapshot.state === 'downloaded' ? '稍后安装' : snapshot.state === 'available' ? '稍后' : '关闭'}</button>
      {snapshot.state === 'downloaded' ? <button type="button" className="settings-save" disabled={pendingAction !== null} onClick={() => void confirmRestart()}>
        {pendingAction === 'install' ? '正在重启…' : '立即重启并更新'}
      </button> : snapshot.state === 'available' ? <button type="button" className="settings-save" disabled={pendingAction !== null} onClick={() => void run('download', onDownload)}>
        {pendingAction === 'download' ? '正在开始…' : '下载更新'}
      </button> : !['unsupported', 'downloading', 'checking'].includes(snapshot.state) && <button type="button" className="settings-save" disabled={pendingAction !== null} onClick={() => void run('check', onCheck)}>
        {pendingAction === 'check' ? '正在检查…' : snapshot.state === 'error' ? '重新检查' : '检查更新'}
      </button>}
    </footer>
    {restart.dialog}
  </>}</DetailDialog>;
}
