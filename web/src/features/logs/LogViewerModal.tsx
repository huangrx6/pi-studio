import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Download,
  FolderOpen,
  RotateCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { formatFileSize } from '../../shared/files/filesize';
import { restoreDismissedFocus } from '../../shared/lib/keyboard-navigation';
import { LoadingState } from '../../shared/ui/LoadingState';
import { JsonViewer } from '../../shared/ui/JsonViewer';
import { Select } from '../../shared/ui/Select';
import { LogsEmptyVisual } from '../../shared/settings/SettingsEmptyVisuals';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { LogLevel, LogQueryCursor, LogRecord, LogScope, SecretCacheState } from '../../types/log-types';
import {
  LOG_DAYS_OPTIONS,
  LOG_LEVEL_LABELS,
  LOG_SCOPE_LABELS,
  LOG_SCOPE_OPTIONS,
  formatLogTimestamp,
  matchesLiveLogFilter,
  mergeLiveLogEntry,
} from './log-viewer-helpers';
import '../../shared/styles/modal-motion.css';
import './styles/log-viewer.css';

type LogViewerModalProps = {
  open: boolean;
  onClose: () => void;
};

const LEVEL_CHIPS: Array<{ value: '' | LogLevel; label: string }> = [
  { value: '', label: '全部' },
  { value: 'error', label: '错误' },
  { value: 'warn', label: '警告' },
  { value: 'info', label: '信息' },
  { value: 'debug', label: '调试' },
];

export function LogViewerModal({ open, onClose }: LogViewerModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const toast = useSettingsToast();
  const confirmation = useActionConfirmation();

  const [level, setLevel] = useState<'' | LogLevel>('');
  const [scope, setScope] = useState<'' | LogScope>('');
  const [days, setDays] = useState('1');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');

  const [items, setItems] = useState<LogRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<LogQueryCursor | null>(null);
  const [secretCacheState, setSecretCacheState] = useState<SecretCacheState>('ready');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const requestSeqRef = useRef(0);
  const markReadTimerRef = useRef<number | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!dialog.open) dialog.showModal();
      void window.piApi.logsMarkRead?.().catch(() => {});
    } else if (dialog.open) {
      dialog.close();
      restoreDismissedFocus(previousFocusRef.current);
      previousFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (markReadTimerRef.current !== null) {
        window.clearTimeout(markReadTimerRef.current);
        markReadTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(queryInput), 180);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const fetchLogs = useCallback(async (cursor?: LogQueryCursor | null) => {
    if (typeof window.piApi.logsQuery !== 'function') return;
    const seq = ++requestSeqRef.current;
    const append = Boolean(cursor);
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError('');
    try {
      const res = await window.piApi.logsQuery({
        days: Number(days) || 1,
        limit: 150,
        ...(level ? { levels: [level] } : {}),
        ...(scope ? { scopes: [scope] } : {}),
        ...(query.trim() ? { query: query.trim() } : {}),
        ...(cursor ? { cursor } : {}),
      });
      if (seq !== requestSeqRef.current) return;
      setSecretCacheState(res.secretCacheState);
      setNextCursor(res.nextCursor);
      setItems((prev) => (append ? [...prev, ...res.items] : res.items));
    } catch (cause) {
      if (seq !== requestSeqRef.current) return;
      setError(errorText(cause));
    } finally {
      if (seq === requestSeqRef.current) {
        if (append) setLoadingMore(false);
        else setLoading(false);
      }
    }
  }, [days, level, scope, query]);

  useEffect(() => {
    if (!open) return;
    setExpandedKey(null);
    void fetchLogs(null);
  }, [open, fetchLogs, refreshToken]);

  useEffect(() => {
    if (!open || typeof window.piApi.onLogsEvent !== 'function') return undefined;
    const scheduleMarkRead = () => {
      if (markReadTimerRef.current !== null) return;
      markReadTimerRef.current = window.setTimeout(() => {
        markReadTimerRef.current = null;
        void window.piApi.logsMarkRead?.().catch(() => {});
      }, 300);
    };
    return window.piApi.onLogsEvent((event) => {
      if (event.status?.secretCacheState) {
        setSecretCacheState(event.status.secretCacheState);
      }
      const incoming = event.kind === 'entry' && event.record
        ? [event.record]
        : event.kind === 'batch' && Array.isArray(event.records)
          ? event.records
          : [];
      if (incoming.length === 0) return;
      const matching = incoming.filter((rec) => matchesLiveLogFilter(rec, { level, scope, query }));
      if (matching.length > 0) {
        setItems((prev) => {
          let next = prev;
          for (const rec of matching) next = mergeLiveLogEntry(next, rec, 500);
          return next;
        });
      }
      if (incoming.some((rec) => rec.level === 'error')) {
        scheduleMarkRead();
      }
    });
  }, [open, level, scope, query]);

  async function handleExport() {
    if (exporting || typeof window.piApi.logsExportPreview !== 'function' || typeof window.piApi.logsExport !== 'function') return;
    setExporting(true);
    try {
      const preview = await window.piApi.logsExportPreview();
      const skeletonNotice = preview.secretCacheState !== 'ready'
        ? ' 注意：系统安全存储当前未就绪，导出条目仅为不含自由文本的安全骨架。'
        : '';
      const accepted = await confirmation.confirm({
        title: '导出诊断日志包？',
        description: `将导出最近 ${preview.daysIncluded} 天内共 ${preview.entryCount} 条已脱敏日志（错误 ${preview.errorCount} / 警告 ${preview.warnCount}，预计体积 ${formatFileSize(preview.estimatedBytes)}）。导出前已执行二次脱敏，不包含本地路径与凭据。${skeletonNotice}`,
        confirmLabel: '选择保存位置',
      });
      if (!accepted) return;
      const result = await window.piApi.logsExport();
      if (result.saved) {
        toast(`诊断日志包已导出（${result.entryCount} 条，${formatFileSize(result.bytes)}）。`);
      }
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setExporting(false);
    }
  }

  async function handleOpenDir() {
    if (typeof window.piApi.logsOpenDir !== 'function') return;
    try {
      await window.piApi.logsOpenDir();
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }

  async function handleCopyRecord(record: LogRecord) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(record, null, 2));
      toast('已复制该条脱敏日志 JSON。');
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }

  const hasFilters = Boolean(level || scope || queryInput.trim());

  const selectedEntry = useMemo(() => {
    if (items.length === 0) return null;
    if (expandedKey) {
      const idx = items.findIndex((rec, i) => `${rec.ts}-${rec.event}-${i}` === expandedKey);
      if (idx >= 0) return { key: expandedKey, record: items[idx] };
    }
    return { key: `${items[0].ts}-${items[0].event}-0`, record: items[0] };
  }, [items, expandedKey]);

  const isHealthyEmpty = level === 'error' && !scope && !query.trim();

  return (
    <dialog
      ref={dialogRef}
      className="log-viewer-dialog native-dialog-motion"
      aria-label="应用日志"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
    >
      <header className="log-viewer-header">
        <div className="log-viewer-title-group">
          <span className="log-viewer-title-icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2.5" y="3.5" width="15" height="13" rx="3" />
              <circle cx="6.2" cy="8.2" r="1" fill="currentColor" stroke="none" />
              <path d="M9.2 8.2h4.8" />
              <circle cx="6.2" cy="12" r="1" fill="currentColor" stroke="none" opacity="0.55" />
              <path d="M9.2 12h3.4" opacity="0.55" />
            </svg>
          </span>
          <h2 className="log-viewer-title">应用日志</h2>
          <span className="log-viewer-count">{items.length} 条</span>
        </div>

        <div className="log-viewer-actions">
          <button
            type="button"
            className="log-viewer-tool-btn"
            disabled={loading}
            onClick={() => setRefreshToken((n) => n + 1)}
          >
            <RotateCw className={loading ? 'spin' : ''} aria-hidden="true" />
            <span>刷新</span>
          </button>
          <button
            type="button"
            className="log-viewer-tool-btn"
            disabled={exporting}
            onClick={() => void handleExport()}
          >
            <Download aria-hidden="true" />
            <span>导出</span>
          </button>
          <button
            type="button"
            className="log-viewer-tool-btn"
            onClick={() => void handleOpenDir()}
          >
            <FolderOpen aria-hidden="true" />
            <span>目录</span>
          </button>
          <span className="log-viewer-actions-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-button"
            title="关闭"
            aria-label="关闭日志查看器"
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      </header>

      {secretCacheState === 'failed' && (
        <p className="log-viewer-banner" role="alert">
          系统安全存储当前不可用，日志已进入安全骨架模式（仅显示时间、级别与事件名，不展示自由文本）。
        </p>
      )}

      <div className="log-viewer-toolbar">
        <div className="log-viewer-levels" role="group" aria-label="日志级别筛选">
          {LEVEL_CHIPS.map((chip) => (
            <button
              key={chip.value || 'all'}
              type="button"
              className={`log-viewer-level-chip${level === chip.value ? ' is-active' : ''}`}
              data-level={chip.value || 'all'}
              aria-pressed={level === chip.value}
              onClick={() => setLevel(chip.value)}
            >
              {(chip.value === 'error' || chip.value === 'warn') && (
                <i className="log-viewer-chip-dot" data-level={chip.value} aria-hidden="true" />
              )}
              <span>{chip.label}</span>
            </button>
          ))}
        </div>

        <div className="log-viewer-filters-right">
          <div className="log-viewer-search">
            <Search aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索日志关键词"
              placeholder="搜索事件或关键词…"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
            />
            {queryInput && (
              <button
                type="button"
                className="log-viewer-search-clear"
                aria-label="清空搜索"
                onClick={() => {
                  setQueryInput('');
                  setQuery('');
                }}
              >
                <X aria-hidden="true" />
              </button>
            )}
          </div>
          <Select
            label="按模块筛选"
            value={scope}
            options={LOG_SCOPE_OPTIONS}
            onChange={(val) => setScope(val as '' | LogScope)}
          />
          <Select
            label="按时间范围筛选"
            value={days}
            options={LOG_DAYS_OPTIONS}
            onChange={setDays}
          />
        </div>
      </div>

      {error && <p className="log-viewer-banner" role="alert">{error}</p>}

      {loading && items.length === 0 ? (
        <div className="log-viewer-empty-stage">
          <LoadingState variant="section">正在读取并脱敏日志…</LoadingState>
        </div>
      ) : items.length === 0 ? (
        <div className="log-viewer-empty-stage">
          <div className="log-viewer-empty-card">
            <div className="log-viewer-empty-visual">
              <LogsEmptyVisual healthy={isHealthyEmpty} />
            </div>
            <h3>
              {isHealthyEmpty ? '暂无错误日志' : hasFilters ? '暂无匹配日志' : '暂无日志'}
            </h3>
            <p>
              {isHealthyEmpty
                ? '当前运行正常'
                : hasFilters
                  ? '可调整上方筛选条件或时间范围'
                  : '所选时段内暂无记录'}
            </p>
          </div>
        </div>
      ) : (
        <div className="log-viewer-split">
          <div className="log-viewer-stream">
            <ul className="log-viewer-list">
              {items.map((record, index) => {
                const key = `${record.ts}-${record.event}-${index}`;
                const active = selectedEntry?.key === key;
                return (
                  <li key={key} className={`log-viewer-item${active ? ' is-active' : ''}`} data-level={record.level}>
                    <button
                      type="button"
                      className="log-viewer-item-summary"
                      aria-current={active ? 'true' : undefined}
                      onClick={() => setExpandedKey(key)}
                    >
                      <span
                        className="log-viewer-dot"
                        data-level={record.level}
                        title={LOG_LEVEL_LABELS[record.level] || record.level}
                        aria-hidden="true"
                      />
                      <span className="log-viewer-row-body">
                        <span className="log-viewer-row-top">
                          <span className="log-viewer-event">{record.event}</span>
                          <span className="log-viewer-time">{formatLogTimestamp(record.ts)}</span>
                        </span>
                        <span className="log-viewer-row-sub">
                          <span className="log-viewer-msg">
                            {record.msg || (record.redaction === 'skeleton' ? '[安全骨架]' : LOG_SCOPE_LABELS[record.scope] || record.scope)}
                          </span>
                          {(record.fatal || record.repeated) && (
                            <span className="log-viewer-badges">
                              {record.fatal && <span className="log-viewer-fatal-tag">致命</span>}
                              {record.repeated && <span className="log-viewer-repeat-tag">×{record.repeated}</span>}
                            </span>
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <aside className="log-viewer-inspector" aria-label="日志详情">
            {selectedEntry && (
              <>
                <div className="log-viewer-inspector-head">
                  <div className="log-viewer-inspector-meta">
                    <span className="log-viewer-pill" data-level={selectedEntry.record.level}>
                      {LOG_LEVEL_LABELS[selectedEntry.record.level] || selectedEntry.record.level}
                    </span>
                    <span className="log-viewer-scope">
                      {LOG_SCOPE_LABELS[selectedEntry.record.scope] || selectedEntry.record.scope}
                    </span>
                    <span className="log-viewer-scope">{selectedEntry.record.process}</span>
                  </div>
                  <button
                    type="button"
                    className="log-viewer-tool-btn"
                    onClick={() => void handleCopyRecord(selectedEntry.record)}
                  >
                    <Copy aria-hidden="true" />
                    <span>复制 JSON</span>
                  </button>
                </div>

                <div className="log-viewer-inspector-summary">
                  <strong>{selectedEntry.record.event}</strong>
                  {selectedEntry.record.msg && <p>{selectedEntry.record.msg}</p>}
                  <span className="log-viewer-inspector-ts">{selectedEntry.record.ts}</span>
                </div>

                <div className="log-viewer-inspector-json">
                  <div className="log-viewer-json-card">
                    <JsonViewer value={selectedEntry.record} collapsed={3} maxHeight={420} />
                  </div>
                </div>
              </>
            )}
          </aside>
        </div>
      )}

      <footer className="log-viewer-footer">
        <span className="log-viewer-footer-safe">
          <ShieldCheck aria-hidden="true" />
          <span>敏感凭据与路径已在本地自动脱敏</span>
        </span>
        <div className="log-viewer-footer-right">
          {nextCursor && (
            <button
              type="button"
              className="log-viewer-tool-btn"
              disabled={loadingMore}
              onClick={() => void fetchLogs(nextCursor)}
            >
              {loadingMore ? '加载中…' : '加载更早日志'}
            </button>
          )}
          <span className="log-viewer-esc-hint">
            <kbd>Esc</kbd> 关闭
          </span>
        </div>
      </footer>
      {confirmation.dialog}
    </dialog>
  );
}
