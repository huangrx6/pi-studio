import {
  closeActivePopover,
  isPopoverEventTarget,
  mountDatePicker,
  mountSelect,
  renderDateTriggerHtml,
  renderSelectTriggerHtml,
} from './controls.js';

const PROTOCOL = 'pi-studio:ext-view:v1';
const PAGE_SIZE = 48;
const COLUMN_INITIAL_LIMIT = 20;
const COLUMN_LOAD_STEP = 24;
const MAX_COLUMN_LIMIT = 500;
const STATUSES = ['todo', 'in_progress', 'blocked', 'done'];
const LIST_STATUS_ORDER = ['in_progress', 'blocked', 'todo', 'done'];
const STATUS_LABELS = { todo: '待办', in_progress: '进行中', blocked: '受阻', done: '已完成' };
const PRIORITY_LABELS = { low: '低', normal: '普通', high: '高', urgent: '紧急' };
const PRIORITIES = ['urgent', 'high', 'normal', 'low'];
const TYPES = ['feature', 'bug', 'improvement', 'chore'];
const TYPE_LABELS = { feature: '需求', bug: 'Bug', improvement: '优化', chore: '常规任务' };
const TYPE_SHORT = { feature: '需求', bug: 'Bug', improvement: '优化', chore: '常规' };
const ACTIVITY_LABELS = {
  created: '创建任务',
  status_changed: '状态变更',
  note: '进展记录',
  archived: '已归档',
  restored: '已恢复到看板',
  reopened: '重新打开',
};

const ICON_MORE = '<svg class="tb-svg-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>';
const ICON_CLOSE = '<svg class="tb-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const ICON_PLUS = '<svg class="tb-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_ARCHIVE = '<svg class="tb-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>';
const ICON_CLOCK = '<svg class="tb-meta-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>';
const ICON_NOTE = '<svg class="tb-meta-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
const ICON_CHECK = '<svg class="tb-meta-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const ICON_ALERT = '<svg class="tb-meta-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>';

function priorityIconSvg(priority) {
  if (priority === 'urgent') {
    return '<svg class="tb-prio-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="3" stroke="currentColor" stroke-width="1.5"/><path d="M8 5v3.5M8 10.8h.01" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  }
  const bars = priority === 'high' ? 3 : priority === 'normal' ? 2 : 1;
  return `<svg class="tb-prio-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <rect x="2.5" y="9.5" width="2.5" height="4" rx="1" opacity="${bars >= 1 ? '1' : '0.28'}"/>
    <rect x="6.75" y="6.5" width="2.5" height="7" rx="1" opacity="${bars >= 2 ? '1' : '0.28'}"/>
    <rect x="11" y="3.5" width="2.5" height="10" rx="1" opacity="${bars >= 3 ? '1' : '0.28'}"/>
  </svg>`;
}

const shortTimeFmt = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const shortDayFmt = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric',
});
const shortDateFmt = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'numeric', day: 'numeric',
});

function defaultColumnLimits() {
  return Object.fromEntries(STATUSES.map((status) => [status, COLUMN_INITIAL_LIMIT]));
}

const state = {
  view: 'board', // 'board' | 'list' | 'archive'
  filtersOpen: false,
  typeFilter: '',
  projectFilter: '',
  priorityFilter: '',
  statusFocus: '',
  boardSearch: '',
  boardDay: '',
  archiveSearch: '',
  archiveFrom: '',
  archiveTo: '',
  offset: 0,
  columnLimits: defaultColumnLimits(),
  loading: true,
  invocable: false,
  error: '',
  actionError: '',
  snapshot: null,
  workspaces: [],
  menu: null, // { x, y, items }
  dragTaskId: null,
  editor: null, // { task, initialStatus, activities, loadingActivities, form, projectDraft, noteDraft, busy, error }
};

const pendingRequests = new Map();

function pad(n, len = 2) { return String(n).padStart(len, '0'); }
function localDay(date = new Date()) {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function localDateTimeInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${localDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function parseDateTimeInput(value) {
  if (!value) return null;
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) throw new Error('请选择有效的本地日期和时间');
  return d.toISOString();
}
function currentWeekBounds() {
  const now = new Date();
  const weekday = now.getDay() === 0 ? 7 : now.getDay();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (weekday - 1));
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return { from: localDay(monday), to: localDay(sunday) };
}
function esc(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function post(message) {
  window.parent.postMessage({ protocol: PROTOCOL, ...message }, '*');
}

function invoke(method, params) {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject });
    post({ type: 'view:invoke', requestId, method, params });
  });
}

function buildQueryParams() {
  if (state.view === 'archive') {
    return {
      view: 'archive',
      archived: 'archived',
      dateField: 'actualEndAt',
      limit: PAGE_SIZE,
      offset: state.offset,
      ...(state.priorityFilter ? { priority: state.priorityFilter } : {}),
      ...(state.typeFilter ? { type: state.typeFilter } : {}),
      ...(state.projectFilter ? { project: state.projectFilter } : {}),
      ...(state.archiveSearch.trim() ? { search: state.archiveSearch.trim() } : {}),
      ...(state.archiveFrom ? { from: state.archiveFrom } : {}),
      ...(state.archiveTo ? { to: state.archiveTo } : {}),
    };
  }
  return {
    view: 'board',
    archived: 'active',
    dateField: 'createdAt',
    perColumn: true,
    columnLimits: { ...state.columnLimits },
    ...(state.priorityFilter ? { priority: state.priorityFilter } : {}),
    ...(state.typeFilter ? { type: state.typeFilter } : {}),
    ...(state.projectFilter ? { project: state.projectFilter } : {}),
    ...(state.boardSearch.trim() ? { search: state.boardSearch.trim() } : {}),
    ...(state.boardDay ? { from: state.boardDay, to: state.boardDay } : {}),
  };
}

function syncQuery() {
  post({ type: 'view:query', params: buildQueryParams() });
}

function resetColumnLimits() {
  state.columnLimits = defaultColumnLimits();
}

function allKnownProjects() {
  const map = new Map();
  for (const ws of state.workspaces) {
    if (ws?.name) map.set(ws.name.toLowerCase(), ws.name);
  }
  for (const name of state.snapshot?.allProjects ?? []) {
    if (name && !map.has(name.toLowerCase())) map.set(name.toLowerCase(), name);
  }
  return [...map.values()].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function boardColumnsData() {
  const snap = state.snapshot;
  if (snap?.columns) return snap.columns;
  const list = snap?.tasks ?? [];
  const filtered = state.priorityFilter ? list.filter((t) => t.priority === state.priorityFilter) : list;
  const result = {};
  for (const status of STATUSES) {
    const tasks = filtered.filter((t) => t.status === status);
    result[status] = {
      tasks,
      total: tasks.length,
      limit: state.columnLimits[status] ?? COLUMN_INITIAL_LIMIT,
      hasMore: false,
      remaining: 0,
    };
  }
  return result;
}

function allLoadedTasks() {
  const snap = state.snapshot;
  if (!snap) return [];
  if (snap.columns) {
    const items = [];
    for (const status of STATUSES) {
      const col = snap.columns[status];
      if (col?.tasks?.length) items.push(...col.tasks);
    }
    return items;
  }
  return snap.tasks ?? [];
}

function scheduleBadgeInfo(task) {
  const nowMs = Date.now();
  if (task.status === 'done') {
    const doneAt = task.actualEndAt || task.updatedAt;
    if (!doneAt) return null;
    return {
      tone: 'done',
      icon: ICON_CHECK,
      text: `完成于 ${shortDayFmt.format(new Date(doneAt))}`,
      progress: 100,
    };
  }
  const endMs = task.plannedEndAt ? new Date(task.plannedEndAt).getTime() : NaN;
  const startMs = task.plannedStartAt ? new Date(task.plannedStartAt).getTime() : NaN;
  let progress = null;
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
    progress = Math.max(6, Math.min(100, Math.round(((nowMs - startMs) / (endMs - startMs)) * 100)));
  } else if (task.status === 'in_progress') {
    progress = 45;
  } else if (task.status === 'blocked') {
    progress = 32;
  }

  if (Number.isFinite(endMs)) {
    const diffHours = (endMs - nowMs) / 3_600_000;
    const diffDays = Math.ceil(diffHours / 24);
    if (diffHours < 0) {
      const overDays = Math.max(1, Math.ceil(Math.abs(diffHours) / 24));
      return {
        tone: 'overdue',
        icon: ICON_ALERT,
        text: `已逾期 ${overDays} 天`,
        progress: 100,
      };
    }
    if (localDay(new Date(endMs)) === localDay(new Date(nowMs))) {
      return {
        tone: 'soon',
        icon: ICON_CLOCK,
        text: `今日 ${pad(new Date(endMs).getHours())}:${pad(new Date(endMs).getMinutes())} 截止`,
        progress,
      };
    }
    if (diffDays <= 2) {
      return {
        tone: 'soon',
        icon: ICON_CLOCK,
        text: `剩余 ${diffDays} 天 · ${shortDayFmt.format(new Date(endMs))}`,
        progress,
      };
    }
    return {
      tone: 'normal',
      icon: ICON_CLOCK,
      text: `截止 ${shortDayFmt.format(new Date(endMs))}`,
      progress,
    };
  }
  if (Number.isFinite(startMs)) {
    return {
      tone: 'normal',
      icon: ICON_CLOCK,
      text: `计划 ${shortDayFmt.format(new Date(startMs))}`,
      progress,
    };
  }
  return progress != null ? { tone: 'normal', icon: '', text: '', progress } : null;
}

function openTemporarySummary(kind) {
  const today = localDay();
  const week = currentWeekBounds();
  const projectNote = state.projectFilter ? `，重点聚焦关联项目「${state.projectFilter}」` : '';
  if (kind === 'daily') {
    post({
      type: 'view:openTemporaryChat',
      title: `今日日报 ${today}`,
      autoSubmit: true,
      prompt: `请调用 task_board_summary（from="${today}", to="${today}"${state.projectFilter ? `, project="${state.projectFilter}"` : ''}）梳理我今天的任务看板记录${projectNote}，并按「今日完成 / 今日推进 / 当前阻塞 / 明日计划」格式整理成一份清晰简洁的中文日报（注明涉及的关联项目，不编造未记录内容）。`,
    });
    return;
  }
  if (kind === 'weekly') {
    post({
      type: 'view:openTemporaryChat',
      title: `本周周报`,
      autoSubmit: true,
      prompt: `请调用 task_board_summary（from="${week.from}", to="${week.to}"${state.projectFilter ? `, project="${state.projectFilter}"` : ''}）梳理我本周（${week.from} 至 ${week.to}）的任务看板记录${projectNote}，按「本周成果（按需求/Bug修复/优化/常规任务分类，同一任务去重）/ 跨天推进（合并多天进展）/ 仍待解决的问题 / 下周计划」格式生成一份中文周报，并标注多项目对接任务的关联项目。`,
    });
    return;
  }
  post({
    type: 'view:openTemporaryChat',
    title: '任务梳理与总结',
    autoSubmit: false,
    prompt: `请调用 task_board_summary 帮我梳理 ${week.from} 至 ${today} 的任务进展${projectNote}。\n补充要求（可修改时间、项目或口吻）：`,
  });
}

function openEditor(task, initialStatus = 'todo') {
  const ed = {
    task: task || null,
    initialStatus,
    activities: [],
    loadingActivities: Boolean(task),
    busy: false,
    error: '',
    projectDraft: '',
    noteDraft: '',
    form: {
      title: task?.title ?? '',
      details: task?.details ?? '',
      type: task?.type ?? 'chore',
      status: task?.status ?? initialStatus,
      priority: task?.priority ?? 'normal',
      projects: [...(task?.projects ?? [])],
      plannedStartAt: localDateTimeInput(task?.plannedStartAt),
      plannedEndAt: localDateTimeInput(task?.plannedEndAt),
      actualStartAt: localDateTimeInput(task?.actualStartAt),
      actualEndAt: localDateTimeInput(task?.actualEndAt),
    },
  };
  state.editor = ed;
  renderEditorBody();
  const dialog = document.getElementById('tb-editor-dialog');
  if (!dialog.open) dialog.showModal();
  document.getElementById(task ? 'tb-editor-heading' : 'tb-ed-title').focus({ preventScroll: true });
  if (task?.id) {
    void invoke('getTaskDetail', { id: task.id })
      .then((detail) => {
        if (state.editor !== ed) return;
        if (detail.task.revision >= ed.task.revision) {
          ed.task = detail.task;
          ed.activities = detail.activities || [];
        }
        ed.loadingActivities = false;
        renderEditorBody();
      })
      .catch(() => {
        if (state.editor !== ed) return;
        ed.loadingActivities = false;
        renderEditorBody();
      });
  }
}

function closeEditor() {
  closeActivePopover();
  editorBodyObserver.disconnect();
  const dialog = document.getElementById('tb-editor-dialog');
  if (dialog?.open) dialog.close();
  dialog?.replaceChildren();
  state.editor = null;
}

function activityText(item) {
  if (item.kind === 'note') return item.body;
  if (item.kind === 'created') return `创建任务（${STATUS_LABELS[item.toStatus] || '待办'}）`;
  if (item.kind === 'status_changed') return `${STATUS_LABELS[item.fromStatus] || ''} → ${STATUS_LABELS[item.toStatus] || ''}`;
  if (item.kind === 'reopened') return `重新打开（${STATUS_LABELS[item.toStatus] || '进行中'}）`;
  return ACTIVITY_LABELS[item.kind] || item.kind;
}

async function saveEditorForm() {
  const ed = state.editor;
  if (!ed || ed.busy) return;
  const title = ed.form.title.trim();
  if (!title) {
    ed.error = missingTitle;
    renderEditorBody();
    document.getElementById('tb-ed-title')?.focus();
    return;
  }
  ed.busy = true;
  ed.error = '';
  renderEditorBody();
  try {
    const fields = {
      title,
      details: ed.form.details.trim(),
      type: ed.form.type,
      status: ed.form.status,
      priority: ed.form.priority,
      projects: ed.form.projects,
      plannedStartAt: parseDateTimeInput(ed.form.plannedStartAt),
      plannedEndAt: parseDateTimeInput(ed.form.plannedEndAt),
      actualStartAt: parseDateTimeInput(ed.form.actualStartAt),
      actualEndAt: parseDateTimeInput(ed.form.actualEndAt),
    };
    if (ed.task) {
      await invoke('updateTask', { id: ed.task.id, revision: ed.task.revision, fields });
    } else {
      await invoke('createTask', { id: crypto.randomUUID(), fields });
    }
    if (state.editor === ed) closeEditor();
  } catch (err) {
    ed.error = err instanceof Error ? err.message : String(err);
    ed.busy = false;
    if (state.editor === ed) renderEditorBody();
  }
}

async function addEditorNote() {
  const ed = state.editor;
  if (!ed?.task || ed.busy) return;
  const body = ed.noteDraft.trim();
  if (!body) return;
  ed.busy = true;
  ed.error = '';
  renderEditorBody();
  try {
    const res = await invoke('addNote', { taskId: ed.task.id, body });
    ed.task = res.task;
    ed.activities = res.activities || [];
    ed.noteDraft = '';
  } catch (err) {
    ed.error = err instanceof Error ? err.message : String(err);
  } finally {
    ed.busy = false;
    if (state.editor === ed) renderEditorBody();
  }
}

async function deleteEditorNote(activityId) {
  const ed = state.editor;
  if (!ed?.task || ed.busy) return;
  ed.busy = true;
  ed.error = '';
  renderEditorBody();
  try {
    const res = await invoke('deleteNote', { taskId: ed.task.id, activityId });
    ed.task = res.task;
    ed.activities = res.activities || [];
  } catch (err) {
    ed.error = err instanceof Error ? err.message : String(err);
  } finally {
    ed.busy = false;
    if (state.editor === ed) renderEditorBody();
  }
}

async function runLifecycleAction(method, task) {
  const ed = state.editor;
  state.actionError = '';
  try {
    const res = await invoke(method, { id: task.id, revision: task.revision });
    if (state.editor === ed && ed?.task?.id === task.id && res?.task) {
      ed.task = res.task;
      ed.form.status = res.task.status;
      ed.form.actualStartAt = localDateTimeInput(res.task.actualStartAt);
      ed.form.actualEndAt = localDateTimeInput(res.task.actualEndAt);
      const detail = await invoke('getTaskDetail', { id: res.task.id });
      if (state.editor !== ed) return;
      ed.task = detail.task;
      ed.activities = detail.activities || [];
      renderEditorBody();
    }
  } catch (err) {
    state.actionError = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function handleBatchArchiveDone() {
  const doneCount = state.snapshot?.counts?.doneActive ?? 0;
  if (!doneCount) return;
  state.actionError = '';
  try {
    const res = await invoke('archiveDone', {});
    post({ type: 'view:notify', tone: 'success', message: `已归档 ${res.archivedCount} 项已完成任务` });
  } catch (err) {
    state.actionError = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function moveCard(taskId, targetStatus) {
  const task = allLoadedTasks().find((t) => t.id === taskId);
  if (!task || task.status === targetStatus || !state.invocable) return;
  state.actionError = '';
  try {
    await invoke('updateTask', { id: task.id, revision: task.revision, fields: { status: targetStatus } });
  } catch (err) {
    state.actionError = err instanceof Error ? err.message : String(err);
    render();
  }
}

function showMenu(anchorEl, items) {
  closeActivePopover();
  const rect = anchorEl.getBoundingClientRect();
  state.menu = {
    x: Math.min(rect.left, Math.max(8, window.innerWidth - 210)),
    y: Math.min(rect.bottom + 4, Math.max(8, window.innerHeight - items.length * 36 - 16)),
    items,
  };
  renderMenu();
}

function closeMenu() {
  if (!state.menu) return;
  state.menu = null;
  renderMenu();
}

function renderMenu() {
  const existing = document.getElementById('tb-floating-menu');
  if (existing) existing.remove();
  if (!state.menu) return;
  const menu = document.createElement('div');
  menu.id = 'tb-floating-menu';
  menu.className = 'tb-menu';
  menu.setAttribute('role', 'menu');
  menu.style.left = `${state.menu.x}px`;
  menu.style.top = `${state.menu.y}px`;
  for (const item of state.menu.items) {
    if (item.divider) {
      const hr = document.createElement('div');
      hr.className = 'tb-menu-divider';
      hr.setAttribute('role', 'separator');
      menu.appendChild(hr);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    if (item.danger) btn.className = 'is-danger';
    if (item.disabled) btn.disabled = true;
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      closeMenu();
      item.run();
    });
    menu.appendChild(btn);
  }
  document.body.appendChild(menu);
}

function renderOverviewStrip(columns) {
  const summary = state.snapshot?.statusSummary;
  const stats = summary?.byStatus
    ? {
      total: Number(summary.total || 0),
      todo: summary.byStatus.todo || { total: 0, highPriority: 0, withNotes: 0 },
      in_progress: summary.byStatus.in_progress || { total: 0, highPriority: 0, withNotes: 0 },
      blocked: summary.byStatus.blocked || { total: 0, highPriority: 0, withNotes: 0 },
      done: summary.byStatus.done || { total: 0, highPriority: 0, withNotes: 0 },
    }
    : (() => {
      const todoTasks = columns.todo?.tasks ?? [];
      const inProgTasks = columns.in_progress?.tasks ?? [];
      const blockedTasks = columns.blocked?.tasks ?? [];
      const doneTasks = columns.done?.tasks ?? [];
      const total = todoTasks.length + inProgTasks.length + blockedTasks.length + doneTasks.length;
      return {
        total,
        todo: {
          total: todoTasks.length,
          highPriority: todoTasks.filter((t) => t.priority === 'urgent' || t.priority === 'high').length,
          withNotes: 0,
        },
        in_progress: {
          total: inProgTasks.length,
          highPriority: 0,
          withNotes: inProgTasks.filter((t) => t.latestNote).length,
        },
        blocked: { total: blockedTasks.length, highPriority: 0, withNotes: 0 },
        done: { total: doneTasks.length, highPriority: 0, withNotes: 0 },
      };
    })();

  const total = stats.total;
  const doneRate = total ? Math.round((stats.done.total / total) * 100) : 0;
  const tiles = [
    {
      status: 'todo',
      label: '待办队列',
      count: stats.todo.total,
      pct: total ? Math.round((stats.todo.total / total) * 100) : 0,
      sub: stats.todo.highPriority ? `${stats.todo.highPriority} 项高优待启动` : '按优先级排期',
    },
    {
      status: 'in_progress',
      label: '正在推进',
      count: stats.in_progress.total,
      pct: total ? Math.round((stats.in_progress.total / total) * 100) : 0,
      sub: stats.in_progress.withNotes ? `${stats.in_progress.withNotes} 项有最新进展` : '专注当前迭代',
    },
    {
      status: 'blocked',
      label: '阻塞待解',
      count: stats.blocked.total,
      pct: total ? Math.round((stats.blocked.total / total) * 100) : 0,
      sub: stats.blocked.total ? '建议优先协调打通' : '当前无阻塞项',
    },
    {
      status: 'done',
      label: '已完成',
      count: stats.done.total,
      pct: doneRate,
      sub: total ? `完成率 ${doneRate}%` : '暂无完成记录',
    },
  ];

  return `
    <section class="tb-overview" aria-label="任务状态概览">
      ${tiles.map((tile) => `
        <button
          type="button"
          class="tb-metric-tile${state.statusFocus === tile.status ? ' is-focused' : ''}"
          data-status="${tile.status}"
          data-action="focus-status"
          aria-pressed="${state.statusFocus === tile.status ? 'true' : 'false'}"
        >
          <div class="tb-metric-top">
            <span class="tb-metric-label">
              <span class="tb-status-dot" aria-hidden="true"></span>
              ${esc(tile.label)}
            </span>
            <span class="tb-metric-pct">${tile.pct}%</span>
          </div>
          <div class="tb-metric-body">
            <strong class="tb-metric-value">${tile.count}</strong>
            <span class="tb-metric-sub">${esc(tile.sub)}</span>
          </div>
          <span class="tb-metric-bar" aria-hidden="true">
            <span style="width: ${tile.pct}%"></span>
          </span>
        </button>
      `).join('')}
    </section>
  `;
}

function renderActiveFilterChips() {
  const chips = [];
  if (state.statusFocus) {
    const prefix = state.view === 'board' ? '聚焦' : '状态';
    chips.push({ key: 'statusFocus', label: `${prefix}：${STATUS_LABELS[state.statusFocus]}` });
  }
  if (state.priorityFilter) {
    chips.push({ key: 'priorityFilter', label: `优先级：${PRIORITY_LABELS[state.priorityFilter]}` });
  }
  if (state.typeFilter) {
    chips.push({ key: 'typeFilter', label: `类型：${TYPE_LABELS[state.typeFilter]}` });
  }
  if (state.projectFilter) {
    chips.push({ key: 'projectFilter', label: `项目：${state.projectFilter}` });
  }
  if (state.boardDay && state.view !== 'archive') {
    chips.push({ key: 'boardDay', label: `创建日：${state.boardDay}` });
  }
  if (!chips.length) return '';
  return `
    <div class="tb-active-filters" aria-label="已选筛选">
      ${chips.map((c) => `
        <span class="tb-active-chip">
          <span>${esc(c.label)}</span>
          <button type="button" data-remove-filter="${c.key}" aria-label="移除筛选 ${esc(c.label)}">×</button>
        </span>
      `).join('')}
      <button type="button" class="tb-clear-inline" data-action="clear-filters">重置全部</button>
    </div>
  `;
}

function renderCardHtml(task) {
  const sched = scheduleBadgeInfo(task);
  const projectsHtml = (task.projects || [])
    .map((p) => `<span class="tb-project-tag" title="${esc(p)}">${esc(p)}</span>`)
    .join('');
  const noteCount = Number(task.activityCount || 0);
  return `
    <article class="tb-card" draggable="${state.invocable ? 'true' : 'false'}" data-task-id="${esc(task.id)}" data-status="${esc(task.status)}" data-priority="${esc(task.priority)}">
      <div class="tb-card-badges">
        <span class="tb-priority-tag" data-priority="${esc(task.priority)}">
          ${priorityIconSvg(task.priority)}
          <span>${esc(PRIORITY_LABELS[task.priority] || '普通')}</span>
        </span>
        <span class="tb-type-tag" data-type="${esc(task.type)}">${esc(TYPE_SHORT[task.type] || '常规')}</span>
        <button type="button" class="tb-icon-btn tb-card-more" data-action="card-menu" data-id="${esc(task.id)}" aria-label="更多操作" title="更多操作">${ICON_MORE}</button>
      </div>
      <div class="tb-card-top">
        <button type="button" class="tb-card-title" data-action="edit" data-id="${esc(task.id)}">${esc(task.title)}</button>
      </div>
      ${task.details ? `<p class="tb-card-details">${esc(task.details)}</p>` : ''}
      ${task.latestNote ? `<p class="tb-card-note" title="${esc(task.latestNote)}">${esc(task.latestNote)}</p>` : ''}
      ${sched?.progress != null ? `
        <div class="tb-card-progress" data-tone="${esc(sched.tone)}" aria-hidden="true">
          <span style="width: ${sched.progress}%"></span>
        </div>
      ` : ''}
      <div class="tb-card-footer">
        <div class="tb-card-tags">
          ${projectsHtml}
        </div>
        <div class="tb-card-meta">
          ${sched?.text ? `<span class="tb-card-due" data-tone="${esc(sched.tone)}">${sched.icon}<span>${esc(sched.text)}</span></span>` : ''}
          ${noteCount > 1 ? `<span class="tb-card-stat" title="${noteCount} 条活动记录">${ICON_NOTE}<span>${noteCount}</span></span>` : ''}
        </div>
      </div>
    </article>
  `;
}

const typeOptions = [
  { value: '', label: '全部类型' },
  ...TYPES.map(value => ({ value, label: TYPE_LABELS[value] })),
];
const priorityOptions = [
  { value: '', label: '全部优先级' },
  ...PRIORITIES.map(value => ({ value, label: PRIORITY_LABELS[value] })),
];

function projectFilterOptions() {
  return [{ value: '', label: '全部项目' }, ...allKnownProjects().map(value => ({ value, label: value }))];
}

function activeFilterCount() {
  const date = state.view === 'archive' ? (state.archiveFrom || state.archiveTo) : state.boardDay;
  return [state.typeFilter, state.projectFilter, state.priorityFilter, date].filter(Boolean).length;
}

function renderFilterFields() {
  const root = document.getElementById('tb-filter-panel');
  const focusedId = root.contains(document.activeElement) ? document.activeElement.id : '';
  const projects = projectFilterOptions();
  const dateField = (id, label, value) => `<div class="tb-filter-field">
    <span>${label}</span>${renderDateTriggerHtml({ id, label, value, placeholder: '不限日期' })}
  </div>`;
  root.innerHTML = `
      <div class="tb-filter-heading">
        <strong>筛选条件</strong>
        <button type="button" id="tb-clear-filters" ${activeFilterCount() ? '' : 'disabled'}>清除筛选</button>
      </div>
      <div class="tb-filter-field"><span>优先级</span>${renderSelectTriggerHtml({
        id: 'tb-priority-filter', label: '优先级', options: priorityOptions, value: state.priorityFilter,
      })}</div>
      <div class="tb-filter-field"><span>任务类型</span>${renderSelectTriggerHtml({
        id: 'tb-type-filter', label: '任务类型', options: typeOptions, value: state.typeFilter,
      })}</div>
      <div class="tb-filter-field"><span>关联项目</span>${renderSelectTriggerHtml({
        id: 'tb-project-filter', label: '关联项目', options: projects, value: state.projectFilter,
      })}</div>
      ${state.view !== 'archive'
        ? dateField('tb-board-date', '创建日期', state.boardDay)
        : dateField('tb-archive-from', '完成起始日', state.archiveFrom) + dateField('tb-archive-to', '完成截止日', state.archiveTo)}
  `;
  mountSelect(root.querySelector('#tb-priority-filter'), {
    label: '优先级', value: state.priorityFilter, options: priorityOptions,
    onChange: value => { state.priorityFilter = value; refreshFilters(); },
  });
  mountSelect(root.querySelector('#tb-type-filter'), {
    label: '任务类型', value: state.typeFilter, options: typeOptions,
    onChange: value => { state.typeFilter = value; refreshFilters(); },
  });
  mountSelect(root.querySelector('#tb-project-filter'), {
    label: '关联项目', value: state.projectFilter, options: projects,
    onChange: value => { state.projectFilter = value; refreshFilters(); },
  });

  mountDatePicker(root.querySelector('#tb-board-date'), {
    label: '创建日期',
    value: state.boardDay,
    placeholder: '不限日期',
    onChange: (value) => {
      state.boardDay = value;
      refreshFilters();
    },
  });

  mountDatePicker(root.querySelector('#tb-archive-from'), {
    label: '完成起始日',
    value: state.archiveFrom,
    max: state.archiveTo,
    placeholder: '不限日期',
    onChange: (value) => {
      state.archiveFrom = value;
      refreshFilters();
    },
  });

  mountDatePicker(root.querySelector('#tb-archive-to'), {
    label: '完成截止日',
    value: state.archiveTo,
    min: state.archiveFrom,
    placeholder: '不限日期',
    onChange: (value) => {
      state.archiveTo = value;
      refreshFilters();
    },
  });

  root.querySelector('#tb-clear-filters').addEventListener('click', clearFilters);
  if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true });
}

function renderColumnLoadMore(status, col, variant = 'column') {
  if (!col?.hasMore || !col.remaining) return '';
  const canLoadAll = col.total <= MAX_COLUMN_LIMIT && col.remaining <= 100;
  const wrapClass = variant === 'list' ? 'tb-list-group-more' : 'tb-column-more';
  return `
    <div class="${wrapClass}">
      <button type="button" class="tb-column-more-btn" data-action="load-more-column" data-status="${status}">
        加载更多（剩余 ${col.remaining} 项）
      </button>
      ${canLoadAll ? `
        <button type="button" class="tb-column-more-all" data-action="load-all-column" data-status="${status}" title="一次性展开本列全部 ${col.total} 项任务">
          全部
        </button>
      ` : ''}
    </div>
  `;
}

function renderBoardBody() {
  const snap = state.snapshot;
  const counts = snap?.counts ?? { doneActive: 0 };
  const hasFilters = Boolean(activeFilterCount() || state.boardSearch.trim() || state.statusFocus);

  if (state.loading && !snap) {
    return `<div class="tb-empty"><p>正在读取任务…</p></div>`;
  }

  const columns = boardColumnsData();
  const totalCount = snap?.statusSummary?.total ?? STATUSES.reduce((sum, status) => sum + (columns[status]?.total ?? 0), 0);
  if (snap && totalCount === 0) {
    return `
      ${renderActiveFilterChips()}
      <div class="tb-empty">
        <h3>${hasFilters ? '当前筛选下没有任务' : '还没有任务'}</h3>
        <p>${hasFilters ? '调整筛选条件或关键词，查看全部任务。' : '点击右上角「新增任务」开始规划工作。'}</p>
        ${hasFilters ? '<button type="button" class="tb-subtle-btn" data-action="clear-filters">查看全部任务</button>' : ''}
      </div>
    `;
  }

  const columnsHtml = STATUSES.map((status) => {
    const col = columns[status] || { tasks: [], total: 0, hasMore: false, remaining: 0 };
    const cards = col.tasks || [];
    const dimmed = Boolean(state.statusFocus && state.statusFocus !== status);
    const focused = state.statusFocus === status;
    const countTitle = col.hasMore ? `已显示 ${cards.length} / ${col.total} 项` : `共 ${col.total} 项`;
    return `
      <section class="tb-column${dimmed ? ' is-dimmed' : ''}${focused ? ' is-focused' : ''}" data-status="${status}" data-testid="column-${status}">
        <header class="tb-column-header">
          <span class="tb-status-dot" aria-hidden="true"></span>
          <h3>${esc(STATUS_LABELS[status])}</h3>
          <span class="tb-column-count" title="${esc(countTitle)}">${col.total}</span>
          <div class="tb-column-actions">
            ${status === 'done' && counts.doneActive > 0
              ? `<button type="button" class="tb-icon-btn" data-action="archive-done" title="批量归档已完成任务（${counts.doneActive} 项）" aria-label="批量归档已完成任务">${ICON_ARCHIVE}</button>`
              : ''}
            <button type="button" class="tb-icon-btn" data-action="add-in-column" data-status="${status}" title="新增${esc(STATUS_LABELS[status])}任务" aria-label="新增${esc(STATUS_LABELS[status])}任务" ${!state.invocable ? 'disabled' : ''}>${ICON_PLUS}</button>
          </div>
        </header>
        <div class="tb-cards" data-drop-status="${status}">
          ${cards.map(renderCardHtml).join('')}
          ${renderColumnLoadMore(status, col, 'column')}
        </div>
        ${state.invocable ? `
          <button type="button" class="tb-column-add-btn" data-action="add-in-column" data-status="${status}">
            ${ICON_PLUS}
            <span>添加任务</span>
          </button>
        ` : ''}
      </section>
    `;
  }).join('');

  return `
    ${renderOverviewStrip(columns)}
    ${renderActiveFilterChips()}
    <div class="tb-board-scroll">
      <div class="tb-columns">${columnsHtml}</div>
    </div>
  `;
}

function renderListBody() {
  const snap = state.snapshot;
  const hasFilters = Boolean(activeFilterCount() || state.boardSearch.trim() || state.statusFocus);

  if (state.loading && !snap) {
    return `<div class="tb-empty"><p>正在读取任务…</p></div>`;
  }

  const columns = boardColumnsData();
  const totalCount = snap?.statusSummary?.total ?? STATUSES.reduce((sum, status) => sum + (columns[status]?.total ?? 0), 0);
  const statusesToShow = state.statusFocus ? [state.statusFocus] : LIST_STATUS_ORDER;
  const visibleTotal = statusesToShow.reduce((sum, status) => sum + (columns[status]?.total ?? 0), 0);

  if (snap && visibleTotal === 0) {
    return `
      ${totalCount ? renderOverviewStrip(columns) : ''}
      ${renderActiveFilterChips()}
      <div class="tb-empty">
        <h3>${hasFilters ? '当前筛选下没有任务' : '还没有任务'}</h3>
        <p>${hasFilters ? '调整状态、优先级或搜索词再试试。' : '点击右上角「新增任务」开始规划工作。'}</p>
        ${hasFilters ? '<button type="button" class="tb-subtle-btn" data-action="clear-filters">查看全部任务</button>' : ''}
      </div>
    `;
  }

  const groupsHtml = statusesToShow.map((status) => {
    const col = columns[status] || { tasks: [], total: 0, hasMore: false, remaining: 0 };
    const items = col.tasks || [];
    if (!col.total) return '';
    return `
      <section class="tb-list-group" data-status="${status}">
        <header class="tb-list-group-head">
          <span class="tb-status-dot" aria-hidden="true"></span>
          <h3>${esc(STATUS_LABELS[status])}</h3>
          <span class="tb-column-count" title="${col.hasMore ? `已显示 ${items.length} / ${col.total} 项` : `共 ${col.total} 项`}">${col.total}</span>
          <button type="button" class="tb-icon-btn tb-list-group-add" data-action="add-in-column" data-status="${status}" aria-label="新增${esc(STATUS_LABELS[status])}任务" title="新增${esc(STATUS_LABELS[status])}任务" ${!state.invocable ? 'disabled' : ''}>${ICON_PLUS}</button>
        </header>
        <ul class="tb-list-rows">
          ${items.map((task) => {
            const sched = scheduleBadgeInfo(task);
            const noteCount = Number(task.activityCount || 0);
            return `
              <li class="tb-list-row" data-task-id="${esc(task.id)}" data-status="${esc(task.status)}">
                <div class="tb-list-main">
                  <span class="tb-priority-tag" data-priority="${esc(task.priority)}">${priorityIconSvg(task.priority)}<span>${esc(PRIORITY_LABELS[task.priority] || '普通')}</span></span>
                  <span class="tb-type-tag" data-type="${esc(task.type)}">${esc(TYPE_SHORT[task.type] || '常规')}</span>
                  <button type="button" class="tb-card-title tb-list-title" data-action="edit" data-id="${esc(task.id)}">${esc(task.title)}</button>
                  ${task.latestNote ? `<span class="tb-list-note" title="${esc(task.latestNote)}">${esc(task.latestNote)}</span>` : ''}
                </div>
                <div class="tb-list-meta">
                  <div class="tb-list-projects">
                    ${(task.projects || []).map((p) => `<span class="tb-project-tag" title="${esc(p)}">${esc(p)}</span>`).join('')}
                  </div>
                  ${sched?.text ? `<span class="tb-card-due" data-tone="${esc(sched.tone)}">${sched.icon}<span>${esc(sched.text)}</span></span>` : ''}
                  ${noteCount > 1 ? `<span class="tb-card-stat" title="${noteCount} 条活动记录">${ICON_NOTE}<span>${noteCount}</span></span>` : ''}
                  <button type="button" class="tb-icon-btn" data-action="card-menu" data-id="${esc(task.id)}" aria-label="更多操作" title="更多操作">${ICON_MORE}</button>
                </div>
              </li>
            `;
          }).join('')}
        </ul>
        ${renderColumnLoadMore(status, col, 'list')}
      </section>
    `;
  }).join('');

  return `
    ${renderOverviewStrip(columns)}
    ${renderActiveFilterChips()}
    <div class="tb-list-scroll">${groupsHtml}</div>
  `;
}

function renderArchiveBody() {
  const snap = state.snapshot;
  const hasFilters = Boolean(state.archiveSearch.trim() || activeFilterCount());
  const bar = `<input type="search" class="tb-input tb-archive-search" id="tb-archive-search"
    aria-label="搜索归档任务" placeholder="搜索归档任务…" value="${esc(state.archiveSearch)}" />`;

  if (state.loading && !snap) {
    return `<div class="tb-archive">${bar}<div class="tb-empty"><p>正在读取归档…</p></div></div>`;
  }

  const tasks = (snap?.tasks ?? []).filter((t) => !state.priorityFilter || t.priority === state.priorityFilter);
  if (!tasks.length) {
    return `
      <div class="tb-archive">
        ${bar}
        <div class="tb-empty">
          <h3>${hasFilters ? '没有匹配的归档任务' : '还没有归档任务'}</h3>
          <p>${hasFilters ? '调整标题、类型、项目或完成日期再试试。' : '拖入「已完成」的任务会先留在看板方便核对，整理时再从菜单或列标题归档。'}</p>
        </div>
      </div>
    `;
  }

  const rows = tasks.map((task) => `
    <li class="tb-archive-row" data-task-id="${esc(task.id)}">
      <div class="tb-archive-main">
        <div class="tb-archive-title-row">
          <span class="tb-priority-tag" data-priority="${esc(task.priority)}">${priorityIconSvg(task.priority)}<span>${esc(PRIORITY_LABELS[task.priority] || '普通')}</span></span>
          <span class="tb-type-tag" data-type="${esc(task.type)}">${esc(TYPE_LABELS[task.type] || '常规任务')}</span>
          <button type="button" class="tb-card-title" data-action="edit" data-id="${esc(task.id)}">${esc(task.title)}</button>
          ${(task.projects || []).map((p) => `<span class="tb-project-tag">${esc(p)}</span>`).join('')}
        </div>
        <div class="tb-archive-meta">
          ${task.actualEndAt ? `<span>完成于 ${esc(shortDateFmt.format(new Date(task.actualEndAt)))}</span>` : ''}
          ${task.archivedAt ? `<span>归档于 ${esc(shortDateFmt.format(new Date(task.archivedAt)))}</span>` : ''}
          ${task.latestNote ? `<span class="tb-archive-note">最新进展：${esc(task.latestNote)}</span>` : ''}
        </div>
      </div>
      <div class="tb-archive-ops">
        <button type="button" class="tb-subtle-btn" data-action="restore" data-id="${esc(task.id)}" ${!state.invocable ? 'disabled' : ''}>恢复到看板</button>
        <button type="button" class="tb-subtle-btn" data-action="reopen" data-id="${esc(task.id)}" ${!state.invocable ? 'disabled' : ''}>重新打开</button>
      </div>
    </li>
  `).join('');

  return `<div class="tb-archive">${bar}<ul class="tb-archive-list">${rows}</ul>${renderPagination(snap)}</div>`;
}

function renderPagination(snap) {
  if (!snap || (state.offset === 0 && snap.nextOffset === null)) return '';
  const page = Math.floor(state.offset / PAGE_SIZE) + 1;
  return `
    <footer class="tb-pagination">
      <button type="button" class="tb-subtle-btn" data-action="prev-page" ${state.offset === 0 ? 'disabled' : ''}>上一页</button>
      <span>第 ${page} 页 · 共 ${snap.total} 项</span>
      <button type="button" class="tb-subtle-btn" data-action="next-page" ${snap.nextOffset === null ? 'disabled' : ''}>下一页</button>
    </footer>
  `;
}

const editorProperties = [
  { key: 'status', id: 'tb-ed-status', title: '状态', label: '任务状态', options: STATUSES.map(value => ({ value, label: STATUS_LABELS[value] })) },
  { key: 'priority', id: 'tb-ed-priority', title: '优先级', label: '优先级', options: PRIORITIES.map(value => ({ value, label: PRIORITY_LABELS[value] })) },
  { key: 'type', id: 'tb-ed-type', title: '类型', label: '任务类型', options: TYPES.map(value => ({ value, label: TYPE_LABELS[value] })) },
];
const editorDates = [
  { key: 'plannedStartAt', id: 'tb-ed-ps', label: '计划开始' },
  { key: 'plannedEndAt', id: 'tb-ed-pe', label: '计划结束' },
  { key: 'actualStartAt', id: 'tb-ed-as', label: '实际开始' },
  { key: 'actualEndAt', id: 'tb-ed-ae', label: '实际结束' },
];
const missingTitle = '请输入任务标题';
// Reserve the actual header, footer, feedback and padding when the sticky sidebar needs to scroll.
const editorBodyObserver = new ResizeObserver(([entry]) => {
  const body = entry.target;
  const chromeHeight = body.parentElement.getBoundingClientRect().height - entry.contentRect.height;
  body.closest('dialog')?.style.setProperty('--tb-editor-chrome-height', `${chromeHeight}px`);
});

function renderProjectFields(ed, expanded) {
  const selected = new Set(ed.form.projects.map(name => name.toLowerCase()));
  const suggestions = allKnownProjects().filter(name => !selected.has(name.toLowerCase()));
  return `
    <section class="tb-projects-box" aria-labelledby="tb-ed-projects-heading">
      <div class="tb-section-head">
        <h3 class="tb-section-title" id="tb-ed-projects-heading">关联项目</h3>
        ${selected.size ? `<span class="tb-section-badge">${selected.size}</span>` : ''}
      </div>
      ${selected.size ? `<div class="tb-selected-projects">${ed.form.projects.map(name => `
        <span class="tb-chip"><span>${esc(name)}</span><button type="button" data-remove-project="${esc(name)}" aria-label="移除项目 ${esc(name)}">×</button></span>
      `).join('')}</div>` : ''}
      <div class="tb-project-input-row">
        <input type="text" class="tb-input" id="tb-ed-project-input" aria-label="项目或对接方名称" placeholder="输入项目或对接方名称，回车添加" maxlength="80" value="${esc(ed.projectDraft)}" />
        <button type="button" class="tb-subtle-btn" id="tb-ed-project-add">添加</button>
      </div>
      ${suggestions.length ? `<details class="tb-project-options" ${expanded ? 'open' : ''}>
        <summary id="tb-ed-project-options">选择已有项目</summary>
        <div class="tb-project-suggestions">${suggestions.map(name =>
          `<button type="button" class="tb-suggest-chip" data-add-project="${esc(name)}">+ ${esc(name)}</button>`
        ).join('')}</div>
      </details>` : ''}
    </section>`;
}

function renderProgressSection(ed) {
  if (!ed.task) return '';
  return `
    <section class="tb-progress-section" aria-labelledby="tb-ed-progress-heading">
      <div class="tb-section-head">
        <h3 class="tb-section-title" id="tb-ed-progress-heading">进展时间线</h3>
        ${ed.activities.length ? `<span class="tb-section-badge">${ed.activities.length} 条记录</span>` : ''}
      </div>
      <div class="tb-note-row">
        <input type="text" class="tb-input" id="tb-ed-note" aria-label="新增进展" placeholder="记录最新进展、风险或结论，回车提交…" maxlength="1000" value="${esc(ed.noteDraft)}" />
        <button type="button" class="tb-subtle-btn" id="tb-ed-note-submit" ${ed.busy ? 'disabled' : ''}>记录</button>
      </div>
      ${ed.loadingActivities || !ed.activities.length
        ? `<p class="tb-activity-empty">${ed.loadingActivities ? '正在读取记录…' : '暂无活动记录'}</p>`
        : `<ol class="tb-activity-list">${ed.activities.map(item => `
          <li class="tb-activity-item" data-kind="${esc(item.kind)}">
            <div class="tb-activity-text">
              <div class="tb-activity-head">
                <span class="tb-activity-kind">${esc(ACTIVITY_LABELS[item.kind] || item.kind)}</span>
                <time datetime="${esc(item.createdAt)}">${esc(shortTimeFmt.format(new Date(item.createdAt)))}</time>
              </div>
              <p>${esc(activityText(item))}</p>
            </div>
            ${item.kind === 'note' ? `<button type="button" class="tb-icon-btn" data-delete-note="${esc(item.id)}" title="删除进展记录" aria-label="删除进展记录">${ICON_CLOSE}</button>` : ''}
          </li>`).join('')}</ol>`}
    </section>`;
}

function renderEditorBody() {
  const dialog = document.getElementById('tb-editor-dialog');
  const ed = state.editor;
  if (!ed) return;
  closeActivePopover();
  const scrolled = dialog.querySelector('.tb-dialog-body')?.scrollTop ?? 0;
  const metaScroll = dialog.querySelector('.tb-editor-meta')?.scrollTop ?? 0;
  const detailsScroll = dialog.querySelector('#tb-ed-details')?.scrollTop ?? 0;
  const projectsExpanded = dialog.querySelector('.tb-project-options')?.open ?? false;
  const active = dialog.contains(document.activeElement) ? document.activeElement : null;
  const focusId = active?.id || (active?.closest('.tb-projects-box') ? 'tb-ed-project-input' : '');
  const caret = active?.selectionStart != null ? [active.selectionStart, active.selectionEnd] : null;

  editorBodyObserver.disconnect();
  dialog.innerHTML = `
    <div class="tb-dialog-shell">
      <header class="tb-dialog-head">
        <div class="tb-dialog-head-title">
          <span class="tb-dialog-status-pill" data-status="${esc(ed.form.status)}">
            <span class="tb-status-dot" aria-hidden="true"></span>
            <span>${esc(STATUS_LABELS[ed.form.status] || '待办')}</span>
          </span>
          <h2 id="tb-editor-heading" tabindex="-1">${ed.task ? '任务详情' : '新增任务'}</h2>
        </div>
        <button type="button" class="tb-icon-btn" id="tb-ed-close" aria-label="关闭">${ICON_CLOSE}</button>
      </header>
      <div class="tb-dialog-body">
        ${ed.task?.archivedAt ? `
          <div class="tb-archived-banner">
            <span>已于 ${esc(shortTimeFmt.format(new Date(ed.task.archivedAt)))} 归档</span>
            <div class="tb-archive-buttons">
              <button type="button" class="tb-subtle-btn" id="tb-ed-restore" ${ed.busy ? 'disabled' : ''}>恢复到看板</button>
              <button type="button" class="tb-subtle-btn" id="tb-ed-reopen" ${ed.busy ? 'disabled' : ''}>重新打开</button>
            </div>
          </div>` : ''}
        <div class="tb-editor-layout">
          <div class="tb-editor-content">
            <label class="tb-field-label" for="tb-ed-title">任务标题</label>
            <textarea class="tb-field-title" id="tb-ed-title" rows="1" required ${ed.error === missingTitle ? 'aria-invalid="true" aria-describedby="tb-ed-error"' : ''} placeholder="输入简洁清晰的任务标题" maxlength="160">${esc(ed.form.title)}</textarea>
            <label class="tb-field-label" for="tb-ed-details">任务描述</label>
            <textarea class="tb-textarea" id="tb-ed-details" rows="4" placeholder="添加任务背景、验收标准、依赖或对接说明…" maxlength="4000">${esc(ed.form.details)}</textarea>
            ${renderProjectFields(ed, projectsExpanded)}
          </div>
          <div class="tb-editor-meta">
            <section class="tb-properties" aria-labelledby="tb-ed-props-heading">
              <h3 class="tb-section-title" id="tb-ed-props-heading">任务属性</h3>
              ${editorProperties.map(({ key, id, title, label, options }) => `
                <div class="tb-prop" data-field="${key}" data-value="${esc(ed.form[key])}">
                  <label for="${id}">${title}</label>
                  ${renderSelectTriggerHtml({ id, label, value: ed.form[key], options })}
                </div>`).join('')}
            </section>
            <section class="tb-schedule" aria-labelledby="tb-ed-schedule-heading">
              <h3 class="tb-section-title" id="tb-ed-schedule-heading">时间安排</h3>
              ${editorDates.map(({ key, id, label }) => `
                <div class="tb-prop">
                  <label for="${id}">${label}</label>
                  ${renderDateTriggerHtml({ id, label, value: ed.form[key], includeTime: true, placeholder: '选择时间' })}
                </div>`).join('')}
            </section>
          </div>
          ${renderProgressSection(ed)}
        </div>
      </div>
      ${ed.error ? `<div class="tb-feedback tb-editor-error" id="tb-ed-error" role="alert">${esc(ed.error)}</div>` : ''}
      <footer class="tb-dialog-foot">
        ${ed.task && !ed.task.archivedAt && ed.task.status === 'done'
          ? `<button type="button" class="tb-subtle-btn" id="tb-ed-archive" ${ed.busy ? 'disabled' : ''}>归档任务</button>` : ''}
        <div class="tb-dialog-foot-right">
          <button type="button" class="tb-subtle-btn" id="tb-ed-cancel">取消</button>
          <button type="button" class="tb-primary-btn" id="tb-ed-save" ${ed.busy ? 'disabled' : ''}>${ed.task ? '保存更改' : '新增任务'}</button>
        </div>
      </footer>
    </div>
  `;

  const body = dialog.querySelector('.tb-dialog-body');
  editorBodyObserver.observe(body);
  if (dialog.open) {
    const focusTarget = focusId && document.getElementById(focusId);
    if (focusTarget) {
      focusTarget.focus({ preventScroll: true });
      if (caret && focusTarget.id === active.id) focusTarget.setSelectionRange(...caret);
    }
    body.scrollTop = scrolled;
    dialog.querySelector('.tb-editor-meta').scrollTop = metaScroll;
    dialog.querySelector('#tb-ed-details').scrollTop = detailsScroll;
  }

  const addProjectValue = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    if (!ed.form.projects.some((p) => p.toLowerCase() === clean.toLowerCase())) {
      ed.form.projects = [...ed.form.projects, clean];
    }
    ed.projectDraft = '';
    renderEditorBody();
  };

  dialog.querySelector('#tb-ed-close')?.addEventListener('click', closeEditor);
  dialog.querySelector('#tb-ed-cancel')?.addEventListener('click', closeEditor);
  dialog.querySelector('#tb-ed-save')?.addEventListener('click', () => void saveEditorForm());
  dialog.querySelector('#tb-ed-title').addEventListener('input', (e) => {
    ed.form.title = e.target.value;
    if (ed.error === missingTitle && ed.form.title.trim()) {
      ed.error = '';
      e.target.removeAttribute('aria-invalid');
      e.target.removeAttribute('aria-describedby');
      dialog.querySelector('#tb-ed-error')?.remove();
    }
  });
  dialog.querySelector('#tb-ed-details')?.addEventListener('input', (e) => { ed.form.details = e.target.value; });

  for (const { key, id, label, options } of editorProperties) {
    mountSelect(document.getElementById(id), {
      label, value: ed.form[key], options,
      onChange: value => { ed.form[key] = value; renderEditorBody(); },
    });
  }
  for (const { key, id, label } of editorDates) {
    mountDatePicker(document.getElementById(id), {
      label, value: ed.form[key], includeTime: true, placeholder: '选择时间',
      onChange: value => { ed.form[key] = value; },
    });
  }

  const projInput = dialog.querySelector('#tb-ed-project-input');
  projInput?.addEventListener('input', (e) => { ed.projectDraft = e.target.value; });
  projInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      addProjectValue(e.target.value);
    }
  });
  dialog.querySelector('#tb-ed-project-add')?.addEventListener('click', () => addProjectValue(ed.projectDraft));
  dialog.querySelectorAll('[data-add-project]').forEach((btn) => {
    btn.addEventListener('click', () => addProjectValue(btn.getAttribute('data-add-project')));
  });
  dialog.querySelectorAll('[data-remove-project]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-remove-project');
      ed.form.projects = ed.form.projects.filter((p) => p !== target);
      renderEditorBody();
    });
  });

  const noteInput = dialog.querySelector('#tb-ed-note');
  noteInput?.addEventListener('input', (e) => { ed.noteDraft = e.target.value; });
  noteInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void addEditorNote();
    }
  });
  dialog.querySelector('#tb-ed-note-submit')?.addEventListener('click', () => void addEditorNote());
  dialog.querySelectorAll('[data-delete-note]').forEach((btn) => {
    btn.addEventListener('click', () => void deleteEditorNote(btn.getAttribute('data-delete-note')));
  });

  dialog.querySelector('#tb-ed-archive')?.addEventListener('click', () => ed.task && void runLifecycleAction('archiveTask', ed.task));
  dialog.querySelector('#tb-ed-restore')?.addEventListener('click', () => ed.task && void runLifecycleAction('restoreTask', ed.task));
  dialog.querySelector('#tb-ed-reopen')?.addEventListener('click', () => ed.task && void runLifecycleAction('reopenTask', ed.task));
}

function render() {
  const counts = state.snapshot?.counts;
  for (const button of document.querySelectorAll('.tb-view-switch > button')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === state.view));
    const badgeCount = button.querySelector('.tb-badge-count');
    if (badgeCount) {
      badgeCount.textContent = (button.dataset.view === 'archive' ? counts?.archived : counts?.active) ?? 0;
    }
  }
  const create = document.querySelector('[data-action="new-task"]');
  create.hidden = state.view === 'archive';
  create.disabled = !state.invocable;

  const searchWrap = document.getElementById('tb-header-search-wrap');
  if (searchWrap) searchWrap.hidden = state.view === 'archive';
  const boardSearchInput = document.getElementById('tb-board-search');
  if (boardSearchInput && boardSearchInput.value !== state.boardSearch) {
    boardSearchInput.value = state.boardSearch;
  }

  const filter = document.getElementById('tb-filter-toggle');
  const count = activeFilterCount();
  const label = count ? `筛选（已选 ${count} 项）` : '筛选';
  filter.title = label;
  filter.setAttribute('aria-label', label);
  filter.dataset.active = String(count > 0);
  const badge = filter.querySelector('.tb-filter-count');
  badge.hidden = !count;
  badge.textContent = count;

  const root = document.getElementById('tb-content');
  const savedScrolls = {
    board: root.querySelector('.tb-board-scroll')?.scrollTop ?? 0,
    list: root.querySelector('.tb-list-scroll')?.scrollTop ?? 0,
    archive: root.querySelector('.tb-archive-list')?.scrollTop ?? 0,
    columns: Object.fromEntries(
      STATUSES.map((status) => [status, root.querySelector(`.tb-cards[data-drop-status="${status}"]`)?.scrollTop ?? 0]),
    ),
  };
  const search = document.activeElement;
  const selection = search?.id === 'tb-archive-search' ? [search.selectionStart, search.selectionEnd] : null;
  const bodyHtml = state.view === 'archive'
    ? renderArchiveBody()
    : state.view === 'list'
      ? renderListBody()
      : renderBoardBody();

  root.innerHTML = `
    ${state.error ? `<div class="tb-feedback" role="status"><span>无法读取任务看板：${esc(state.error)}</span><button type="button" class="tb-subtle-btn" data-action="retry">重试</button></div>` : ''}
    ${state.actionError ? `<div class="tb-feedback" role="alert"><span>${esc(state.actionError)}</span><button type="button" class="tb-icon-btn" data-action="clear-error" aria-label="关闭提示">${ICON_CLOSE}</button></div>` : ''}
    ${bodyHtml}
  `;

  const boardScroll = root.querySelector('.tb-board-scroll');
  if (boardScroll && savedScrolls.board) boardScroll.scrollTop = savedScrolls.board;
  const listScroll = root.querySelector('.tb-list-scroll');
  if (listScroll && savedScrolls.list) listScroll.scrollTop = savedScrolls.list;
  const archiveScroll = root.querySelector('.tb-archive-list');
  if (archiveScroll && savedScrolls.archive) archiveScroll.scrollTop = savedScrolls.archive;
  for (const status of STATUSES) {
    const colEl = root.querySelector(`.tb-cards[data-drop-status="${status}"]`);
    if (colEl && savedScrolls.columns[status]) colEl.scrollTop = savedScrolls.columns[status];
  }

  if (selection) {
    const input = document.getElementById('tb-archive-search');
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(...selection);
  }
  bindEvents(root);
}

let searchTimer;

function refreshFilters() {
  if (state.filtersOpen) renderFilterFields();
  state.offset = 0;
  resetColumnLimits();
  syncQuery();
  render();
}

function clearFilters() {
  state.typeFilter = '';
  state.projectFilter = '';
  state.priorityFilter = '';
  state.statusFocus = '';
  if (state.view !== 'archive') {
    state.boardDay = '';
    state.boardSearch = '';
  } else {
    state.archiveFrom = '';
    state.archiveTo = '';
    state.archiveSearch = '';
  }
  refreshFilters();
}

function setFiltersOpen(open) {
  if (open) renderFilterFields();
  else if (state.filtersOpen) closeActivePopover();
  state.filtersOpen = open;
  document.getElementById('tb-filter-panel').hidden = !open;
  document.getElementById('tb-filter-toggle').setAttribute('aria-expanded', String(open));
}

function bindToolbar(root) {
  root.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-view');
      if (next === state.view) return;
      const switchingArchive = (next === 'archive') !== (state.view === 'archive');
      state.view = next;
      setFiltersOpen(false);
      closeMenu();
      if (switchingArchive) {
        state.offset = 0;
        syncQuery();
      }
      render();
    });
  });

  root.querySelector('#tb-board-search')?.addEventListener('input', (e) => {
    state.boardSearch = e.target.value;
    state.offset = 0;
    resetColumnLimits();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(syncQuery, 160);
  });

  root.querySelector('#tb-ai-summary-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setFiltersOpen(false);
    showMenu(e.currentTarget, [
      { label: '临时会话 · 生成今日日报', run: () => openTemporarySummary('daily') },
      { label: '临时会话 · 生成本周周报', run: () => openTemporarySummary('weekly') },
      { label: '临时会话 · 自定义周期 / 项目梳理', run: () => openTemporarySummary('custom') },
    ]);
  });

  root.querySelector('[data-action="new-task"]').addEventListener('click', () => {
    setFiltersOpen(false);
    openEditor(null, 'todo');
  });
  root.querySelector('#tb-filter-toggle').addEventListener('click', () => {
    closeMenu();
    setFiltersOpen(!state.filtersOpen);
  });
}

function buildCardMenuItems(task) {
  const items = [
    { label: '编辑详情与进展', run: () => openEditor(task, task.status) },
  ];
  if (state.invocable) {
    items.push({ divider: true });
    for (const status of STATUSES) {
      if (status === task.status) continue;
      items.push({
        label: `移至「${STATUS_LABELS[status]}」`,
        run: () => void moveCard(task.id, status),
      });
    }
    if (task.status === 'done') {
      items.push({ divider: true });
      items.push({ label: '归档此任务', run: () => void runLifecycleAction('archiveTask', task) });
    }
  }
  return items;
}

function bindEvents(root) {
  root.querySelectorAll('[data-action="add-in-column"]').forEach((btn) => {
    btn.addEventListener('click', () => openEditor(null, btn.getAttribute('data-status') || 'todo'));
  });
  root.querySelector('[data-action="archive-done"]')?.addEventListener('click', () => void handleBatchArchiveDone());
  root.querySelector('[data-action="retry"]')?.addEventListener('click', () => post({ type: 'view:retry' }));
  root.querySelector('[data-action="clear-error"]')?.addEventListener('click', () => { state.actionError = ''; render(); });

  root.querySelectorAll('[data-action="focus-status"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-status') || '';
      state.statusFocus = state.statusFocus === target ? '' : target;
      render();
    });
  });

  root.querySelectorAll('[data-remove-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-remove-filter');
      if (key && Object.hasOwn(state, key)) {
        state[key] = '';
        if (key === 'statusFocus') render();
        else refreshFilters();
      }
    });
  });

  root.querySelectorAll('[data-action="load-more-column"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const status = btn.getAttribute('data-status');
      if (!status || !STATUSES.includes(status)) return;
      const current = state.columnLimits[status] ?? COLUMN_INITIAL_LIMIT;
      state.columnLimits[status] = Math.min(MAX_COLUMN_LIMIT, current + COLUMN_LOAD_STEP);
      syncQuery();
    });
  });

  root.querySelectorAll('[data-action="load-all-column"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const status = btn.getAttribute('data-status');
      if (!status || !STATUSES.includes(status)) return;
      const total = boardColumnsData()[status]?.total ?? MAX_COLUMN_LIMIT;
      state.columnLimits[status] = Math.min(MAX_COLUMN_LIMIT, Math.max(total, COLUMN_INITIAL_LIMIT));
      syncQuery();
    });
  });

  root.querySelector('#tb-archive-search')?.addEventListener('input', (e) => {
    state.archiveSearch = e.target.value;
    state.offset = 0;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(syncQuery, 180);
  });

  root.querySelectorAll('[data-action="clear-filters"]').forEach((btn) => {
    btn.addEventListener('click', clearFilters);
  });

  root.querySelector('[data-action="prev-page"]')?.addEventListener('click', () => {
    state.offset = Math.max(0, state.offset - PAGE_SIZE);
    syncQuery();
  });

  root.querySelector('[data-action="next-page"]')?.addEventListener('click', () => {
    if (state.snapshot?.nextOffset != null) {
      state.offset = state.snapshot.nextOffset;
      syncQuery();
    }
  });

  const tasksById = new Map(allLoadedTasks().map((t) => [t.id, t]));
  root.querySelectorAll('[data-action="edit"]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const task = tasksById.get(btn.getAttribute('data-id'));
      if (task) openEditor(task, task.status);
    });
  });

  // Make full card / list row clickable to open task detail drawer cleanly.
  root.querySelectorAll('.tb-card, .tb-list-row').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a, input, select, textarea')) return;
      const task = tasksById.get(el.getAttribute('data-task-id'));
      if (task) openEditor(task, task.status);
    });
  });

  root.querySelectorAll('[data-action="restore"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const task = tasksById.get(btn.getAttribute('data-id'));
      if (task) void runLifecycleAction('restoreTask', task);
    });
  });

  root.querySelectorAll('[data-action="reopen"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const task = tasksById.get(btn.getAttribute('data-id'));
      if (task) void runLifecycleAction('reopenTask', task);
    });
  });

  root.querySelectorAll('[data-action="card-menu"]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const task = tasksById.get(btn.getAttribute('data-id'));
      if (!task) return;
      showMenu(btn, buildCardMenuItems(task));
    });
  });

  // Native HTML5 Drag and Drop between Kanban columns
  root.querySelectorAll('.tb-card[draggable="true"]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      state.dragTaskId = card.getAttribute('data-task-id');
      card.classList.add('is-dragging');
      e.dataTransfer?.setData('text/plain', state.dragTaskId || '');
    });
    card.addEventListener('dragend', () => {
      state.dragTaskId = null;
      card.classList.remove('is-dragging');
      root.querySelectorAll('.tb-column.is-drop-over').forEach((el) => el.classList.remove('is-drop-over'));
    });
  });

  root.querySelectorAll('.tb-column').forEach((column) => {
    const status = column.getAttribute('data-status');
    column.addEventListener('dragover', (e) => {
      if (!state.dragTaskId) return;
      e.preventDefault();
      column.classList.add('is-drop-over');
    });
    column.addEventListener('dragleave', (e) => {
      if (!column.contains(e.relatedTarget)) column.classList.remove('is-drop-over');
    });
    column.addEventListener('drop', (e) => {
      e.preventDefault();
      column.classList.remove('is-drop-over');
      const id = state.dragTaskId || e.dataTransfer?.getData('text/plain');
      if (id && status) void moveCard(id, status);
    });
  });
}

document.addEventListener('pointerdown', (e) => {
  if (state.filtersOpen && !e.target.closest('.tb-filter-panel, #tb-filter-toggle') && !isPopoverEventTarget(e.target)) {
    setFiltersOpen(false);
  }
});

document.addEventListener('click', (e) => {
  if (!isPopoverEventTarget(e.target)) closeActivePopover();
  if (state.menu && !e.target?.closest?.('#tb-floating-menu')) closeMenu();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (closeActivePopover(true)) { e.preventDefault(); return; }
    if (state.menu) closeMenu();
    else if (state.filtersOpen && !state.editor) {
      setFiltersOpen(false);
      document.getElementById('tb-filter-toggle').focus();
    }
  }
});
document.getElementById('tb-editor-dialog').addEventListener('cancel', (event) => {
  event.preventDefault();
  if (!closeActivePopover(true)) closeEditor();
});

let lastAppliedTokens = '';
let lastWorkspacesSignature = '';

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (event.source !== window.parent || msg?.protocol !== PROTOCOL) return;
  if (msg.type === 'host:context') {
    const nextTheme = msg.theme === 'dark' ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== nextTheme) {
      document.documentElement.dataset.theme = nextTheme;
      document.documentElement.style.colorScheme = nextTheme;
    }
    if (msg.tokens && typeof msg.tokens === 'object') {
      const nextTokensKey = JSON.stringify(msg.tokens);
      if (nextTokensKey !== lastAppliedTokens) {
        lastAppliedTokens = nextTokensKey;
        for (const [k, v] of Object.entries(msg.tokens)) {
          if (k.startsWith('--') && typeof v === 'string') document.documentElement.style.setProperty(k, v);
        }
      }
    }
    const nextWorkspaces = Array.isArray(msg.workspaces) ? msg.workspaces : [];
    const nextWsSig = JSON.stringify(nextWorkspaces.map((w) => [w?.name || '', w?.path || '']));
    const nextInvocable = msg.invocable === true;
    const structureChanged = nextInvocable !== state.invocable || nextWsSig !== lastWorkspacesSignature;
    state.workspaces = nextWorkspaces;
    state.invocable = nextInvocable;
    lastWorkspacesSignature = nextWsSig;
    if (structureChanged) render();
    return;
  }
  if (msg.type === 'host:snapshot') {
    state.loading = Boolean(msg.loading);
    state.error = msg.error || '';
    state.invocable = msg.invocable === true;
    if (msg.data) state.snapshot = msg.data;
    render();
    return;
  }
  if (msg.type === 'host:response') {
    const pending = pendingRequests.get(msg.requestId);
    if (!pending) return;
    pendingRequests.delete(msg.requestId);
    if (msg.ok) pending.resolve(msg.result);
    else pending.reject(new Error(msg.error || '操作失败'));
  }
});

bindToolbar(document.querySelector('.tb-header'));
render();
post({ type: 'view:ready' });
syncQuery();
