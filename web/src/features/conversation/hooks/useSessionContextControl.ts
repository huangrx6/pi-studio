/**
 * 会话级模型选择、上下文窗口策略与手动压缩控制。
 *
 * 从全局设置控制器（`useAppSettings`）中剥离，直接归属 `conversation` 领域：
 * 消息流式更新与压缩态不再穿透设置工作区。
 */
import { useCallback, useEffect, useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { errorText } from '../../../shared/lib/error-text';
import type { ChatMessage, ComposerAttachment } from '../../../types/chat-types';
import type { ModelOption, ModelSelection, ThinkingLevel } from '../../../types/model-types';
import { contextUsage, type ContextPolicy } from '../composer/context-usage';

type Setter<T> = Dispatch<SetStateAction<T>>;

export function useSessionContextControl({
  sessionId,
  sessionRef,
  modelSelection,
  models,
  messages,
  settingsOpen,
  compaction,
  setCompaction,
  contextPolicy,
  setContextPolicy,
  composerAttachments,
  setComposerFeedback,
  showComposerFeedback,
  writeModelSelection,
}: {
  sessionId?: string;
  sessionRef: MutableRefObject<{ id: string } | null>;
  modelSelection: ModelSelection;
  models: ModelOption[];
  messages: ChatMessage[];
  settingsOpen: boolean;
  compaction: { active: boolean; reason?: string };
  setCompaction: Setter<{ active: boolean; reason?: string }>;
  contextPolicy: ContextPolicy | null;
  setContextPolicy: Setter<ContextPolicy | null>;
  composerAttachments: ComposerAttachment[];
  setComposerFeedback: Setter<{ message: string; tone: 'info' | 'warning' } | null>;
  showComposerFeedback: (message: string, tone?: 'info' | 'warning') => void;
  writeModelSelection: (change: { modelRef: string } | { thinkingLevel: ThinkingLevel }, defaults?: boolean) => Promise<void>;
}) {
  /**
   * 当前模型的上下文窗口与自动压缩阈值。模型切换、从设置页回来、压缩状态变化时
   * 重新读取一次即可；真正的压缩判断在 Durable 里，这里只用于展示与提示。
   */
  useEffect(() => {
    if (!modelSelection.modelRef) {
      setContextPolicy(null);
      return;
    }
    let disposed = false;
    void window.piApi.contextPolicy({ modelRef: modelSelection.modelRef })
      .then((next) => { if (!disposed) setContextPolicy(next); })
      .catch(() => { if (!disposed) setContextPolicy(null); });
    return () => { disposed = true; };
  }, [modelSelection.modelRef, sessionId, settingsOpen, compaction.active, setContextPolicy]);

  /** 手动压缩：Durable 在空闲时立即应用，运行中排到下一个边界，不会丢掉当前回合。 */
  const compactContext = useCallback(async () => {
    const id = sessionRef.current?.id;
    if (!id || compaction.active) return;
    try {
      setCompaction({ active: true, reason: 'manual' });
      await window.piApi.conversationCompact({ id });
    } catch (error) {
      setCompaction({ active: false });
      showComposerFeedback(errorText(error), 'warning');
    }
  }, [compaction.active, sessionRef, setCompaction, showComposerFeedback]);

  // A previous model's policy must not label the new selection while its read is pending.
  const activeContextPolicy = contextPolicy?.modelRef === modelSelection.modelRef ? contextPolicy : null;
  // 上下文占用只从会话已有的用量读数推算，不再单独请求用量。
  const contextUsageInfo = useMemo(
    () => contextUsage(messages, activeContextPolicy?.contextWindow ?? 0),
    [messages, activeContextPolicy],
  );

  const selectModel = useCallback(async (next: string) => {
    const target = models.find((item) => item.id === next);
    if (target?.supportsImages === false && composerAttachments.some((item) => item.kind === 'image')) {
      const message = `${target.name || target.id} 不支持图片输入。请先移除输入框中的图片，再切换模型。`;
      showComposerFeedback(message);
      throw new Error(message);
    }
    setComposerFeedback(null);
    // 会话配置写入下一次请求；正在生成时也不禁用，当前回复不受影响。
    await writeModelSelection({ modelRef: next });
  }, [composerAttachments, models, setComposerFeedback, showComposerFeedback, writeModelSelection]);

  const selectThinking = useCallback(async (level: ThinkingLevel) => {
    await writeModelSelection({ thinkingLevel: level });
  }, [writeModelSelection]);

  return {
    activeContextPolicy,
    contextUsageInfo,
    compactContext,
    selectModel,
    selectThinking,
  };
}
