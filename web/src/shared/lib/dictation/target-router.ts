/**
 * 多面板安全文本注入路由器（TargetRouter）。
 *
 * 设计要点：
 *  - 在按下听写热键的瞬间锁定 TargetSnapshot，防止等待转写期间焦点飘移导致插错地方。
 *  - Composer：走 ComposerEditorHandle.replaceSelection，保护 @ / 原子引用芯片与撤销栈。
 *  - Terminal：走安全粘贴回调，强禁自动追加回车，防止口述误执行 Shell 命令。
 *  - 原生 Input/Textarea：拒绝密码框/只读框，同步触发 React 受控输入事件。
 *  - 只读区域 / 沙箱 iframe：降级复制到剪贴板，并支持一键回填到项目线程 Composer。
 */

export type DictationTargetKind = 'composer' | 'terminal' | 'editor' | 'native-input' | 'contenteditable' | 'readonly';

export type DictationInsertionHandle = {
  kind: Exclude<DictationTargetKind, 'native-input' | 'contenteditable' | 'readonly'>;
  isVisible?: () => boolean;
  insert: (text: string) => { inserted: boolean; replaceLast?: (nextText: string) => boolean; undo?: () => boolean };
};

export type DictationTargetSnapshot =
  | { kind: 'adapter'; adapterKind: DictationInsertionHandle['kind']; handle: DictationInsertionHandle; element?: HTMLElement | null }
  | { kind: 'native-input'; element: HTMLInputElement | HTMLTextAreaElement; start: number; end: number }
  | { kind: 'contenteditable'; element: HTMLElement; range: Range | null }
  | { kind: 'readonly' };

export type DictationDeliveryOutcome = {
  delivered: boolean;
  fallbackCopied: boolean;
  targetKind: DictationTargetKind;
  replaceWithRaw?: (rawText: string) => boolean;
  undo?: () => boolean;
};

const targetRegistry = new WeakMap<HTMLElement, DictationInsertionHandle>();
let primaryComposerFallback: DictationInsertionHandle | null = null;

export function registerDictationTarget(element: HTMLElement | null, handle: DictationInsertionHandle): () => void {
  if (!element) return () => {};
  targetRegistry.set(element, handle);
  return () => {
    if (targetRegistry.get(element) === handle) targetRegistry.delete(element);
  };
}

export function registerPrimaryComposerFallback(handle: DictationInsertionHandle | null): () => void {
  primaryComposerFallback = handle;
  return () => {
    if (primaryComposerFallback === handle) primaryComposerFallback = null;
  };
}

/** 中英文智能拼接空格：英文/数字相邻时自动补 1 个空格，中文之间不加多余空格。 */
export function smartJoinInsertion(beforeChar: string, text: string, afterChar = ''): string {
  if (!text) return '';
  const needsLeadingSpace = Boolean(beforeChar)
    && /[A-Za-z0-9]$/u.test(beforeChar)
    && /^[A-Za-z0-9]/u.test(text);
  const needsTrailingSpace = Boolean(afterChar)
    && /[A-Za-z0-9]$/u.test(text)
    && /^[A-Za-z0-9]/u.test(afterChar);
  return `${needsLeadingSpace ? ' ' : ''}${text}${needsTrailingSpace ? ' ' : ''}`;
}

/** 清理发往终端的文本：绝不带尾随换行（防止自动执行命令）。 */
export function sanitizeTerminalDictation(text: string): string {
  return text.replace(/[\r\n]+$/gu, '').replace(/\r\n?/gu, '\n');
}

function findRegisteredEntry(node: Element | null): { element: HTMLElement; handle: DictationInsertionHandle } | null {
  let current: Element | null = node;
  while (current) {
    if (current instanceof HTMLElement) {
      const registered = targetRegistry.get(current);
      if (registered) return { element: current, handle: registered };
    }
    current = current.parentElement;
  }
  return null;
}

export function getDictationTargetElement(snapshot: DictationTargetSnapshot | null | undefined): HTMLElement | null {
  if (!snapshot || snapshot.kind === 'readonly') return null;
  return snapshot.element ?? null;
}

function isWritableNativeInput(element: Element | null): element is HTMLInputElement | HTMLTextAreaElement {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) {
    // Monaco 内部使用隐藏 <textarea class="inputarea"> 接管键盘，未注册可写适配器时严禁强改 value（如只读 Diff 视图）
    if (element.classList.contains('inputarea') && element.closest('.monaco-editor')) return false;
    return !element.disabled && !element.readOnly && element.dataset.noDictation !== 'true';
  }
  if (element instanceof HTMLInputElement) {
    const blockedTypes = new Set([
      'password', 'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'hidden',
    ]);
    if (blockedTypes.has(element.type.toLowerCase())) return false;
    return !element.disabled && !element.readOnly && element.dataset.noDictation !== 'true';
  }
  return false;
}

export function describeDictationTarget(snapshot: DictationTargetSnapshot | null | undefined): string {
  if (!snapshot || snapshot.kind === 'readonly') return '剪贴板';
  if (snapshot.kind === 'adapter') {
    if (snapshot.adapterKind === 'composer') return '对话输入框';
    if (snapshot.adapterKind === 'terminal') return '终端';
    if (snapshot.adapterKind === 'editor') return '代码编辑器';
  }
  return '当前输入框';
}

export function captureDictationTarget(options?: {
  preferElement?: HTMLElement | null;
  preferPrimaryComposer?: boolean;
  fallbackVisibleComposer?: boolean;
}): DictationTargetSnapshot {
  const active = options?.preferElement || document.activeElement;
  if (typeof Element !== 'undefined' && active instanceof Element) {
    const registered = findRegisteredEntry(active);
    if (registered) {
      return { kind: 'adapter', adapterKind: registered.handle.kind, handle: registered.handle, element: registered.element };
    }
    if (isWritableNativeInput(active)) {
      const start = active.selectionStart ?? active.value.length;
      const end = active.selectionEnd ?? start;
      return { kind: 'native-input', element: active, start, end };
    }
    if (active instanceof HTMLElement && active.isContentEditable && active.dataset.noDictation !== 'true') {
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 && active.contains(selection.anchorNode)
        ? selection.getRangeAt(0).cloneRange()
        : null;
      return { kind: 'contenteditable', element: active, range };
    }
  }
  if (options?.preferPrimaryComposer && primaryComposerFallback) {
    return { kind: 'adapter', adapterKind: primaryComposerFallback.kind, handle: primaryComposerFallback };
  }
  const hasOpenModal = typeof document !== 'undefined' && Boolean(document.querySelector('dialog[open]'));
  if (!hasOpenModal && options?.fallbackVisibleComposer !== false && primaryComposerFallback?.isVisible?.()) {
    return { kind: 'adapter', adapterKind: primaryComposerFallback.kind, handle: primaryComposerFallback };
  }
  return { kind: 'readonly' };
}

function setNativeInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
  caret: number,
) {
  const proto = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(element, nextValue);
  else element.value = nextValue;
  element.focus();
  element.setSelectionRange(caret, caret);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

export async function deliverDictatedText(
  snapshot: DictationTargetSnapshot,
  text: string,
): Promise<DictationDeliveryOutcome> {
  if (!text) return { delivered: false, fallbackCopied: false, targetKind: 'readonly' };

  if (snapshot.kind === 'adapter') {
    const payload = snapshot.adapterKind === 'terminal' ? sanitizeTerminalDictation(text) : text;
    if (!payload) return { delivered: false, fallbackCopied: false, targetKind: snapshot.adapterKind };
    const result = snapshot.handle.insert(payload);
    if (result.inserted) {
      return {
        delivered: true,
        fallbackCopied: false,
        targetKind: snapshot.adapterKind,
        replaceWithRaw: result.replaceLast,
        undo: result.undo,
      };
    }
  }

  if (snapshot.kind === 'native-input' && snapshot.element.isConnected && isWritableNativeInput(snapshot.element)) {
    const el = snapshot.element;
    const prevValue = el.value;
    const start = Math.min(snapshot.start, prevValue.length);
    const end = Math.min(Math.max(start, snapshot.end), prevValue.length);
    const before = prevValue.slice(0, start);
    const after = prevValue.slice(end);
    const joined = smartJoinInsertion(before.slice(-1), text, after.slice(0, 1));
    const nextValue = `${before}${joined}${after}`;
    const caret = before.length + joined.length;
    setNativeInputValue(el, nextValue, caret);
    return {
      delivered: true,
      fallbackCopied: false,
      targetKind: 'native-input',
      replaceWithRaw: (rawText) => {
        if (!el.isConnected) return false;
        const rawJoined = smartJoinInsertion(before.slice(-1), rawText, after.slice(0, 1));
        setNativeInputValue(el, `${before}${rawJoined}${after}`, before.length + rawJoined.length);
        return true;
      },
      undo: () => {
        if (!el.isConnected) return false;
        setNativeInputValue(el, prevValue, end);
        return true;
      },
    };
  }

  if (snapshot.kind === 'contenteditable' && snapshot.element.isConnected && snapshot.element.isContentEditable) {
    const el = snapshot.element;
    el.focus();
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      if (snapshot.range) {
        selection.addRange(snapshot.range);
      } else {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        selection.addRange(range);
      }
      const activeRange = selection.getRangeAt(0);
      activeRange.deleteContents();
      const textNode = document.createTextNode(text);
      activeRange.insertNode(textNode);
      activeRange.setStartAfter(textNode);
      activeRange.collapse(true);
      selection.removeAllRanges();
      selection.addRange(activeRange);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        delivered: true,
        fallbackCopied: false,
        targetKind: 'contenteditable',
        replaceWithRaw: (rawText) => {
          if (!textNode.isConnected) return false;
          textNode.textContent = rawText;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        },
        undo: () => {
          if (!textNode.isConnected) return false;
          textNode.remove();
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        },
      };
    }
  }

  // 只读区域或未聚焦兜底：复制到剪贴板，不丢用户心血
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    copied = false;
  }
  return {
    delivered: false,
    fallbackCopied: copied,
    targetKind: 'readonly',
  };
}

export function insertIntoPrimaryComposerFallback(text: string): boolean {
  if (!primaryComposerFallback || !text) return false;
  return primaryComposerFallback.insert(text).inserted;
}
