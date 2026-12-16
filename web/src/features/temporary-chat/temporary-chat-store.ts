import type { ChatMessage, TemporaryMountedPlugin } from '../../types/chat-types';
import { createEmptyModelSelection, type ModelSelection } from '../../types/model-types.ts';
import { errorText } from '../../shared/lib/error-text.ts';
import { normalizeComposerText } from '../conversation/composer/references.ts';
import { temporaryChatCanSubmit } from './temporary-chat-input.ts';

export type TemporaryImage = { id: string; name: string; data: string; mimeType: string };
export type TemporaryState = {
  messages: ChatMessage[];
  draft: string;
  images: TemporaryImage[];
  mountedPlugins: TemporaryMountedPlugin[];
  selection: ModelSelection;
  modelSettled: boolean;
  busy: boolean;
  error: string;
  run: number;
  autoSubmit?: boolean;
  historyStatus: 'loading' | 'failed' | 'ready';
};

const chats = new Map<string, TemporaryState>();
const listeners = new Map<string, Set<() => void>>();
const historyListeners = new Set<() => void>();
const busyListeners = new Set<() => void>();
let busyIdsSnapshot: ReadonlySet<string> = new Set();

function refreshBusySnapshot() {
  const next = new Set<string>();
  chats.forEach((state, id) => {
    if (state.busy) next.add(id);
  });
  if (next.size === busyIdsSnapshot.size && [...next].every((id) => busyIdsSnapshot.has(id))) {
    return;
  }
  busyIdsSnapshot = next;
  busyListeners.forEach((listener) => listener());
}

export function subscribeBusyTemporaryIds(listener: () => void) {
  busyListeners.add(listener);
  return () => { busyListeners.delete(listener); };
}

export function getBusyTemporaryIdsSnapshot(): ReadonlySet<string> {
  return busyIdsSnapshot;
}
const pendingSeeds = new Map<string, { draft: string; autoSubmit: boolean; mountedPlugins: TemporaryMountedPlugin[] }>();
const pendingHistory = new Set<string>();
const reading = new Map<string, symbol>();
const canvasChats = new Set<string>();
const releaseAfterReply = new Set<string>();
let listening = false;
let nextRun = 0;

function mergeMountedPlugins(
  current: readonly TemporaryMountedPlugin[] = [],
  incoming: readonly TemporaryMountedPlugin[] = [],
): TemporaryMountedPlugin[] {
  const byId = new Map<string, TemporaryMountedPlugin>();
  for (const item of current) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of incoming) {
    if (!item?.id) continue;
    const prev = byId.get(item.id);
    byId.set(item.id, {
      id: item.id,
      name: item.name || prev?.name || item.id,
      ...(item.iconDataUrl || prev?.iconDataUrl ? { iconDataUrl: item.iconDataUrl || prev?.iconDataUrl } : {}),
    });
  }
  return [...byId.values()];
}

export function seedTemporaryChat(
  id: string,
  draft: string,
  autoSubmit = false,
  mountedPlugins: TemporaryMountedPlugin[] = [],
) {
  if (chats.has(id)) {
    const existing = chats.get(id)!;
    updateTemporary(id, {
      draft,
      autoSubmit,
      mountedPlugins: mergeMountedPlugins(existing.mountedPlugins, mountedPlugins),
    });
  } else {
    pendingSeeds.set(id, { draft, autoSubmit, mountedPlugins: mergeMountedPlugins([], mountedPlugins) });
  }
}

export function prepareTemporaryHistory(id: string) {
  if (!chats.has(id)) pendingHistory.add(id);
}

export function subscribeTemporaryHistory(listener: () => void) {
  historyListeners.add(listener);
  return () => { historyListeners.delete(listener); };
}

function historyChanged() {
  historyListeners.forEach(listener => listener());
}

export function temporaryState(id: string, selection: ModelSelection) {
  if (!chats.has(id)) {
    const seed = pendingSeeds.get(id);
    pendingSeeds.delete(id);
    chats.set(id, {
      messages: [],
      draft: seed?.draft ?? '',
      images: [],
      mountedPlugins: seed?.mountedPlugins ?? [],
      selection,
      modelSettled: Boolean(selection.modelRef),
      busy: false,
      error: '',
      run: 0,
      autoSubmit: seed?.autoSubmit ?? false,
      historyStatus: pendingHistory.delete(id) ? 'loading' : 'ready',
    });
  }
  if (!listening) {
    listening = true;
    window.piApi.onTemporary(event => {
      if (event.type === 'done' || event.type === 'title' || event.type === 'archived') {
        historyChanged();
        return;
      }
      if (event.type === 'deleted') {
        evictTemporaryChat(event.id);
        historyChanged();
        return;
      }
      if (event.type === 'plugins') {
        const state = chats.get(event.id);
        if (state) updateTemporary(event.id, { mountedPlugins: event.mountedPlugins || [] });
        return;
      }
      if (event.type === 'message' && event.message?.role === 'user') historyChanged();
      const state = chats.get(event.id);
      if (!state) return;
      if (event.type === 'error') {
        updateTemporary(event.id, { error: event.message || '临时回复未完成' });
        return;
      }
      const message = event.message;
      if (!message) return;
      const messages = [...state.messages];
      let index = messages.findIndex(item => item.role === message.role && item.timestamp === message.timestamp);
      if (message.role === 'user' && index < 0) index = messages.findIndex(item => item.role === 'user' && (item.timestamp ?? 0) < 0);
      if (index < 0) messages.push(message);
      else messages[index] = message;
      updateTemporary(event.id, { messages });
    });
  }
  return chats.get(id)!;
}

export async function loadTemporaryRecord(id: string) {
  if (reading.has(id) || chats.get(id)?.historyStatus !== 'loading') return;
  const token = Symbol();
  reading.set(id, token);
  try {
    const record = await window.piApi.temporaryRead(id);
    if (!record) throw new Error('找不到这条临时对话。');
    let selection: ModelSelection;
    try {
      selection = await window.piApi.temporaryModel({ modelRef: record.modelRef, thinkingLevel: record.thinkingLevel });
    } catch (error) {
      selection = { ...createEmptyModelSelection(), modelRef: record.modelRef, label: record.modelRef,
        thinkingLevel: record.thinkingLevel, unavailable: true, unavailableReason: errorText(error) };
    }
    if (reading.get(id) === token) {
      updateTemporary(id, {
        messages: record.messages,
        mountedPlugins: record.mountedPlugins ?? [],
        selection,
        modelSettled: true,
        historyStatus: 'ready',
        error: '',
      });
    }
  } catch (error) {
    if (reading.get(id) === token) updateTemporary(id, { historyStatus: 'failed', modelSettled: true, error: errorText(error) });
  } finally {
    if (reading.get(id) === token) reading.delete(id);
  }
}

export function evictTemporaryChat(id: string) {
  chats.delete(id);
  pendingSeeds.delete(id);
  pendingHistory.delete(id);
  reading.delete(id);
  releaseAfterReply.delete(id);
  refreshBusySnapshot();
  listeners.get(id)?.forEach(listener => listener());
}

export function peekTemporary(id: string) { return chats.get(id); }
export function subscribeTemporary(id: string, listener: () => void) {
  if (!listeners.has(id)) listeners.set(id, new Set());
  listeners.get(id)!.add(listener);
  return () => {
    const current = listeners.get(id);
    current?.delete(listener);
    if (!current?.size) listeners.delete(id);
  };
}
export function updateTemporary(id: string, patch: Partial<TemporaryState>) {
  const current = chats.get(id);
  if (!current) return;
  const next = { ...current, ...patch };
  chats.set(id, next);
  if (next.busy !== current.busy) refreshBusySnapshot();
  listeners.get(id)?.forEach(listener => listener());
}

function releaseTemporary(id: string) {
  reading.delete(id);
  pendingSeeds.delete(id);
  pendingHistory.delete(id);
  releaseAfterReply.delete(id);
  if (chats.delete(id)) {
    refreshBusySnapshot();
    void window.piApi.temporaryClose(id).catch(() => {});
  }
}

function leaveCanvas(id: string) {
  if (canvasChats.has(id)) return;
  const state = chats.get(id);
  if (state?.busy) releaseAfterReply.add(id);
  else if (!state?.draft && !state?.images.length) releaseTemporary(id);
}

export function retainTemporaryCanvas(id: string) {
  canvasChats.add(id);
  releaseAfterReply.delete(id);
  return () => {
    canvasChats.delete(id);
    // React can reattach the same surface within this commit.
    queueMicrotask(() => leaveCanvas(id));
  };
}

export async function unmountTemporaryPlugin(id: string, pluginId: string) {
  const state = chats.get(id);
  if (!state) return;
  const next = state.mountedPlugins.filter((plugin) => plugin.id !== pluginId);
  const escapedId = encodeURIComponent(pluginId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rawEscapedId = pluginId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokenPattern = new RegExp(`\\$\\[plugin:(?:${escapedId}|${rawEscapedId})\\|[^\\]\\r\\n|]+\\]\\s*`, 'gu');
  const nextDraft = state.draft ? state.draft.replace(tokenPattern, '') : state.draft;
  updateTemporary(id, { mountedPlugins: next, draft: nextDraft });
  if (state.messages.length > 0 && window.piApi?.temporarySetPlugins) {
    try {
      const res = await window.piApi.temporarySetPlugins(id, next.map((plugin) => plugin.id));
      if (chats.has(id)) updateTemporary(id, { mountedPlugins: res.mountedPlugins });
    } catch (error) {
      if (chats.has(id)) updateTemporary(id, { error: errorText(error) });
    }
  }
}

export async function sendTemporary(id: string) {
  const state = chats.get(id);
  if (!state || state.historyStatus !== 'ready' || !temporaryChatCanSubmit({
    draft: state.draft,
    imageCount: state.images.length,
    modelRef: state.selection.modelRef,
    unavailable: state.selection.unavailable,
    busy: state.busy,
  })) return;
  const text = normalizeComposerText(state.draft);
  const run = ++nextRun;
  const stamp = -Date.now();
  const message: ChatMessage = { role: 'user', timestamp: stamp, content: [{ type: 'text', text }, ...state.images.map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType }))] };
  updateTemporary(id, { busy: true, error: '', draft: '', images: [], run, messages: [...state.messages, message] });
  try {
    await window.piApi.temporaryPrompt({
      id,
      text,
      images: state.images,
      modelRef: state.selection.modelRef,
      thinkingLevel: state.selection.thinkingLevel,
      mountedPlugins: state.mountedPlugins.map((plugin) => plugin.id),
    });
  } catch (error) {
    const current = chats.get(id);
    if (!current || current.run !== run) return;
    const accepted = !current.messages.some(item => item.timestamp === stamp);
    updateTemporary(id, { error: errorText(error), ...(!accepted ? { messages: current.messages.filter(item => item.timestamp !== stamp), draft: current.draft || state.draft, images: current.images.length ? current.images : state.images } : {}) });
  } finally {
    if (chats.get(id)?.run === run) {
      updateTemporary(id, { busy: false });
      if (releaseAfterReply.delete(id)) leaveCanvas(id);
    }
    historyChanged();
  }
}
