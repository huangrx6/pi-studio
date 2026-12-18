import { TabIndicator } from '../../shared/ui/TabIndicator';
import { PathLabel } from '../../shared/files/PathLabel';
import { useRemoteList } from './useRemoteList';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useCallback, useState } from 'react';
import {
  AlertTriangle,
  FileText,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type {
  RemoteHost,
  RemoteHostFingerprintChallenge,
  RemotePlacementAdjudicationDecision,
  RemotePlacementState,
  RemotePlacementSummary,
} from '../../types/remote-hosts';
import { FingerprintConfirmDialog } from './FingerprintConfirmDialog';
import { RemotePlacementLaunchDialog } from './RemotePlacementLaunchDialog';
import { RemoteStageFrame, RemoteWorkspaceShell } from './RemoteHostsStage';

const TERMINAL_STATES = new Set<RemotePlacementState>([
  'exited',
  'stopped',
  'failed',
  'abandoned',
  'fenced',
]);

const jobFilters = [
  ['all', '全部'], ['active', '进行中'], ['pending', '待确认'], ['ended', '已结束'],
] as const;

function jobGroup(state: RemotePlacementState) {
  if (TERMINAL_STATES.has(state)) return 'ended';
  return state === 'start_unknown' || state === 'stop_unknown' ? 'pending' : 'active';
}

type LogPanelState = {
  loading: boolean;
  source?: 'tmux' | 'log-files';
  stdout: string;
  stderr: string;
  truncated: boolean;
  error?: string;
};

function placementStateLabel(state: RemotePlacementState): string {
  switch (state) {
    case 'reserved': return '准备中';
    case 'dispatching': return '启动中';
    case 'accepted': return '已启动';
    case 'running': return '运行中';
    case 'stopping': return '停止中';
    case 'exited': return '已结束';
    case 'stopped': return '已停止';
    case 'failed': return '执行失败';
    case 'start_unknown': return '启动状态待确认';
    case 'stop_unknown': return '停止状态待确认';
    case 'abandoned': return '已放弃跟踪';
    case 'fenced': return '已由其他设备接管';
  }
}

function placementDotClass(state: RemotePlacementState): string {
  if (state === 'running' || state === 'accepted') return 'is-reachable';
  if (state === 'start_unknown' || state === 'stop_unknown' || state === 'fenced' || state === 'abandoned') {
    return 'is-fingerprint_mismatch';
  }
  if (state === 'failed') return 'is-unreachable';
  return 'is-unknown';
}

export function RemotePlacementsView({
  hosts,
  fixedHostId,
  compact = false,
  onHostUpdated,
  onAddHost,
  onImportSsh,
  refreshKey,
  onRequestCreate,
}: {
  hosts: RemoteHost[];
  fixedHostId?: string;
  compact?: boolean;
  onHostUpdated?: (host: RemoteHost) => void;
  onAddHost?: () => void;
  onImportSsh?: () => void;
  refreshKey?: number;
  onRequestCreate?: () => void;
}) {
  const { items: placements, setItems: setPlacements, error: loadError, reload: loadPlacements } = useRemoteList(window.piApi.remotePlacementsList, fixedHostId, refreshKey);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [launchOpen, setLaunchOpen] = useState(false);
  const [filter, setFilter] = useState<typeof jobFilters[number][0]>('all');
  const [composeKey, setComposeKey] = useState<string | null>(null);
  const [inboxDrafts, setInboxDrafts] = useState<Record<string, string>>({});
  const [logsByKey, setLogsByKey] = useState<Record<string, LogPanelState>>({});
  const [challengeState, setChallengeState] = useState<{
    challenge: RemoteHostFingerprintChallenge;
    retry: () => void;
  } | null>(null);
  const toast = useSettingsToast();

  const upsertPlacement = useCallback((next: RemotePlacementSummary) => {
    setPlacements((prev) => {
      if (!prev) return [next];
      const idx = prev.findIndex((item) => item.requestKey === next.requestKey);
      if (idx === -1) return [next, ...prev];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
  }, []);

  const withKeyBusy = async (key: string, fn: () => Promise<void>) => {
    setBusyKeys((prev) => new Set(prev).add(key));
    try {
      await fn();
    } finally {
      setBusyKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleReconcile = (requestKey: string) => {
    void withKeyBusy(requestKey, async () => {
      const res = await window.piApi.remotePlacementReconcile(requestKey);
      if (res.placement) upsertPlacement(res.placement);
      if (res.ok) {
        toast(res.note || '状态已刷新', 'info');
      } else if (res.challenge) {
        setChallengeState({
          challenge: res.challenge,
          retry: () => handleReconcile(requestKey),
        });
      } else {
        toast(res.message || '刷新状态失败', 'error');
      }
    });
  };

  const handleStop = (requestKey: string) => {
    void withKeyBusy(requestKey, async () => {
      const res = await window.piApi.remotePlacementStop(requestKey);
      if (res.placement) upsertPlacement(res.placement);
      if (res.ok) {
        toast(res.note || '已发送停止指令', 'info');
      } else if (res.challenge) {
        setChallengeState({
          challenge: res.challenge,
          retry: () => handleStop(requestKey),
        });
      } else {
        toast(res.message || '停止失败', 'error');
      }
    });
  };

  const handleReadLogs = (requestKey: string, toggleIfOpen = false) => {
    if (toggleIfOpen && logsByKey[requestKey]) {
      setLogsByKey((prev) => {
        const copy = { ...prev };
        delete copy[requestKey];
        return copy;
      });
      return;
    }
    setLogsByKey((prev) => ({
      ...prev,
      [requestKey]: {
        loading: true,
        stdout: prev[requestKey]?.stdout || '',
        stderr: prev[requestKey]?.stderr || '',
        truncated: false,
      },
    }));
    void window.piApi.remotePlacementLogs(requestKey)
      .then((res) => {
        if (res.ok) {
          setLogsByKey((prev) => ({
            ...prev,
            [requestKey]: {
              loading: false,
              source: res.source,
              stdout: res.stdout,
              stderr: res.stderr,
              truncated: res.truncated,
            },
          }));
        } else if (res.challenge) {
          setChallengeState({
            challenge: res.challenge,
            retry: () => handleReadLogs(requestKey, false),
          });
        } else {
          setLogsByKey((prev) => ({
            ...prev,
            [requestKey]: {
              loading: false,
              stdout: '',
              stderr: '',
              truncated: false,
              error: res.message || '读取远端日志失败',
            },
          }));
        }
      })
      .catch((cause) => {
        setLogsByKey((prev) => ({
          ...prev,
          [requestKey]: {
            loading: false,
            stdout: '',
            stderr: '',
            truncated: false,
            error: errorText(cause),
          },
        }));
      });
  };

  const handleGc = (requestKey: string) => {
    void withKeyBusy(requestKey, async () => {
      const res = await window.piApi.remotePlacementGc(requestKey);
      if (res.ok) {
        toast(res.note || '已清理服务器上的临时任务目录', 'success');
      } else if (res.challenge) {
        setChallengeState({
          challenge: res.challenge,
          retry: () => handleGc(requestKey),
        });
      } else {
        toast(res.message || '清理临时目录失败', 'error');
      }
    });
  };

  const handleAdjudicate = (requestKey: string, decision: RemotePlacementAdjudicationDecision) => {
    void withKeyBusy(requestKey, async () => {
      const res = await window.piApi.remotePlacementAdjudicate({ requestKey, decision });
      if (res.ok) {
        upsertPlacement(res.placement);
        toast(`已更新任务状态为「${placementStateLabel(res.placement.state)}」`, 'success');
      } else {
        toast(res.message || '更新状态失败', 'error');
      }
    });
  };

  const handleSendInbox = (requestKey: string) => {
    const body = (inboxDrafts[requestKey] || '').trim();
    if (!body) return;
    void withKeyBusy(requestKey, async () => {
      const res = await window.piApi.remotePlacementSendInbox({ requestKey, body });
      if (res.ok) {
        setInboxDrafts((prev) => ({ ...prev, [requestKey]: '' }));
        toast(res.delivered ? `已发送第 ${res.seq} 条消息` : (res.message || `第 ${res.seq} 条消息已暂存，连通后自动发送`), 'success');
      } else if (res.challenge) {
        setChallengeState({
          challenge: res.challenge,
          retry: () => handleSendInbox(requestKey),
        });
      } else {
        toast(res.message || '发送失败', 'error');
      }
    });
  };

  const handleCreate = () => {
    if (onRequestCreate) {
      onRequestCreate();
    } else {
      setLaunchOpen(true);
    }
  };

  if (placements === null) {
    if (loadError) return <div role="alert" className="remote-load-error">
      <span>{loadError}</span>
      <button type="button" className="secondary-button" onClick={() => void loadPlacements()}>重试</button>
    </div>;
    return compact ? <LoadingState variant="section">正在读取后台任务…</LoadingState>
      : <PageLoading onRetry={() => void loadPlacements()}>正在读取后台任务…</PageLoading>;
  }

  const counts = { all: placements.length, active: 0, pending: 0, ended: 0 };
  for (const item of placements) counts[jobGroup(item.state)]++;
  const visibleJobs = compact || filter === 'all' ? placements
    : placements.filter(item => jobGroup(item.state) === filter);

  const dialogs = (
    <>
      {launchOpen && (
        <RemotePlacementLaunchDialog
          hosts={hosts}
          fixedHostId={fixedHostId}
          onClose={() => setLaunchOpen(false)}
          onResult={(res, input) => {
            setLaunchOpen(false);
            if (res.ok) {
              setFilter('all');
              upsertPlacement(res.placement);
              toast(res.note || '后台任务已启动', 'success');
            } else if (res.challenge) {
              setChallengeState({
                challenge: res.challenge,
                retry: () => {
                  void window.piApi.remotePlacementLaunch(input).then((retryRes) => {
                    if (retryRes.ok) {
                      setFilter('all');
                      upsertPlacement(retryRes.placement);
                      toast('后台任务已启动', 'success');
                    } else if (retryRes.challenge) {
                      setChallengeState({ challenge: retryRes.challenge, retry: () => { void loadPlacements(); } });
                    } else {
                      toast(retryRes.message || '启动任务失败', 'error');
                    }
                  });
                },
              });
            }
          }}
        />
      )}

      {challengeState && (
        <FingerprintConfirmDialog
          challenge={challengeState.challenge}
          onClose={() => setChallengeState(null)}
          onConfirmed={(updatedHost) => {
            onHostUpdated?.(updatedHost);
            const retry = challengeState.retry;
            setChallengeState(null);
            retry();
          }}
        />
      )}
    </>
  );

  if (!compact && placements.length === 0) {
    return (
      <>
        <RemoteStageFrame
          sectionLabel="后台任务"
          footLeft={
            <span className="rh-foot-note">
              <ShieldCheck aria-hidden="true" />
              <span>无需安装常驻程序 · 断开网络后任务继续运行</span>
            </span>
          }
          footRight={
            <span className="rh-foot-note">
              {hosts.length > 0 ? `当前可用 ${hosts.length} 台远程主机` : '支持 Shell 脚本与远程 AI CLI 任务'}
            </span>
          }
          scene="jobs" title="让任务在远端持续运行"
          create={hosts.length ? { label: '新建后台任务', run: handleCreate } : undefined}
          onAddHost={onAddHost} onImportSsh={onImportSsh}
        />
        {dialogs}
      </>
    );
  }

  const listNode = (
    <div className={compact ? 'remote-placement-list' : 'rh-placement-stack'}>
      {visibleJobs.map((item) => {
        const busy = busyKeys.has(item.requestKey);
        const group = jobGroup(item.state);
        const terminal = group === 'ended';
        const isUnknown = group === 'pending';
        const composing = composeKey === item.requestKey;
        const canStop = item.state === 'accepted' || item.state === 'running';
        const logState = logsByKey[item.requestKey];
        const statusClass = placementDotClass(item.state);
        return (
          <article
            key={item.requestKey}
            className={compact ? 'remote-placement-card' : `rh-job-card ${statusClass}`}
          >
            <div className="remote-placement-head">
              <div className="rh-placement-identity">
                <div className="rh-row-body">
                  <div className="rh-job-title">
                    <strong title={item.taskTitle || item.requestKey}>{item.taskTitle || item.requestKey}</strong>
                    <span>
                      <span className={`remote-status-dot ${statusClass}`} aria-hidden="true" />
                      {placementStateLabel(item.state)}
                    </span>
                  </div>
                  <div className="rh-job-meta">
                    {!fixedHostId && item.hostName && <span title={item.hostName}>{item.hostName}</span>}
                    {item.workdir && <PathLabel path={item.workdir} />}
                    <span>{item.driver === 'custom' ? '自定义命令' : item.driver}</span>
                    {item.agentPid != null && <span>PID {item.agentPid}</span>}
                    {item.exitCodeHint != null && <span>退出码 {item.exitCodeHint}</span>}
                  </div>
                  {item.commandSummary && (
                    <code className="remote-placement-cmd"><span aria-hidden="true">$</span> {item.commandSummary}</code>
                  )}
                </div>
              </div>

              <div className={compact ? 'remote-host-actions' : 'rh-row-right'}>
                {!compact && !terminal && (
                  <button type="button" className="rh-pill-btn" aria-expanded={composing}
                    onClick={() => setComposeKey(composing ? null : item.requestKey)}>
                    <MessageSquare aria-hidden="true" />补充指令
                  </button>
                )}
                {!compact && (
                  <button
                    type="button"
                    className="rh-pill-btn"
                    aria-expanded={Boolean(logState)}
                    onClick={() => handleReadLogs(item.requestKey, true)}
                  >
                    <FileText aria-hidden="true" />
                    <span>日志</span>
                  </button>
                )}
                <div className={compact ? 'remote-host-actions' : 'rh-row-actions'}>
                  {compact && (
                    <button
                      type="button"
                      className="icon-button"
                      title={logState ? '收起日志' : '查看运行日志'}
                      aria-label="查看日志"
                      onClick={() => handleReadLogs(item.requestKey, true)}
                    >
                      <FileText aria-hidden="true" />
                    </button>
                  )}
                  {!terminal && (
                    <button
                      type="button"
                      className={compact ? 'icon-button' : 'rh-icon-btn'}
                      title="刷新运行状态"
                      aria-label="刷新状态"
                      disabled={busy}
                      onClick={() => handleReconcile(item.requestKey)}
                    >
                      <RefreshCw className={busy ? 'spin' : undefined} aria-hidden="true" />
                    </button>
                  )}
                  {canStop && (
                    <button
                      type="button"
                      className={compact ? 'icon-button' : 'rh-icon-btn is-danger'}
                      title="停止任务"
                      aria-label="停止"
                      disabled={busy}
                      onClick={() => handleStop(item.requestKey)}
                    >
                      <Square aria-hidden="true" />
                    </button>
                  )}
                  {terminal && (
                    <button
                      type="button"
                      className={compact ? 'icon-button' : 'rh-icon-btn is-danger'}
                      title="清理服务器上的任务临时记录"
                      aria-label="清理临时记录"
                      disabled={busy}
                      onClick={() => handleGc(item.requestKey)}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {logState && (
              <div className="remote-placement-logs">
                <div className="remote-placement-log-head">
                  <span>
                    {logState.loading
                      ? '正在获取运行日志…'
                      : logState.error
                        ? logState.error
                        : `实时输出${logState.truncated ? '（仅显示最近 64 KB）' : ''}`}
                  </span>
                  <button
                    type="button"
                    className="rh-pill-btn"
                    disabled={logState.loading}
                    onClick={() => handleReadLogs(item.requestKey, false)}
                  >
                    <RefreshCw className={logState.loading ? 'spin' : undefined} aria-hidden="true" />
                    <span>刷新</span>
                  </button>
                </div>
                {!logState.loading && !logState.error && (
                  <>
                    <pre className="remote-placement-log-pre">{logState.stdout || '（暂时还没有输出内容）'}</pre>
                    {logState.stderr && (
                      <pre className="remote-placement-log-pre is-err">{logState.stderr}</pre>
                    )}
                  </>
                )}
              </div>
            )}

            {item.advisoryConflict && (
              <div className="remote-placement-alert is-warning" role="alert">
                <ShieldAlert aria-hidden="true" />
                <span>检测到服务器上的任务进程仍在运行，已按实际运行状态显示。</span>
              </div>
            )}

            {(item.failureReason || item.adjudicationNote) && (
              <p className="remote-detail-muted">
                {item.failureReason}{item.failureReason && item.adjudicationNote ? ' · ' : ''}{item.adjudicationNote}
              </p>
            )}

            {isUnknown && (
              <div className="remote-adjudication-bar">
                <div className="remote-adjudication-label">
                  <AlertTriangle aria-hidden="true" />
                  <span>为避免重复执行，请先点击刷新检查服务器状态，或直接手动确认当前情况：</span>
                </div>
                <div className="remote-adjudication-actions">
                  {item.state === 'start_unknown' && (
                    <>
                      <button
                        type="button"
                        className="settings-outline"
                        disabled={busy}
                        onClick={() => handleAdjudicate(item.requestKey, 'confirm_running')}
                      >
                        确认正在运行
                      </button>
                      <button
                        type="button"
                        className="settings-outline"
                        disabled={busy}
                        onClick={() => handleAdjudicate(item.requestKey, 'confirm_never_started')}
                      >
                        确认没有启动
                      </button>
                    </>
                  )}
                  {item.state === 'stop_unknown' && (
                    <>
                      <button
                        type="button"
                        className="settings-outline"
                        disabled={busy}
                        onClick={() => handleAdjudicate(item.requestKey, 'confirm_stopped')}
                      >
                        确认已经停止
                      </button>
                      <button
                        type="button"
                        className="settings-outline"
                        disabled={busy}
                        onClick={() => handleAdjudicate(item.requestKey, 'confirm_running')}
                      >
                        确认仍在运行
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="settings-outline is-danger-outline"
                    disabled={busy}
                    onClick={() => handleAdjudicate(item.requestKey, 'abandon')}
                  >
                    不再跟踪
                  </button>
                </div>
              </div>
            )}

            {!terminal && (compact || composing) && (
              <div className="remote-inbox-row">
                <input
                  type="text"
                  aria-label="补充指令"
                  autoFocus={!compact}
                  disabled={busy}
                  placeholder="输入补充指令，离线时自动暂存"
                  value={inboxDrafts[item.requestKey] || ''}
                  onChange={(event) => setInboxDrafts((prev) => ({ ...prev, [item.requestKey]: event.target.value }))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) handleSendInbox(item.requestKey);
                  }}
                />
                <button
                  type="button"
                  className="rh-pill-btn"
                  disabled={busy || !(inboxDrafts[item.requestKey] || '').trim()}
                  onClick={() => handleSendInbox(item.requestKey)}
                >
                  <Send aria-hidden="true" />
                  <span>发送</span>
                </button>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );

  if (!compact) {
    return (
      <>
        <RemoteWorkspaceShell
          title="后台任务"
          count={placements.length}
          subtitle="断开连接后，任务仍会在远程主机上运行。"
          actions={
            <button
              type="button"
              className="primary-button"
              disabled={hosts.length === 0}
              onClick={handleCreate}
            >
              <Plus aria-hidden="true" />
              <span>新建任务</span>
            </button>
          }
        >
          <div className="rh-job-filters" role="group" aria-label="按任务状态筛选">
            {jobFilters.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {label} <span>{counts[id]}</span>
              </button>
            ))}
            <TabIndicator />
          </div>
          {visibleJobs.length ? listNode : <p role="status" className="rh-job-empty">没有符合该状态的任务</p>}
        </RemoteWorkspaceShell>
        {dialogs}
      </>
    );
  }

  return (
    <div className="remote-tunnels-view is-compact">
      <div className="remote-tunnels-inline-header">
        <span>后台任务（在服务器上运行命令并随时查看日志）</span>
        <button
          type="button"
          className="settings-outline"
          disabled={hosts.length === 0}
          onClick={handleCreate}
        >
          <Plus aria-hidden="true" />新建任务
        </button>
      </div>

      {placements.length === 0 ? (
        <SettingsEmptyState
          variant="inline" scene="jobs"
          title="暂无后台任务"
        />
      ) : listNode}

      {dialogs}
    </div>
  );
}
