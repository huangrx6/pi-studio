import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  FileDown,
  FileText,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal as TerminalIcon,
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
import { RemoteHeroSculpture, RemoteStageFrame, RemoteWorkspaceShell } from './RemoteHostsStage';

const TERMINAL_STATES = new Set<RemotePlacementState>([
  'exited',
  'stopped',
  'failed',
  'abandoned',
  'fenced',
]);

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
  onRequestCreate,
}: {
  hosts: RemoteHost[];
  fixedHostId?: string;
  compact?: boolean;
  onHostUpdated?: (host: RemoteHost) => void;
  onAddHost?: () => void;
  onImportSsh?: () => void;
  onRequestCreate?: () => void;
}) {
  const [placements, setPlacements] = useState<RemotePlacementSummary[] | null>(null);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [launchOpen, setLaunchOpen] = useState(false);
  const [inboxDrafts, setInboxDrafts] = useState<Record<string, string>>({});
  const [logsByKey, setLogsByKey] = useState<Record<string, LogPanelState>>({});
  const [challengeState, setChallengeState] = useState<{
    challenge: RemoteHostFingerprintChallenge;
    retry: () => void;
  } | null>(null);
  const toast = useSettingsToast();

  const loadPlacements = useCallback(async () => {
    try {
      const list = await window.piApi.remotePlacementsList(fixedHostId);
      setPlacements(list);
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }, [fixedHostId, toast]);

  useEffect(() => {
    void loadPlacements();
  }, [loadPlacements]);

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
    return (
      <div className={compact ? undefined : 'rh-loading-center'}>
        <LoadingState variant="section">正在读取后台任务…</LoadingState>
      </div>
    );
  }

  const activeCount = placements.filter((p) => !TERMINAL_STATES.has(p.state)).length;
  const unknownCount = placements.filter((p) => p.state === 'start_unknown' || p.state === 'stop_unknown').length;
  const terminalCount = placements.length - activeCount;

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
              upsertPlacement(res.placement);
              toast(res.note || '后台任务已启动', 'success');
            } else if (res.challenge) {
              setChallengeState({
                challenge: res.challenge,
                retry: () => {
                  void window.piApi.remotePlacementLaunch(input).then((retryRes) => {
                    if (retryRes.ok) {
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
          sectionLabel="后台任务 · 免常驻执行"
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
        >
          {/* Distinct Kinetic Core + Bottom 4-Pillar Console Capability Strip */}
          <section className="rh-job-showcase">
            <div className="rh-job-showcase-top">
              <RemoteHeroSculpture art="placements" className="rh-sculpture-core" />
              <div className="rh-hero-copy">
                <h1 className="rh-stage-title">让云端后台任务随时处于掌控之中</h1>
                <p className="rh-stage-sub">免装常驻程序，实时追踪输出日志并随时发送补充指令</p>
              </div>
              <div className="rh-stage-actions">
                {hosts.length > 0 ? (
                  <button type="button" className="rh-cta-primary" onClick={handleCreate}>
                    <Plus aria-hidden="true" />
                    <span>新建后台任务</span>
                    <ArrowRight aria-hidden="true" />
                  </button>
                ) : onAddHost ? (
                  <>
                    <button type="button" className="rh-cta-primary" onClick={onAddHost}>
                      <Plus aria-hidden="true" />
                      <span>先添加远程主机</span>
                      <ArrowRight aria-hidden="true" />
                    </button>
                    {onImportSsh && (
                      <button type="button" className="rh-cta-glass" onClick={onImportSsh}>
                        <FileDown aria-hidden="true" />
                        <span>导入 SSH 配置</span>
                      </button>
                    )}
                  </>
                ) : null}
              </div>
            </div>

            <div className="rh-console-strip" aria-hidden="true">
              <div className="rh-console-cell">
                <code>tmux / nohup</code>
                <span>断线不断任务</span>
              </div>
              <div className="rh-console-cell">
                <code>stdout / stderr</code>
                <span>随时拉取实时日志</span>
              </div>
              <div className="rh-console-cell">
                <code>inbox &gt;&gt;</code>
                <span>运行中发送补充指令</span>
              </div>
              <div className="rh-console-cell">
                <code>zero-daemon</code>
                <span>免装服务器常驻端</span>
              </div>
            </div>
          </section>
        </RemoteStageFrame>
        {dialogs}
      </>
    );
  }

  const listNode = (
    <div className={compact ? 'remote-placement-list' : 'rh-placement-stack'}>
      {placements.map((item) => {
        const busy = busyKeys.has(item.requestKey);
        const terminal = TERMINAL_STATES.has(item.state);
        const isUnknown = item.state === 'start_unknown' || item.state === 'stop_unknown';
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
                {!compact && (
                  <div className={`rh-avatar ${statusClass}`}>
                    <TerminalIcon aria-hidden="true" />
                    <span className={`rh-avatar-dot ${statusClass}`} aria-hidden="true" />
                  </div>
                )}
                <div className="rh-row-body">
                  <div className="remote-host-head">
                    {compact && (
                      <span className={`remote-status-dot ${statusClass}`} aria-hidden="true" />
                    )}
                    <strong>{item.taskTitle || item.requestKey}</strong>
                    <span className="remote-host-badge is-muted">{item.driver}</span>
                    {!fixedHostId && item.hostName && (
                      <span className="remote-host-badge is-muted">{item.hostName}</span>
                    )}
                    <span className={`rh-status-pill ${statusClass}`}>
                      {placementStateLabel(item.state)}
                    </span>
                  </div>

                  <div className="remote-host-sub">
                    {item.workdir && <code>{item.workdir}</code>}
                    {item.agentPid && <span>· PID {item.agentPid}</span>}
                    {item.exitCodeHint !== null && <span>· 退出码 {item.exitCodeHint}</span>}
                  </div>
                </div>
              </div>

              <div className={compact ? 'remote-host-actions' : 'rh-row-right'}>
                {!compact && (
                  <button
                    type="button"
                    className={`rh-pill-btn${logState ? ' is-live' : ''}`}
                    onClick={() => handleReadLogs(item.requestKey, true)}
                  >
                    <FileText aria-hidden="true" />
                    <span>{logState ? '收起日志' : '日志'}</span>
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
                      <RefreshCw className={busy ? 'is-spinning' : undefined} aria-hidden="true" />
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

            {item.commandSummary && (
              <code className="remote-placement-cmd">$ {item.commandSummary}</code>
            )}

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
                    <RefreshCw className={logState.loading ? 'is-spinning' : undefined} aria-hidden="true" />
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

            {!terminal && (
              <div className="remote-inbox-row">
                <input
                  type="text"
                  placeholder="给运行中的任务发一条补充说明（离线时自动暂存）…"
                  value={inboxDrafts[item.requestKey] || ''}
                  onChange={(event) => setInboxDrafts((prev) => ({ ...prev, [item.requestKey]: event.target.value }))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') handleSendInbox(item.requestKey);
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
          art="placements"
          title="后台任务"
          count={placements.length}
          subtitle="在远程服务器上启动命令行或 AI 工具任务，实时追踪日志并发送后续指令"
          actions={
            <button
              type="button"
              className="rh-cta-primary rh-cta-sm"
              disabled={hosts.length === 0}
              onClick={handleCreate}
            >
              <Plus aria-hidden="true" />
              <span>新建任务</span>
            </button>
          }
          footer={
            <>
              <span>共 {placements.length} 项任务 · {activeCount} 项进行中</span>
              <span>断开连接后任务仍在服务器继续运行</span>
            </>
          }
        >
          <div className="rh-ops-metrics">
            <div className="rh-ops-metric is-live">
              <span>进行中</span>
              <strong>{activeCount}</strong>
            </div>
            <div className={`rh-ops-metric${unknownCount > 0 ? ' is-warn' : ''}`}>
              <span>待确认</span>
              <strong>{unknownCount}</strong>
            </div>
            <div className="rh-ops-metric">
              <span>已结束</span>
              <strong>{terminalCount}</strong>
            </div>
          </div>
          {listNode}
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
          <Plus aria-hidden="true" /> 新建任务
        </button>
      </div>

      {placements.length === 0 ? (
        <SettingsEmptyState
          variant="inline"
          title="还没有后台任务"
          description="无需在服务器额外安装常驻程序：可以直接启动命令行或 AI 工具任务，随时查看运行状态与实时日志。"
          actions={hosts.length > 0 ? (
            <button
              type="button"
              className="settings-save"
              onClick={handleCreate}
            >
              <Plus aria-hidden="true" /> 新建任务
            </button>
          ) : undefined}
        />
      ) : listNode}

      {dialogs}
    </div>
  );
}
