import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOG_LEVEL_LABELS,
  LOG_SCOPE_LABELS,
  formatLogTimestamp,
  matchesLiveLogFilter,
  mergeLiveLogEntry,
} from '../../web/src/features/logs/log-viewer-helpers.ts';

test('matchesLiveLogFilter filters by level, scope, and case-insensitive keyword across msg/event/err/ctx', () => {
  const record = {
    ts: '2026-11-29T12:00:00.000Z',
    level: 'error',
    process: 'main',
    scope: 'mcp',
    event: 'mcp.connect_failed',
    msg: 'Connection refused',
    ctx: { serverName: 'github-mcp' },
    err: { name: 'Error', code: 'ECONNREFUSED', message: 'connect refused' },
  };

  assert.equal(matchesLiveLogFilter(record, { level: '', scope: '', query: '' }), true);
  assert.equal(matchesLiveLogFilter(record, { level: 'error', scope: 'mcp', query: 'github' }), true);
  assert.equal(matchesLiveLogFilter(record, { level: 'error', scope: 'mcp', query: 'econnrefused' }), true);
  assert.equal(matchesLiveLogFilter(record, { level: 'warn', scope: '', query: '' }), false);
  assert.equal(matchesLiveLogFilter(record, { level: '', scope: 'git', query: '' }), false);
  assert.equal(matchesLiveLogFilter(record, { level: '', scope: '', query: 'nonexistent' }), false);
});

test('mergeLiveLogEntry prepends newest record and enforces maxItems cap', () => {
  const existing = [
    { ts: '2026-11-29T12:00:02.000Z', level: 'info', process: 'main', scope: 'app', event: 'a.two', msg: '2' },
    { ts: '2026-11-29T12:00:01.000Z', level: 'info', process: 'main', scope: 'app', event: 'a.one', msg: '1' },
  ];
  const incoming = { ts: '2026-11-29T12:00:03.000Z', level: 'error', process: 'main', scope: 'app', event: 'a.three', msg: '3' };
  const merged = mergeLiveLogEntry(existing, incoming, 2);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].event, 'a.three');
  assert.equal(merged[1].event, 'a.two');
});

test('formatLogTimestamp formats valid ISO strings and labels cover expected levels and scopes', () => {
  assert.match(formatLogTimestamp('2026-11-29T12:00:05.042Z'), /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.042$/);
  assert.equal(formatLogTimestamp('invalid'), 'invalid');
  assert.equal(LOG_LEVEL_LABELS.error, '错误');
  assert.equal(LOG_SCOPE_LABELS.renderer, '界面');
});
