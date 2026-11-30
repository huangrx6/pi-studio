/**
 * Renderer-side error/warning reporter with strict re-entrancy protection,
 * client-side burst deduplication/rate limiting, and guaranteed no-throw
 * delivery to the main process (`window.piApi.logsReport`).
 *
 * Design invariants:
 * - Reporting failures (synchronous throws or rejected IPC promises) NEVER
 *   re-throw or emit `unhandledrejection`, preventing recursive report storms.
 * - Re-entrancy guard blocks nested reports triggered while already reporting.
 * - Never serializes DOM nodes, React fibers, or unbounded objects.
 */

import type {
  RendererLogErrorPayload,
  RendererLogReportPayload,
  RendererLogReportResult,
} from '../../types/log-types';

const MAX_NAME_CHARS = 64;
const MAX_MESSAGE_CHARS = 512;
const MAX_STACK_CHARS = 2_048;
const MAX_META_STRING_CHARS = 240;
const MAX_DEDUPE_KEYS = 64;
const DEFAULT_DEDUPE_WINDOW_MS = 3_000;
const DEFAULT_RATE_WINDOW_MS = 10_000;
const DEFAULT_MAX_REPORTS_PER_WINDOW = 15;

export type ReportTransport = (
  payload: RendererLogReportPayload,
) => Promise<RendererLogReportResult> | RendererLogReportResult | void;

export type RendererLogReporterOptions = {
  report?: ReportTransport;
  now?: () => number;
  dedupeWindowMs?: number;
  rateWindowMs?: number;
  maxReportsPerWindow?: number;
};

export type RendererReportInput = {
  level?: 'error' | 'warn';
  event: string;
  msg?: string;
  error?: unknown;
  ctx?: RendererLogReportPayload['ctx'];
  meta?: Record<string, unknown>;
};

export type RendererLogReporter = {
  reportError: (input: RendererReportInput) => boolean;
  reset: () => void;
};

function clipString(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 3))}...`;
}

function safeReadStringProp(obj: unknown, key: string): string {
  if (!obj || typeof obj !== 'object') return '';
  try {
    const raw = (obj as Record<string, unknown>)[key];
    return typeof raw === 'string' ? raw : '';
  } catch {
    return '';
  }
}

export function extractRendererError(error: unknown): RendererLogErrorPayload | undefined {
  if (error === undefined || error === null) return undefined;
  if (typeof error === 'string') {
    const message = clipString(error, MAX_MESSAGE_CHARS);
    return message ? { name: 'Error', message } : undefined;
  }
  if (typeof error !== 'object') {
    const message = clipString(String(error), MAX_MESSAGE_CHARS);
    return message ? { name: 'Error', message } : undefined;
  }

  const rawName = safeReadStringProp(error, 'name');
  const rawMessage = safeReadStringProp(error, 'message');
  const rawCode = safeReadStringProp(error, 'code');
  const rawStack = safeReadStringProp(error, 'stack');

  const name = rawName ? clipString(rawName, MAX_NAME_CHARS) : 'Error';
  const message = rawMessage
    ? clipString(rawMessage, MAX_MESSAGE_CHARS)
    : (() => {
        try {
          const text = String(error);
          return text && text !== '[object Object]' ? clipString(text, MAX_MESSAGE_CHARS) : '';
        } catch {
          return '';
        }
      })();
  const code = rawCode && rawCode.length <= 64 && !/\s/.test(rawCode) ? rawCode : undefined;
  const stack = rawStack ? clipString(rawStack, MAX_STACK_CHARS) : undefined;

  if (!message && !stack && !code) {
    return { name };
  }
  return {
    name,
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
    ...(stack ? { stack } : {}),
  };
}

function sanitizeClientMeta(
  meta: Record<string, unknown> | undefined,
): Record<string, string | number | boolean | null> | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  let count = 0;
  for (const [key, value] of Object.entries(meta)) {
    if (count >= 8) break;
    if (!key) continue;
    if (value === null || typeof value === 'boolean') {
      out[key] = value;
      count += 1;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
      count += 1;
    } else if (typeof value === 'string') {
      const clipped = clipString(value, MAX_META_STRING_CHARS);
      if (clipped) {
        out[key] = clipped;
        count += 1;
      }
    }
  }
  return count > 0 ? out : undefined;
}

function defaultTransport(payload: RendererLogReportPayload) {
  const api = typeof window !== 'undefined' ? window.piApi : undefined;
  if (typeof api?.logsReport !== 'function') return undefined;
  return api.logsReport(payload);
}

export function createRendererLogReporter(options: RendererLogReporterOptions = {}): RendererLogReporter {
  const transport = options.report ?? defaultTransport;
  const now = options.now ?? (() => Date.now());
  const dedupeWindowMs = Math.max(0, options.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS);
  const rateWindowMs = Math.max(100, options.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS);
  const maxReportsPerWindow = Math.max(1, options.maxReportsPerWindow ?? DEFAULT_MAX_REPORTS_PER_WINDOW);

  let reporting = false;
  let windowStart = 0;
  let windowCount = 0;
  const dedupeMap = new Map<string, number>();

  function reportError(input: RendererReportInput): boolean {
    if (reporting) return false;
    reporting = true;
    try {
      const currentNow = now();
      if (currentNow - windowStart >= rateWindowMs) {
        windowStart = currentNow;
        windowCount = 0;
      }
      if (windowCount >= maxReportsPerWindow) {
        return false;
      }

      const err = extractRendererError(input.error);
      const rawMsg = typeof input.msg === 'string' && input.msg.trim()
        ? input.msg
        : (err?.message || 'Unhandled renderer error');
      const msg = clipString(rawMsg, MAX_MESSAGE_CHARS);
      const level = input.level === 'warn' ? 'warn' : 'error';
      const event = typeof input.event === 'string' && input.event.startsWith('renderer.')
        ? input.event
        : 'renderer.error';

      const fingerprint = `${level}|${event}|${msg.slice(0, 120)}|${err?.name || ''}|${err?.code || ''}`;
      if (dedupeWindowMs > 0) {
        const lastSeen = dedupeMap.get(fingerprint);
        if (lastSeen !== undefined && currentNow - lastSeen < dedupeWindowMs) {
          return false;
        }
        if (dedupeMap.size >= MAX_DEDUPE_KEYS) {
          for (const [k, seenAt] of dedupeMap.entries()) {
            if (currentNow - seenAt >= dedupeWindowMs) dedupeMap.delete(k);
          }
          while (dedupeMap.size >= MAX_DEDUPE_KEYS) {
            const oldest = dedupeMap.keys().next().value;
            if (oldest === undefined) break;
            dedupeMap.delete(oldest);
          }
        }
        dedupeMap.set(fingerprint, currentNow);
      }

      windowCount += 1;
      const meta = sanitizeClientMeta(input.meta);
      const payload: RendererLogReportPayload = {
        level,
        event,
        msg,
        ...(input.ctx ? { ctx: input.ctx } : {}),
        ...(meta ? { meta } : {}),
        ...(err ? { err } : {}),
      };

      const result = transport(payload);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch(() => {
          // Swallow IPC rejection so reporting failure can never cause an unhandledrejection loop.
        });
      }
      return true;
    } catch {
      // Never throw back to caller or global error hooks.
      return false;
    } finally {
      reporting = false;
    }
  }

  function reset(): void {
    windowStart = 0;
    windowCount = 0;
    dedupeMap.clear();
  }

  return { reportError, reset };
}

type EventTargetLike = {
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener: (type: string, listener: (event: unknown) => void) => void;
};

let sharedReporter: RendererLogReporter | undefined;

export function getRendererLogReporter(): RendererLogReporter {
  if (!sharedReporter) {
    sharedReporter = createRendererLogReporter();
  }
  return sharedReporter;
}

export function installGlobalRendererErrorLogging({
  targetWindow = typeof window !== 'undefined' ? (window as unknown as EventTargetLike) : undefined,
  reporter = getRendererLogReporter(),
  sourceLabel = 'main',
}: {
  targetWindow?: EventTargetLike;
  reporter?: RendererLogReporter;
  sourceLabel?: string;
} = {}): () => void {
  if (!targetWindow || typeof targetWindow.addEventListener !== 'function') {
    return () => {};
  }

  const onError = (event: unknown) => {
    const errEvent = event as {
      error?: unknown;
      message?: unknown;
      filename?: unknown;
      lineno?: unknown;
      colno?: unknown;
    } | null;
    const msg = typeof errEvent?.message === 'string' && errEvent.message.trim()
      ? errEvent.message
      : undefined;
    reporter.reportError({
      level: 'error',
      event: 'renderer.error',
      msg,
      error: errEvent?.error ?? msg ?? 'Window error event',
      meta: {
        surface: sourceLabel,
        ...(typeof errEvent?.filename === 'string' && errEvent.filename ? { filename: errEvent.filename } : {}),
        ...(typeof errEvent?.lineno === 'number' ? { lineno: errEvent.lineno } : {}),
        ...(typeof errEvent?.colno === 'number' ? { colno: errEvent.colno } : {}),
      },
    });
  };

  const onUnhandledRejection = (event: unknown) => {
    const rejEvent = event as { reason?: unknown } | null;
    reporter.reportError({
      level: 'error',
      event: 'renderer.unhandled_rejection',
      error: rejEvent?.reason ?? 'Unhandled promise rejection',
      meta: { surface: sourceLabel },
    });
  };

  targetWindow.addEventListener('error', onError);
  targetWindow.addEventListener('unhandledrejection', onUnhandledRejection);

  return () => {
    targetWindow.removeEventListener('error', onError);
    targetWindow.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
}
