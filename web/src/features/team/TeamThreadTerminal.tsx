import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  GitBranch,
  Moon,
  Play,
  RotateCcw,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  TeamThread,
  TeamThreadTerminalState,
  WorktreeSetupStatus,
} from '../../types/team';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { studioTerminalTheme } from '../terminal/terminal-themes';
import { teamWebglPool } from './team-webgl-pool';

export function TeamThreadTerminal({
  thread,
  worktreeSetup,
}: {
  thread: TeamThread;
  worktreeSetup?: WorktreeSetupStatus | null;
}) {
  const toast = useToast();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const lastSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const [termState, setTermState] = useState<TeamThreadTerminalState | null>(null);
  const [busy, setBusy] = useState(false);

  const applyReplay = useCallback((state: TeamThreadTerminalState) => {
    const term = termRef.current;
    if (!term) return;
    if (state.replayMode === 'snapshot' && state.replay) {
      term.reset();
      for (const step of state.replay.steps || []) {
        if (step.type === 'data' && step.data) {
          term.write(step.data);
        } else if (step.type === 'resize' && step.cols > 0 && step.rows > 0) {
          try { term.resize(step.cols, step.rows); } catch { /* ignore */ }
        }
      }
      lastSeqRef.current = state.sequence || 0;
    } else if (state.replayMode === 'delta' && state.delta) {
      term.write(state.delta);
      lastSeqRef.current = state.sequence || lastSeqRef.current;
    } else if (state.sequence) {
      lastSeqRef.current = state.sequence;
    }
  }, []);

  const acquireWebgl = useCallback((term: XTerm, leaseKey: string) => {
    if (webglRef.current) return;
    teamWebglPool.acquire(leaseKey, {
      release: () => {
        if (webglRef.current) {
          try { webglRef.current.dispose(); } catch { /* ignore */ }
          webglRef.current = null;
        }
      },
    });
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        try { addon.dispose(); } catch { /* ignore */ }
        if (webglRef.current === addon) webglRef.current = null;
        teamWebglPool.release(leaseKey);
      });
      term.loadAddon(addon);
      webglRef.current = addon;
    } catch {
      teamWebglPool.release(leaseKey);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const host = hostRef.current;
    if (!host) return;
    const leaseKey = `thread-term:${thread.id}`;
    lastSeqRef.current = 0;

    const term = new XTerm({
      allowProposedApi: false,
      convertEol: false,
      cursorBlink: true,
      fontFamily: 'var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
      fontSize: 12.5,
      lineHeight: 1.35,
      scrollback: 4000,
      theme: studioTerminalTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;

    try { fit.fit(); } catch { /* ignore */ }
    acquireWebgl(term, leaseKey);

    const dataDispose = term.onData((data) => {
      void window.piApi.teamThreadTerminalWrite?.(thread.id, data);
    });

    const sendResize = () => {
      try {
        fit.fit();
        if (term.cols > 0 && term.rows > 0) {
          void window.piApi.teamThreadTerminalResize?.(thread.id, term.cols, term.rows);
        }
      } catch {
        // Ignore transient resize errors.
      }
    };

    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(sendResize);
    });
    observer.observe(host);

    const offEvent = window.piApi.onTeamThreadTerminalEvent?.((event) => {
      if (!mountedRef.current || event.threadId !== thread.id) return;
      if (event.type === 'data') {
        if (event.sequence > lastSeqRef.current) {
          term.write(event.data);
          lastSeqRef.current = event.sequence;
        }
      } else if (event.type === 'status') {
        setTermState(event.terminal);
      }
    });

    async function attachAndBoot() {
      try {
        const attached = await window.piApi.teamThreadTerminalAttach(thread.id, { lastSequence: lastSeqRef.current });
        if (!mountedRef.current) return;
        setTermState(attached);
        applyReplay(attached);
        if (attached.status === 'idle' || attached.status === 'hibernated') {
          const started = await window.piApi.teamThreadTerminalStart(thread.id, {
            cols: term.cols || 100,
            rows: term.rows || 28,
          });
          if (!mountedRef.current) return;
          setTermState(started);
          applyReplay(started);
        }
        sendResize();
      } catch (cause) {
        if (mountedRef.current) toast.error(errorText(cause));
      }
    }
    void attachAndBoot();

    return () => {
      mountedRef.current = false;
      observer.disconnect();
      dataDispose.dispose();
      offEvent?.();
      teamWebglPool.release(leaseKey);
      if (webglRef.current) {
        try { webglRef.current.dispose(); } catch { /* ignore */ }
        webglRef.current = null;
      }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      void window.piApi.teamThreadTerminalDetach?.(thread.id);
    };
  }, [thread.id, acquireWebgl, applyReplay, toast]);

  async function handleStartOrRestart() {
    setBusy(true);
    try {
      const term = termRef.current;
      const started = await window.piApi.teamThreadTerminalStart(thread.id, {
        cols: term?.cols || 100,
        rows: term?.rows || 28,
      });
      setTermState(started);
      applyReplay(started);
      term?.focus();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleHibernate() {
    setBusy(true);
    try {
      await window.piApi.teamThreadTerminalHibernate(thread.id);
      setTermState((prev) => (prev ? { ...prev, status: 'hibernated' } : prev));
      toast.info('终端已休眠，可随时一键唤醒');
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function runQuickCommand(command: string) {
    if (!command) return;
    void window.piApi.teamThreadTerminalWrite?.(thread.id, `${command}\r`);
    termRef.current?.focus();
  }

  const verifyCmd = worktreeSetup?.trusted ? worktreeSetup.config.verifyCommand : '';
  const statusLabel = (() => {
    switch (termState?.status) {
      case 'running': return '运行中';
      case 'hibernated': return '已休眠';
      case 'exited': return `已退出 (${termState.exitCode ?? 0})`;
      case 'error': return '启动失败';
      default: return '就绪';
    }
  })();

  return (
    <div className="t2-terminal-wrap">
      <div className="t2-terminal-bar">
        <div className="t2-terminal-bar-left">
          <TerminalIcon size={13} />
          <span className={`t2-badge is-${termState?.status === 'running' ? 'success' : termState?.status === 'error' ? 'danger' : 'neutral'}`}>
            {statusLabel}
          </span>
          {termState?.branchName && (
            <span className="t2-branch-pill">
              <GitBranch size={11} />
              <span>{termState.branchName}</span>
            </span>
          )}
          {termState?.port ? (
            <span className="t2-mono-tag">PORT :{termState.port}</span>
          ) : null}
          {termState?.cwd && (
            <span className="t2-terminal-cwd" title={termState.cwd}>{termState.cwd}</span>
          )}
        </div>

        <div className="t2-terminal-bar-right">
          <button type="button" className="t2-chip" onClick={() => runQuickCommand('git status -sb')}>
            git status
          </button>
          <button type="button" className="t2-chip" onClick={() => runQuickCommand('git log -n 5 --oneline')}>
            git log
          </button>
          {verifyCmd && (
            <button type="button" className="t2-chip" onClick={() => runQuickCommand(verifyCmd)}>
              运行验证
            </button>
          )}
          {termState?.status === 'running' ? (
            <button
              type="button"
              className="t2-btn t2-btn-sm"
              disabled={busy}
              onClick={() => void handleHibernate()}
            >
              <Moon size={12} />
              <span>休眠</span>
            </button>
          ) : (
            <button
              type="button"
              className="t2-btn t2-btn-sm t2-btn-primary"
              disabled={busy}
              onClick={() => void handleStartOrRestart()}
            >
              {termState?.status === 'exited' ? <RotateCcw size={12} /> : <Play size={12} />}
              <span>{termState?.status === 'hibernated' ? '唤醒终端' : '启动终端'}</span>
            </button>
          )}
        </div>
      </div>

      {termState?.error && (
        <div className="t2-inline-alert is-danger">{termState.error}</div>
      )}

      <div
        className="t2-terminal-viewport"
        ref={hostRef}
        onClick={() => termRef.current?.focus()}
      />
    </div>
  );
}
