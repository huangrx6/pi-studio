const {
  MAX_ERROR_MESSAGE_BYTES, MAX_ERROR_STACK_BYTES, MAX_MSG_BYTES,
  normalizeEvent, normalizeLevel, normalizeScope, redactExportValue, redactString, truncateUtf8,
} = require('./log-redaction.cjs');
const { formatLocalDate, shiftLocalDate } = require('./log-files.cjs');

const DEFAULT_QUERY_LIMIT = 200;
const MAX_QUERY_LIMIT = 500;
const DEFAULT_QUERY_MAX_SCAN_BYTES = 10 * 1024 * 1024;
const DEFAULT_QUERY_MAX_SCAN_LINES = 20_000;
const READ_CHUNK_BYTES = 16 * 1024;

function matchesQuery(record, filters) {
  if (filters.levels && !filters.levels.has(record.level)) return false;
  if (filters.scopes && !filters.scopes.has(record.scope)) return false;
  if (filters.sessionId && record.ctx?.sessionId !== filters.sessionId) return false;
  if (filters.serverName && record.ctx?.serverName !== filters.serverName) return false;
  if (filters.pluginId && record.ctx?.pluginId !== filters.pluginId) return false;
  if (filters.query) {
    const haystack = [
      record.msg,
      record.event,
      record.scope,
      record.err?.message,
      record.err?.code,
      record.ctx ? Object.values(record.ctx).join(' ') : '',
    ].filter(Boolean).join(' ').toLowerCase();
    if (!haystack.includes(filters.query)) return false;
  }
  return true;
}

function sanitizeQueriedRecord(rawRecord, readOptions, secretsReady) {
  if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) return null;
  const ts = typeof rawRecord.ts === 'string' && rawRecord.ts.length <= 64 ? rawRecord.ts : '';
  const level = normalizeLevel(rawRecord.level);
  const proc = rawRecord.process === 'renderer' || rawRecord.process === 'worker' ? rawRecord.process : 'main';
  const scope = normalizeScope(rawRecord.scope);
  const event = normalizeEvent(rawRecord.event);
  const fatal = rawRecord.fatal === true ? true : undefined;
  const repeated = Number.isInteger(rawRecord.repeated) && rawRecord.repeated > 1 ? rawRecord.repeated : undefined;

  // Fail-closed on read: if the secret cache is not ready (warming/slow/failed),
  // never return or search free text from JSONL files (which could be manually edited).
  if (!secretsReady) {
    return {
      ts,
      level,
      process: proc,
      scope,
      event,
      msg: '',
      redaction: 'skeleton',
      ...(fatal ? { fatal } : {}),
      ...(repeated ? { repeated } : {}),
    };
  }

  const msg = truncateUtf8(redactString(rawRecord.msg ?? '', readOptions), MAX_MSG_BYTES);
  const redaction = rawRecord.redaction === 'skeleton' ? 'skeleton' : undefined;
  const ctx = rawRecord.ctx && typeof rawRecord.ctx === 'object' && !Array.isArray(rawRecord.ctx)
    ? redactExportValue(rawRecord.ctx, readOptions)
    : undefined;
  const meta = rawRecord.meta && typeof rawRecord.meta === 'object' && !Array.isArray(rawRecord.meta)
    ? redactExportValue(rawRecord.meta, readOptions)
    : undefined;
  let err;
  if (rawRecord.err && typeof rawRecord.err === 'object' && !Array.isArray(rawRecord.err)) {
    const redactedErr = redactExportValue(rawRecord.err, readOptions);
    if (redactedErr && typeof redactedErr === 'object') {
      if (typeof redactedErr.message === 'string') {
        redactedErr.message = truncateUtf8(redactedErr.message, MAX_ERROR_MESSAGE_BYTES);
      }
      if (typeof redactedErr.stack === 'string') {
        redactedErr.stack = truncateUtf8(redactedErr.stack, MAX_ERROR_STACK_BYTES);
      }
      err = redactedErr;
    }
  }

  return {
    ts,
    level,
    process: proc,
    scope,
    event,
    msg,
    ...(fatal ? { fatal } : {}),
    ...(redaction ? { redaction } : {}),
    ...(ctx && Object.keys(ctx).length > 0 ? { ctx } : {}),
    ...(meta && Object.keys(meta).length > 0 ? { meta } : {}),
    ...(err && Object.keys(err).length > 0 ? { err } : {}),
    ...(repeated ? { repeated } : {}),
  };
}

function createLogQuery({
  flush, now, timeZone, fsAsync, listLogFiles, formatOptions, evaluateSecretCacheState, getSecretCacheMode,
}) {
  /**
   * Reverse chronological bounded query across sequential single-writer files
   * (`date DESC, seq DESC`) using byte-offset cursor `{ file, offset }`.
   * Re-redacts every parsed record on read before filtering/returning so
   * manually edited JSONL files can never leak secrets or serve as a search oracle.
   */
  async function queryLogs(params = {}) {
    await flush();
    const secretsReady = evaluateSecretCacheState() === 'ready';
    const readOptions = formatOptions();
    const limit = Math.max(1, Math.min(MAX_QUERY_LIMIT, Number(params.limit) || DEFAULT_QUERY_LIMIT));
    const maxScanBytes = Math.max(4_096, Number(params.maxScanBytes) || DEFAULT_QUERY_MAX_SCAN_BYTES);
    const maxScanLines = Math.max(10, Number(params.maxScanLines) || DEFAULT_QUERY_MAX_SCAN_LINES);
    const today = formatLocalDate(now(), timeZone);
    const days = params.days === undefined ? 1 : Number(params.days);
    const fromDate = typeof params.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.fromDate)
      ? params.fromDate
      : (Number.isInteger(days) && days > 0 ? shiftLocalDate(today, -(days - 1)) : '');
    const toDate = typeof params.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.toDate)
      ? params.toDate
      : '';

    const filters = {
      levels: Array.isArray(params.levels) && params.levels.length > 0 ? new Set(params.levels) : null,
      scopes: Array.isArray(params.scopes) && params.scopes.length > 0 ? new Set(params.scopes) : null,
      sessionId: typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : '',
      serverName: typeof params.serverName === 'string' && params.serverName ? params.serverName : '',
      pluginId: typeof params.pluginId === 'string' && params.pluginId ? params.pluginId : '',
      query: typeof params.query === 'string' && params.query.trim() ? params.query.trim().toLowerCase() : '',
    };

    const allFiles = (await listLogFiles())
      .filter((file) => (!fromDate || file.date >= fromDate) && (!toDate || file.date <= toDate))
      .sort((left, right) => (
        right.date.localeCompare(left.date)
        || right.seq - left.seq
      ));

    let startIndex = 0;
    let startOffset = null;
    if (params.cursor && typeof params.cursor.file === 'string') {
      const idx = allFiles.findIndex((file) => file.name === params.cursor.file);
      if (idx === -1) {
        return {
          items: [],
          nextCursor: null,
          truncatedByScanLimit: false,
          scannedBytes: 0,
          scannedLines: 0,
          secretCacheState: getSecretCacheMode(),
        };
      }
      startIndex = idx;
      const requested = Number(params.cursor.offset);
      startOffset = Number.isFinite(requested) ? Math.max(0, Math.trunc(requested)) : allFiles[idx].size;
    }

    const items = [];
    let nextCursor = null;
    let scannedBytes = 0;
    let scannedLines = 0;
    let truncatedByScanLimit = false;
    let stopped = false;

    for (let fileIndex = startIndex; fileIndex < allFiles.length && !stopped; fileIndex += 1) {
      const file = allFiles[fileIndex];
      let position = fileIndex === startIndex && startOffset !== null
        ? Math.min(file.size, startOffset)
        : file.size;
      if (position <= 0) continue;

      const handle = await fsAsync.open(file.path, 'r');
      let trailing = Buffer.alloc(0);
      try {
        while (position > 0 && !stopped) {
          const readSize = Math.min(READ_CHUNK_BYTES, position);
          const start = position - readSize;
          const chunk = Buffer.allocUnsafe(readSize);
          const { bytesRead } = await handle.read(chunk, 0, readSize, start);
          const slice = bytesRead === readSize ? chunk : chunk.subarray(0, bytesRead);
          const combined = trailing.length > 0 ? Buffer.concat([slice, trailing]) : slice;

          const firstNewline = combined.indexOf(0x0a);
          if (firstNewline === -1) {
            trailing = combined;
            position = start;
            continue;
          }

          trailing = combined.subarray(0, firstNewline);
          const lines = [];
          let cursor = firstNewline + 1;
          while (cursor < combined.length) {
            const nextNewline = combined.indexOf(0x0a, cursor);
            const lineEnd = nextNewline === -1 ? combined.length : nextNewline;
            const lineBuf = combined.subarray(cursor, lineEnd);
            if (lineBuf.length > 0) {
              lines.push({
                buf: lineBuf,
                lineStartOffset: start + cursor,
                lineEndOffset: start + lineEnd,
              });
            }
            if (nextNewline === -1) break;
            cursor = nextNewline + 1;
          }

          for (let i = lines.length - 1; i >= 0; i -= 1) {
            const line = lines[i];
            const lineBytes = line.buf.length + 1;
            if (scannedBytes + lineBytes > maxScanBytes || scannedLines + 1 > maxScanLines) {
              truncatedByScanLimit = true;
              nextCursor = { file: file.name, offset: line.lineEndOffset };
              stopped = true;
              break;
            }
            scannedBytes += lineBytes;
            scannedLines += 1;

            let rawRecord = null;
            try {
              rawRecord = JSON.parse(line.buf.toString('utf8'));
            } catch {
              continue;
            }
            const record = sanitizeQueriedRecord(rawRecord, readOptions, secretsReady);
            if (record && matchesQuery(record, filters)) {
              items.push(record);
              if (items.length >= limit) {
                if (line.lineStartOffset > 0) {
                  nextCursor = { file: file.name, offset: line.lineStartOffset };
                } else if (fileIndex + 1 < allFiles.length) {
                  nextCursor = { file: allFiles[fileIndex + 1].name, offset: allFiles[fileIndex + 1].size };
                }
                stopped = true;
                break;
              }
            }
          }
          position = start;
        }

        if (!stopped && position === 0 && trailing.length > 0) {
          const lineBytes = trailing.length + 1;
          if (scannedBytes + lineBytes > maxScanBytes || scannedLines + 1 > maxScanLines) {
            truncatedByScanLimit = true;
            nextCursor = { file: file.name, offset: trailing.length };
            stopped = true;
          } else {
            scannedBytes += lineBytes;
            scannedLines += 1;
            let rawRecord = null;
            try {
              rawRecord = JSON.parse(trailing.toString('utf8'));
            } catch {
              rawRecord = null;
            }
            const record = sanitizeQueriedRecord(rawRecord, readOptions, secretsReady);
            if (record && matchesQuery(record, filters)) {
              items.push(record);
              if (items.length >= limit) {
                if (fileIndex + 1 < allFiles.length) {
                  nextCursor = { file: allFiles[fileIndex + 1].name, offset: allFiles[fileIndex + 1].size };
                }
                stopped = true;
              }
            }
          }
        }
      } finally {
        await handle.close().catch(() => {});
      }
    }

    return {
      items,
      nextCursor,
      truncatedByScanLimit,
      scannedBytes,
      scannedLines,
      secretCacheState: getSecretCacheMode(),
    };
  }

  return queryLogs;
}

module.exports = { createLogQuery };
