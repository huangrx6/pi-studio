export type BrowserBatchStatus = 'running' | 'completed' | 'failed' | 'unconfirmed';

export type BrowserBatchCondition = {
  timeoutMs: number;
  checks: Array<'selector' | 'textIncludes' | 'textGone' | 'urlIncludes' | 'ref' | 'networkIdle'>;
};

export type BrowserBatchStep = {
  step: number;
  action: 'click' | 'hover' | 'type' | 'select' | 'press' | 'scroll' | 'wait' | 'viewport';
  status: 'running' | 'ok' | 'confirmed' | 'failed' | 'unconfirmed';
  target: { kind: 'semantic' | 'ref' | 'fields' | 'selector' | 'focused' | 'page'; ref?: string };
  input: 'not_applicable' | 'not_dispatched' | 'dispatched' | 'unknown';
  scope: 'page' | 'frame';
  durationMs: number;
  code?: string;
  wait?: BrowserBatchCondition;
  expect?: BrowserBatchCondition;
  phases: Array<{
    phase: 'preflight' | 'wait' | 'baseline' | 'recheck' | 'action' | 'probe' | 'verify';
    status: 'running' | 'ok' | 'failed';
    durationMs?: number;
    code?: string;
    reason?: string;
  }>;
};

export type BrowserBatchRun = {
  id: number;
  status: BrowserBatchStatus;
  startedAt: number;
  total: number;
  steps: BrowserBatchStep[];
};

export type BrowserBatchTimelineSnapshot = { webContentsId: number; batches: BrowserBatchRun[] };
