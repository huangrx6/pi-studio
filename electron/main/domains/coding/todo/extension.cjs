/**
 * Studio's conversation-scoped task plan.
 *
 * The plan is a Durable document owned by one conversation. Tool results carry
 * the public snapshot to the renderer, while the document remains the source of
 * truth for later tool calls, restarts, forks, and context compaction.
 */

const { toolSchema } = require('../../tools/index.cjs');

const { TODO_DOC_KIND, TODO_SCHEMA_VERSION, deleteTodoHistory, executePlanAction, readTodoDetails, readTodoHistory } = require('./plans.cjs');
const MAX_TASKS = 100;
const MAX_CREATE_ITEMS = 50;
const MAX_BLOCKED_BY = 20;
const MAX_SUBJECT_LENGTH = 240;
const MAX_DESCRIPTION_LENGTH = 2_000;
const MAX_ACTIVE_FORM_LENGTH = 240;
const MAX_CLOSE_REASON_LENGTH = 1_000;

const ACTIONS = new Set([
  'sync',
  'create',
  'createMany',
  'update',
  'list',
  'get',
  'start',
  'complete',
  'finish',
  'reopen',
  'close',
  'archive',
  'restore',
  'delete',
  'clear',
]);

function emptyTodoState() {
  return {
    schemaVersion: TODO_SCHEMA_VERSION,
    tasks: [],
    nextId: 1,
  };
}

function positiveId(value, label = '任务 ID') {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`${label}必须是正整数`);
  }
  return id;
}

function optionalText(value, label, maximum) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  if (text.length > maximum) throw new Error(`${label}不能超过 ${maximum} 个字符`);
  return text;
}

function requiredText(value, label, maximum) {
  const text = optionalText(value, label, maximum);
  if (!text) throw new Error(`${label}不能为空`);
  return text;
}

function normalizedText(value, maximum) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().slice(0, maximum);
  return text || undefined;
}

function normalizedIds(values) {
  if (!Array.isArray(values)) return undefined;
  const ids = [];
  const seen = new Set();
  for (const value of values) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= MAX_BLOCKED_BY) break;
  }
  return ids.length > 0 ? ids : undefined;
}

function timestamp(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function uniqueIds(values, label) {
  if (!Array.isArray(values)) throw new Error(`${label}必须是任务 ID 数组`);
  if (values.length > MAX_BLOCKED_BY) {
    throw new Error(`${label}最多允许 ${MAX_BLOCKED_BY} 项`);
  }
  const ids = [];
  const seen = new Set();
  for (const value of values) {
    const id = positiveId(value, label);
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function normalizeTask(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const id = Number(raw.id);
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  const subject = typeof raw.subject === 'string' ? raw.subject.trim().slice(0, MAX_SUBJECT_LENGTH) : '';
  if (!subject) return undefined;
  const status = ['pending', 'in_progress', 'completed', 'deleted'].includes(raw.status)
    ? raw.status
    : 'pending';
  const task = {
    id,
    subject,
    status,
  };
  const description = normalizedText(raw.description, MAX_DESCRIPTION_LENGTH);
  const activeForm = normalizedText(raw.activeForm, MAX_ACTIVE_FORM_LENGTH);
  const createdAt = timestamp(raw.createdAt);
  const updatedAt = timestamp(raw.updatedAt);
  const archivedAt = timestamp(raw.archivedAt);
  const closedAt = timestamp(raw.closedAt);
  const closedReason = normalizedText(raw.closedReason, MAX_CLOSE_REASON_LENGTH);
  if (description) task.description = description;
  if (activeForm) task.activeForm = activeForm;
  const blockedBy = normalizedIds(raw.blockedBy);
  if (blockedBy) task.blockedBy = blockedBy;
  if (createdAt) task.createdAt = createdAt;
  if (updatedAt || createdAt) task.updatedAt = updatedAt || createdAt;
  if (archivedAt) task.archivedAt = archivedAt;
  if (closedAt) task.closedAt = closedAt;
  if (closedReason) task.closedReason = closedReason;
  return task;
}

function normalizeTodoState(value) {
  const state = emptyTodoState();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return state;
  const seen = new Set();
  const tasks = [];
  for (const raw of Array.isArray(value.tasks) ? value.tasks : []) {
    const task = normalizeTask(raw);
    if (!task || seen.has(task.id)) continue;
    seen.add(task.id);
    tasks.push(task);
  }
  const maximumId = tasks.reduce((maximum, task) => Math.max(maximum, task.id), 0);
  if (tasks.length > MAX_TASKS) tasks.splice(0, tasks.length - MAX_TASKS);
  state.tasks = tasks;
  state.nextId = Math.max(
    Number.isSafeInteger(Number(value.nextId)) ? Number(value.nextId) : 1,
    maximumId + 1,
    1,
  );
  return state;
}

function taskById(state, id, allowDeleted = false) {
  const task = state.tasks.find((candidate) => candidate.id === id);
  if (!task) throw new Error(`任务 #${id} 不存在`);
  if (!allowDeleted && task.status === 'deleted') throw new Error(`任务 #${id} 已删除`);
  return task;
}

function dependencyCycle(state, taskId, blockedBy) {
  const visiting = new Set();
  const visited = new Set();
  const reachesTask = (id) => {
    if (id === taskId) return true;
    if (visited.has(id) || visiting.has(id)) return false;
    const task = state.tasks.find((candidate) => candidate.id === id);
    if (!task || task.status === 'deleted') return false;
    visiting.add(id);
    const found = (task.blockedBy || []).some(reachesTask);
    visiting.delete(id);
    visited.add(id);
    return found;
  };
  return blockedBy.some(reachesTask);
}

function assertTaskReady(state, task) {
  const blockers = (task.blockedBy || [])
    .map((id) => state.tasks.find((candidate) => candidate.id === id))
    .filter((dependency) => (
      dependency
      && !dependency.archivedAt
      && dependency.status !== 'completed'
      && !dependency.closedAt
    ));
  if (blockers.length > 0) {
    throw new Error(`任务 #${task.id} 仍被 ${blockers.map((item) => `#${item.id}`).join('、')} 阻塞`);
  }
}

function validateBlockedBy(state, taskId, input) {
  if (input === undefined) return undefined;
  const blockedBy = uniqueIds(input, '依赖任务');
  for (const dependencyId of blockedBy) {
    if (dependencyId === taskId) throw new Error(`任务 #${taskId} 不能依赖自己`);
    const dependency = state.tasks.find((task) => task.id === dependencyId);
    if (!dependency) throw new Error(`依赖任务 #${dependencyId} 不存在`);
    if (dependency.status === 'deleted') throw new Error(`依赖任务 #${dependencyId} 已删除`);
  }
  if (taskId > 0 && dependencyCycle(state, taskId, blockedBy)) {
    throw new Error(`任务 #${taskId} 的依赖会形成循环`);
  }
  return blockedBy;
}

function sameIds(left, right) {
  const a = left || [];
  const b = right || [];
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function assignOptional(task, key, value) {
  if (value === undefined) delete task[key];
  else task[key] = value;
}

function changedTask(task, change, now) {
  let changed = false;
  for (const key of ['subject', 'description', 'activeForm', 'status', 'closedReason']) {
    if (!Object.hasOwn(change, key)) continue;
    if (task[key] === change[key]) continue;
    if (change[key] === undefined) delete task[key];
    else task[key] = change[key];
    changed = true;
  }
  if (Object.hasOwn(change, 'blockedBy') && !sameIds(task.blockedBy, change.blockedBy)) {
    if (change.blockedBy?.length) task.blockedBy = [...change.blockedBy];
    else delete task.blockedBy;
    changed = true;
  }
  if (Object.hasOwn(change, 'closedAt') && task.closedAt !== change.closedAt) {
    assignOptional(task, 'closedAt', change.closedAt);
    changed = true;
  }
  if (Object.hasOwn(change, 'archivedAt') && task.archivedAt !== change.archivedAt) {
    assignOptional(task, 'archivedAt', change.archivedAt);
    changed = true;
  }
  if (changed) task.updatedAt = now;
  return changed;
}

function assertTaskCapacity(state, adding = 1) {
  if (state.tasks.length + adding > MAX_TASKS) {
    throw new Error(`任务计划最多保留 ${MAX_TASKS} 项；请先删除或清空旧任务`);
  }
}

function itemPatch(item, now) {
  return {
    subject: requiredText(item?.subject, '任务标题', MAX_SUBJECT_LENGTH),
    description: optionalText(item?.description, '任务说明', MAX_DESCRIPTION_LENGTH),
    activeForm: optionalText(item?.activeForm, '进行中文案', MAX_ACTIVE_FORM_LENGTH),
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeItemStatus(value, fallback = 'pending') {
  if (value === undefined || value === null) return fallback;
  if (!['pending', 'in_progress', 'completed'].includes(value)) {
    throw new Error('任务状态只能是 pending、in_progress 或 completed');
  }
  return value;
}

function createTask(state, item, now) {
  assertTaskCapacity(state);
  const patch = itemPatch(item, now);
  const blockedBy = validateBlockedBy(state, 0, item?.blockedBy);
  const status = normalizeItemStatus(item?.status, 'pending');
  const task = {
    id: state.nextId,
    subject: patch.subject,
    status,
  };
  if (patch.description) task.description = patch.description;
  if (patch.activeForm) task.activeForm = patch.activeForm;
  if (blockedBy?.length) task.blockedBy = blockedBy;
  if (status === 'in_progress') assertTaskReady(state, task);
  task.createdAt = now;
  task.updatedAt = now;
  state.nextId += 1;
  state.tasks.push(task);
  return task;
}

function syncTasks(state, items, now) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('sync 至少需要一个任务');
  if (items.length > MAX_CREATE_ITEMS) {
    throw new Error(`sync 一次最多同步 ${MAX_CREATE_ITEMS} 个任务`);
  }
  const preserved = state.tasks.filter((task) => task.status === 'deleted' || Boolean(task.archivedAt));
  const existingVisible = state.tasks.filter((task) => task.status !== 'deleted' && !task.archivedAt);
  const previousOrder = existingVisible.map((task) => task.id);
  const byId = new Map(existingVisible.map((task) => [task.id, task]));
  const usedIds = new Set();
  const resolved = [];
  let newCount = 0;

  for (const item of items) {
    const subject = requiredText(item?.subject, '任务标题', MAX_SUBJECT_LENGTH);
    let matched;
    if (item?.id !== undefined && item?.id !== null) {
      const candidateId = positiveId(item.id, '任务 ID');
      const found = byId.get(candidateId);
      if (found && !usedIds.has(found.id)) matched = found;
    }
    if (!matched) {
      matched = existingVisible.find((task) => !usedIds.has(task.id) && task.subject === subject);
    }
    if (matched) usedIds.add(matched.id);
    else newCount += 1;
    resolved.push({ item, subject, matched });
  }

  assertTaskCapacity(state, newCount);

  let changed = false;
  const nextVisible = [];
  for (const entry of resolved) {
    const { item, subject, matched } = entry;
    const status = normalizeItemStatus(item?.status, matched ? matched.status : 'pending');
    const description = Object.hasOwn(item || {}, 'description')
      ? optionalText(item?.description, '任务说明', MAX_DESCRIPTION_LENGTH)
      : matched?.description;
    const activeForm = Object.hasOwn(item || {}, 'activeForm')
      ? optionalText(item?.activeForm, '进行中文案', MAX_ACTIVE_FORM_LENGTH)
      : matched?.activeForm;

    if (matched) {
      const patch = {
        subject,
        status,
        description,
        activeForm,
        closedAt: undefined,
        closedReason: undefined,
      };
      if (changedTask(matched, patch, now)) changed = true;
      nextVisible.push(matched);
      entry.task = matched;
    } else {
      const created = {
        id: state.nextId,
        subject,
        status,
        createdAt: now,
        updatedAt: now,
      };
      if (description) created.description = description;
      if (activeForm) created.activeForm = activeForm;
      state.nextId += 1;
      changed = true;
      nextVisible.push(created);
      entry.task = created;
    }
  }

  const omittedDeleted = [];
  for (const task of existingVisible) {
    if (usedIds.has(task.id)) continue;
    changedTask(task, {
      status: 'deleted',
      archivedAt: undefined,
      closedAt: undefined,
      closedReason: undefined,
    }, now);
    omittedDeleted.push(task);
    changed = true;
  }

  state.tasks = [...preserved, ...omittedDeleted, ...nextVisible];

  for (const entry of resolved) {
    if (!Object.hasOwn(entry.item || {}, 'blockedBy')) continue;
    const blockedBy = validateBlockedBy(state, entry.task.id, entry.item.blockedBy);
    if (changedTask(entry.task, { blockedBy }, now)) changed = true;
  }
  for (const task of nextVisible) {
    if (task.status === 'in_progress') assertTaskReady(state, task);
  }

  const nextOrder = nextVisible.map((task) => task.id);
  if (!sameIds(previousOrder, nextOrder)) changed = true;

  const done = nextVisible.filter((task) => task.status === 'completed').length;
  return {
    state,
    changed,
    message: `已同步 ${nextVisible.length} 项任务（已完成 ${done}/${nextVisible.length}）。`,
  };
}

function updatePatch(state, task, args) {
  const change = {};
  if (Object.hasOwn(args, 'subject')) {
    change.subject = requiredText(args.subject, '任务标题', MAX_SUBJECT_LENGTH);
  }
  if (Object.hasOwn(args, 'description')) {
    change.description = optionalText(args.description, '任务说明', MAX_DESCRIPTION_LENGTH);
  }
  if (Object.hasOwn(args, 'activeForm')) {
    change.activeForm = optionalText(args.activeForm, '进行中文案', MAX_ACTIVE_FORM_LENGTH);
  }
  if (Object.hasOwn(args, 'blockedBy')) {
    change.blockedBy = validateBlockedBy(state, task.id, args.blockedBy);
  }
  if (Object.hasOwn(args, 'status')) {
    if (!['pending', 'in_progress', 'completed'].includes(args.status)) {
      throw new Error('update.status 只能是 pending、in_progress 或 completed');
    }
    if (task.status === 'deleted') throw new Error(`任务 #${task.id} 已删除`);
    if (task.status === 'completed' && args.status === 'in_progress') {
      throw new Error(`任务 #${task.id} 已完成，请先 reopen`);
    }
    if (task.closedAt && args.status !== 'pending') {
      throw new Error(`任务 #${task.id} 已结束，请先 reopen`);
    }
    if (args.status === 'in_progress') assertTaskReady(state, task);
    change.status = args.status;
    if (args.status !== 'completed') change.closedAt = undefined;
  }
  if (Object.keys(change).length === 0) {
    throw new Error('update 至少需要一个可修改字段');
  }
  return change;
}

function archivedTargets(state, args) {
  if (Array.isArray(args.ids) && args.ids.length > 0) return uniqueIds(args.ids, '任务 IDs');
  if (args.id !== undefined) return [positiveId(args.id)];
  throw new Error('请提供 ids 或 id');
}

function applyTodoMutation(inputState, args, nowValue = Date.now()) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('todo 参数格式无效');
  }
  const action = typeof args.action === 'string' ? args.action : '';
  if (!ACTIONS.has(action)) throw new Error(`未知 todo action：${action || '(empty)'}`);
  const now = Number(nowValue) > 0 ? Number(nowValue) : Date.now();
  const state = normalizeTodoState(inputState);

  if (action === 'list') {
    return { state, changed: false, message: '已读取当前任务计划。' };
  }
  if (action === 'get') {
    const id = positiveId(args.id);
    taskById(state, id, true);
    return { state, changed: false, message: `已读取任务 #${id}。` };
  }
  if (action === 'sync') {
    return syncTasks(state, args.items, now);
  }
  if (action === 'create') {
    const task = createTask(state, args, now);
    return { state, changed: true, message: `已创建任务 #${task.id}。` };
  }
  if (action === 'createMany') {
    const items = Array.isArray(args.items) ? args.items : [];
    if (items.length === 0) throw new Error('createMany 至少需要一个任务');
    if (items.length > MAX_CREATE_ITEMS) {
      throw new Error(`createMany 一次最多创建 ${MAX_CREATE_ITEMS} 个任务`);
    }
    assertTaskCapacity(state, items.length);
    const created = [];
    for (const item of items) created.push(createTask(state, item, now));
    return {
      state,
      changed: true,
      message: `已创建 ${created.length} 个任务：${created.map((task) => `#${task.id}`).join('、')}。`,
    };
  }
  if (action === 'update') {
    const task = taskById(state, positiveId(args.id));
    const changed = changedTask(task, updatePatch(state, task, args), now);
    return {
      state,
      changed,
      message: changed ? `已更新任务 #${task.id}。` : `任务 #${task.id} 没有变化。`,
    };
  }
  if (action === 'start') {
    const task = taskById(state, positiveId(args.id));
    if (task.closedAt) throw new Error(`任务 #${task.id} 已结束，请先 reopen`);
    if (task.status === 'completed') throw new Error(`任务 #${task.id} 已完成，请先 reopen`);
    assertTaskReady(state, task);
    if (task.status === 'in_progress') {
      return { state, changed: false, message: `任务 #${task.id} 已在进行中。` };
    }
    changedTask(task, { status: 'in_progress' }, now);
    return { state, changed: true, message: `已开始任务 #${task.id}。` };
  }
  if (action === 'complete' || action === 'finish') {
    const task = taskById(state, positiveId(args.id));
    if (task.closedAt) throw new Error(`任务 #${task.id} 已结束，请先 reopen`);
    let changed = false;
    if (task.status !== 'completed') {
      changedTask(task, { status: 'completed' }, now);
      changed = true;
    }
    if (args.nextId !== undefined && args.nextId !== null) {
      const nextTask = taskById(state, positiveId(args.nextId, '下一个任务 ID'));
      if (nextTask.closedAt) throw new Error(`任务 #${nextTask.id} 已结束，请先 reopen`);
      if (nextTask.status === 'completed') throw new Error(`任务 #${nextTask.id} 已完成，请先 reopen`);
      assertTaskReady(state, nextTask);
      if (nextTask.status !== 'in_progress') {
        changedTask(nextTask, { status: 'in_progress' }, now);
        changed = true;
      }
      return { state, changed, message: `已完成任务 #${task.id}，并开始任务 #${nextTask.id}。` };
    }
    return {
      state,
      changed,
      message: changed ? `已完成任务 #${task.id}。` : `任务 #${task.id} 已完成。`,
    };
  }
  if (action === 'reopen') {
    const task = taskById(state, positiveId(args.id));
    if (task.status === 'pending' && !task.closedAt && !task.archivedAt) {
      return { state, changed: false, message: `任务 #${task.id} 已经处于待开始状态。` };
    }
    changedTask(task, {
      status: 'pending',
      closedAt: undefined,
      closedReason: undefined,
      archivedAt: undefined,
    }, now);
    return { state, changed: true, message: `已重新打开任务 #${task.id}。` };
  }
  if (action === 'close') {
    const task = taskById(state, positiveId(args.id));
    if (task.closedAt) throw new Error(`任务 #${task.id} 已经结束`);
    if (task.status === 'completed') throw new Error(`任务 #${task.id} 已完成，不能按未完成结束`);
    const reason = optionalText(args.closeReason ?? args.closedReason, '结束原因', MAX_CLOSE_REASON_LENGTH);
    changedTask(task, {
      closedAt: now,
      closedReason: reason,
    }, now);
    return { state, changed: true, message: `已结束任务 #${task.id}。` };
  }
  if (action === 'archive') {
    const ids = archivedTargets(state, args);
    for (const id of ids) {
      const task = taskById(state, id);
      if (task.status !== 'completed') throw new Error(`任务 #${id} 尚未完成，不能归档`);
    }
    for (const id of ids) changedTask(taskById(state, id), { archivedAt: now }, now);
    return { state, changed: true, message: `已归档 ${ids.length} 个任务。` };
  }
  if (action === 'restore') {
    const ids = archivedTargets(state, args);
    for (const id of ids) {
      const task = taskById(state, id);
      if (!task.archivedAt) throw new Error(`任务 #${id} 未归档`);
    }
    for (const id of ids) changedTask(taskById(state, id), { archivedAt: undefined }, now);
    return { state, changed: true, message: `已恢复 ${ids.length} 个任务。` };
  }
  if (action === 'delete') {
    const task = taskById(state, positiveId(args.id));
    const referencedBy = state.tasks.filter((candidate) => (
      candidate.id !== task.id
      && candidate.status !== 'deleted'
      && (candidate.blockedBy || []).includes(task.id)
    ));
    if (referencedBy.length > 0) {
      throw new Error(`任务 #${task.id} 正被 ${referencedBy.map((item) => `#${item.id}`).join('、')} 依赖，不能删除`);
    }
    changedTask(task, {
      status: 'deleted',
      archivedAt: undefined,
      closedAt: undefined,
      closedReason: undefined,
    }, now);
    return { state, changed: true, message: `已删除任务 #${task.id}。` };
  }

  const count = state.tasks.filter((task) => task.status !== 'deleted').length;
  state.tasks = [];
  return { state, changed: count > 0, message: count > 0 ? `已清空 ${count} 个任务。` : '任务计划已经为空。' };
}

function taskLabel(task) {
  if (task.status === 'deleted') return `#${task.id} 已删除`;
  if (task.archivedAt) return `#${task.id} 已归档 ${task.subject}`;
  if (task.closedAt) return `#${task.id} 已结束 ${task.subject}`;
  if (task.status === 'completed') return `#${task.id} 已完成 ${task.subject}`;
  if (task.status === 'in_progress') return `#${task.id} 进行中 ${task.activeForm || task.subject}`;
  const blocked = (task.blockedBy || []).length
    ? `（依赖 ${task.blockedBy.map((id) => `#${id}`).join('、')}）`
    : '';
  return `#${task.id} 待开始 ${task.subject}${blocked}`;
}

function planText(state) {
  const nondel = state.tasks.filter((task) => task.status !== 'deleted');
  const visible = nondel.filter((task) => !task.archivedAt);
  const done = visible.filter((task) => task.status === 'completed').length;
  const archived = nondel.length - visible.length;
  if (visible.length === 0 && archived === 0) return '当前没有任务。';
  const lines = visible.slice(0, 40).map((task) => `- ${taskLabel(task)}`);
  if (visible.length > lines.length) lines.push(`- 另有 ${visible.length - lines.length} 项未显示`);
  if (archived > 0) lines.push(`- ${archived} 项已归档`);
  return `进度 ${done}/${visible.length}${lines.length ? `\n${lines.join('\n')}` : ''}`;
}

const STALE_TODO_ASSISTANT_STEPS = 2;
const STALE_TODO_TOOL_CALLS = 3;
const STALE_TODO_REMINDER_CADENCE_STEPS = 3;

function shouldEmitStaleTodoReminder(stats) {
  if (!stats?.stale) return false;
  if (stats.assistantStepsSinceTodo < STALE_TODO_ASSISTANT_STEPS) return false;
  return (stats.assistantStepsSinceTodo - STALE_TODO_ASSISTANT_STEPS) % STALE_TODO_REMINDER_CADENCE_STEPS === 0;
}

/**
 * Attach a stale-todo reminder to the trailing toolResult of the current turn instead of
 * appending a mid-conversation `role: "system"` message.
 *
 * Providers with `supportsMidConvoSystemMessages: false` (DeepSeek, OpenCode Go, OpenRouter,
 * Z.ai, Moonshot, Gemini, etc.) collapse all `role: "system"` messages into `messages[0]`,
 * which mutates the leading system prompt on every request and invalidates 100% of prefix cache.
 * Attaching to the last `toolResult` also avoids injecting a synthetic `role: "user"` turn,
 * which would trigger DeepSeek's reasoning-content clearing across earlier assistant messages.
 */
function appendReminderToLastToolResult(messages, reminder) {
  if (!Array.isArray(messages) || messages.length === 0 || !reminder) return undefined;
  let turnStart = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      turnStart = i + 1;
      break;
    }
  }
  let targetIndex = -1;
  for (let i = messages.length - 1; i >= turnStart; i -= 1) {
    if (messages[i]?.role === 'toolResult') {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex < 0) return undefined;
  const target = messages[targetIndex];
  const existing = Array.isArray(target.content) ? target.content : [];
  const taggedReminder = `<system-reminder>\n${reminder}\n</system-reminder>`;
  const nextContent = [
    ...existing,
    { type: 'text', text: existing.length > 0 ? `\n\n${taggedReminder}` : taggedReminder },
  ];
  const nextMessages = messages.slice();
  nextMessages[targetIndex] = { ...target, content: nextContent };
  return nextMessages;
}

function analyzeTurnTodoStaleness(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { hasTurnTodo: false, assistantStepsSinceTodo: 0, nonTodoCallsSinceTodo: 0, stale: false };
  }
  let turnStart = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      turnStart = i + 1;
      break;
    }
  }
  let lastTodoIndex = -1;
  for (let i = turnStart; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'toolResult' && msg.toolName === 'todo') {
      lastTodoIndex = i;
    } else if (msg.role === 'assistant' && Array.isArray(msg.content)) {
      if (msg.content.some((block) => block?.type === 'toolCall' && block.name === 'todo')) {
        lastTodoIndex = i;
      }
    }
  }
  if (lastTodoIndex < 0) {
    return { hasTurnTodo: false, assistantStepsSinceTodo: 0, nonTodoCallsSinceTodo: 0, stale: false };
  }
  let assistantStepsSinceTodo = 0;
  let nonTodoCallsSinceTodo = 0;
  for (let i = lastTodoIndex + 1; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) continue;
    const calls = msg.content.filter((block) => block?.type === 'toolCall' && block.name !== 'todo');
    if (calls.length > 0) {
      assistantStepsSinceTodo += 1;
      nonTodoCallsSinceTodo += calls.length;
    }
  }
  const stale = assistantStepsSinceTodo >= STALE_TODO_ASSISTANT_STEPS
    || nonTodoCallsSinceTodo >= STALE_TODO_TOOL_CALLS;
  return { hasTurnTodo: true, assistantStepsSinceTodo, nonTodoCallsSinceTodo, stale };
}

function formatStaleTodoReminder(details, stats) {
  const tasks = Array.isArray(details?.tasks)
    ? details.tasks.filter((task) => task && task.status !== 'deleted' && !task.archivedAt && !task.closedAt)
    : [];
  const incomplete = tasks.filter((task) => task.status !== 'completed');
  if (incomplete.length === 0) return '';
  const active = incomplete.find((task) => task.status === 'in_progress');
  const nextPending = incomplete.find((task) => task.status === 'pending');
  const doneCount = tasks.length - incomplete.length;
  const activeDesc = active
    ? `#${active.id}「${active.activeForm || active.subject}」`
    : '无进行中步骤';
  const nextHint = active && nextPending
    ? `例如 todo(action="complete", id=${active.id}, nextId=${nextPending.id}) 或 todo(action="sync", items=[...])`
    : '例如 todo(action="sync", items=[...])';
  return [
    `[任务进度同步提醒] 你在最近 ${stats.assistantStepsSinceTodo} 轮中已连续执行 ${stats.nonTodoCallsSinceTodo} 次工具调用，但尚未更新 todo 清单（当前进度 ${doneCount}/${tasks.length}，仍停留在 ${activeDesc}）。`,
    `如果当前步骤已经完成或你已开始后续修复/步骤，请在本轮与工具调用并行调用 todo（${nextHint}）实时同步状态，避免界面进度条长时间停滞。`,
  ].join('\n');
}

function createStudioTodoExtension(durable) {
  const { defineExtension, defineTool } = durable;
  const Type = toolSchema;

  const status = Type.Union([
    Type.Literal('pending'),
    Type.Literal('in_progress'),
    Type.Literal('completed'),
  ]);
  const taskItem = Type.Object({
    id: Type.Optional(Type.Number({ minimum: 1, description: 'Existing task ID when updating with sync.' })),
    subject: Type.String({ minLength: 1, maxLength: MAX_SUBJECT_LENGTH }),
    status: Type.Optional(status),
    description: Type.Optional(Type.String({ maxLength: MAX_DESCRIPTION_LENGTH })),
    activeForm: Type.Optional(Type.String({ maxLength: MAX_ACTIVE_FORM_LENGTH })),
    blockedBy: Type.Optional(Type.Array(Type.Number({ minimum: 1 }), { maxItems: MAX_BLOCKED_BY })),
  });

  const todo = defineTool({
    name: 'todo',
    description: [
      'Maintain the live execution checklist rendered in the conversation stream and progress card.',
      'Use scope="goal" for work on the active persistent goal, including resumes; list that scope before creating tasks. Use scope="turn" for independent requests.',
      'For multi-step work (3+ steps), prefer action="sync" to publish or update the full ordered checklist in one call (or createMany with step 1 status="in_progress", and complete with nextId to advance atomically).',
      'Call todo in parallel with the first tool call of each step so progress updates immediately with zero extra turn latency. Give the active step a concise present-tense activeForm (e.g. "正在检查主题样式") so the live status stays informative.',
      'ALWAYS update todo immediately as soon as any step finishes or you move to a different item (never finish multiple checklist items without updating todo in between).',
      'Keep one task in_progress at a time, mark the final step completed before your final reply, and skip todo for simple one-step requests.',
    ].join(' '),
    parameters: Type.Object({
      scope: Type.Optional(Type.Union([Type.Literal('turn'), Type.Literal('goal')])),
      action: Type.Union([
        Type.Literal('sync'),
        Type.Literal('create'),
        Type.Literal('createMany'),
        Type.Literal('update'),
        Type.Literal('list'),
        Type.Literal('get'),
        Type.Literal('start'),
        Type.Literal('complete'),
        Type.Literal('finish'),
        Type.Literal('reopen'),
        Type.Literal('close'),
        Type.Literal('archive'),
        Type.Literal('restore'),
        Type.Literal('delete'),
        Type.Literal('clear'),
      ]),
      id: Type.Optional(Type.Number({ minimum: 1, description: 'Target task ID.' })),
      nextId: Type.Optional(Type.Number({ minimum: 1, description: 'Optional next task ID to start atomically when completing a task.' })),
      ids: Type.Optional(Type.Array(Type.Number({ minimum: 1 }), {
        maxItems: MAX_CREATE_ITEMS,
        description: 'Target IDs for archive or restore.',
      })),
      subject: Type.Optional(Type.String({ maxLength: MAX_SUBJECT_LENGTH })),
      description: Type.Optional(Type.String({ maxLength: MAX_DESCRIPTION_LENGTH })),
      activeForm: Type.Optional(Type.String({ maxLength: MAX_ACTIVE_FORM_LENGTH })),
      status: Type.Optional(status),
      blockedBy: Type.Optional(Type.Array(Type.Number({ minimum: 1 }), { maxItems: MAX_BLOCKED_BY })),
      items: Type.Optional(Type.Array(taskItem, { maxItems: MAX_CREATE_ITEMS })),
      closeReason: Type.Optional(Type.String({ maxLength: MAX_CLOSE_REASON_LENGTH })),
    }),
    replay: 'safe',
    async execute(args, api, context) {
      const conversationId = Number(api.conversationId);
      if (!Number.isSafeInteger(conversationId) || conversationId <= 0) {
        throw new Error('todo 只能在持久会话中运行');
      }
      const { details, message } = await executePlanAction(durable, api, args, applyTodoMutation, context);
      return {
        output: [{
          type: 'text',
          text: `${message}\n${planText(normalizeTodoState(details))}`,
        }],
        details,
      };
    },
  });

  return defineExtension({
    name: 'studio-todo',
    hooks: [
      durable.hook(durable.GenerationTask, {
        async beforeRequest(request, api, context) {
          if (!Array.isArray(request?.messages) || request.messages.length === 0) return undefined;
          const stats = analyzeTurnTodoStaleness(request.messages);
          if (!shouldEmitStaleTodoReminder(stats)) return undefined;
          try {
            const details = await readTodoDetails(durable, api, api.conversationId, context);
            const reminder = formatStaleTodoReminder(details, stats);
            if (!reminder) return undefined;
            const nextMessages = appendReminderToLastToolResult(request.messages, reminder);
            if (!nextMessages) return undefined;
            return { messages: nextMessages };
          } catch {
            return undefined;
          }
        },
      }),
    ],
    tools: [todo],
  });
}

module.exports = {
  TODO_DOC_KIND,
  deleteTodoHistory,
  readTodoDetails,
  readTodoHistory,
  TODO_SCHEMA_VERSION,
  analyzeTurnTodoStaleness,
  appendReminderToLastToolResult,
  applyTodoMutation,
  createStudioTodoExtension,
  emptyTodoState,
  formatStaleTodoReminder,
  normalizeTodoState,
  shouldEmitStaleTodoReminder,
};
