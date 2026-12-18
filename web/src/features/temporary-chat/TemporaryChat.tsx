import { PageLoading } from '../../shared/ui/PageLoading';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUp, ImagePlus, Mic, Package, Square, X } from 'lucide-react';
import { useDictation } from '../speech/DictationProvider';
import { InlineDictationBar } from '../speech/InlineDictationBar';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { ChatMessageView } from '../conversation/transcript/ChatMessage';
import { AssistantTurnView } from '../conversation/transcript/AssistantTurn';
import { NarrativeLiveStatus } from '../conversation/transcript/NarrativeWorkstream';
import { groupTranscript } from '../conversation/transcript/turn-content';
import { ConversationOutline } from '../conversation/outline/ConversationOutline';
import { outlineFromMessages } from '../conversation/outline/outline-model';
import { AttachmentStrip } from '../conversation/composer/AttachmentStrip';
import { ComposerImageAttachment } from '../conversation/composer/ComposerImageAttachment';
import { ComposerFeedback } from '../conversation/composer/ComposerFeedback';
import { ComposerEditor, type ComposerEditorHandle } from '../conversation/composer/ComposerEditor';
import { ComposerSuggestions } from '../conversation/composer/ComposerSuggestions';
import { composerCapabilityCategories, composerMenuAt, type ComposerMenuState } from '../conversation/composer/composer-menu';
import { composerKeyAction } from '../conversation/composer/composer-submit';
import { formatCapabilityReference, insertComposerToken } from '../conversation/composer/references';
import { useComposerSuggestions } from '../conversation/composer/useComposerSuggestions';
import { ScratchModelPicker } from './ScratchModelPicker';
import { ModelPickerContext } from '../models/model-picker-context';
import { createEmptyModelSelection, type ThinkingLevel } from '../../types/model-types';
import type { StepCollapse, StepDisplay } from '../../shared/lib/preferences';
import { loadTemporaryRecord, peekTemporary, sendTemporary, subscribeTemporary, temporaryState, unmountTemporaryPlugin, updateTemporary, type TemporaryImage } from './temporary-chat-store';
import { temporaryChatCanSubmit, temporaryChatEnterAction } from './temporary-chat-input';
import { isNearBottom, nestedScrollableConsumesWheel, resolveLiveFollow } from '../conversation/transcript/chat-scroll.ts';
import { errorText } from '../../shared/lib/error-text';
import typewriter from '../../shell/spatial/assets/covers/typewriter.webp';
import { useToast } from '../../shared/ui/Toast';
import './styles/temporary-chat-canvas.css';

const initialSelection = createEmptyModelSelection();
const EMPTY_COMMANDS: ReadonlySet<string> = new Set();
const TEMPORARY_MENU_KINDS = ['capability', 'secret'] as const;

export function TemporaryChat({ id, savedScroll, layoutReady, onScrollPosition, stepDisplay = 'standard', stepCollapse = 'after-answer' }: {
  id: string;
  savedScroll?: number; layoutReady?: boolean; onScrollPosition?: (top:number)=>void;
  stepDisplay?: StepDisplay;
  stepCollapse?: StepCollapse;
}) {
  const { onManage } = useContext(ModelPickerContext);
  const toast = useToast();
  const state = useSyncExternalStore(listener => subscribeTemporary(id, listener), () => temporaryState(id, initialSelection));
  const upload = useRef<HTMLInputElement>(null), scroll = useRef<HTMLDivElement>(null);
  const dictation = useDictation();
  const composerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ComposerEditorHandle>(null);
  const isInlineDictating = Boolean(
    dictation?.isActive
    && dictation.activeTargetElement
    && composerRef.current?.contains(dictation.activeTargetElement),
  );
  const dictationMode = isInlineDictating
    ? (dictation?.phase === 'transcribing' || dictation?.phase === 'cleaning' ? 'processing' : 'listening')
    : undefined;
  const wasInlineDictatingRef = useRef(false);
  useEffect(() => {
    if (wasInlineDictatingRef.current && !isInlineDictating) {
      window.requestAnimationFrame(() => editorRef.current?.focus());
    }
    wasInlineDictatingRef.current = isInlineDictating;
  }, [isInlineDictating]);
  const composingRef = useRef(false);
  const [composerMenu, setComposerMenu] = useState<ComposerMenuState | null>(null);
  const [composerMenuIndex, setComposerMenuIndex] = useState(0);
  const suggestions = useComposerSuggestions(composerMenu, '', undefined, { temporary: true });
  const choosingCapabilityCategory = composerMenu?.kind === 'capability' && !composerMenu.capabilityType;
  const composerOptionsCount = choosingCapabilityCategory
    ? composerCapabilityCategories.length
    : suggestions.mentions.length;
  const following = useRef(true), picking = useRef(false);
  const programmedScrollTop = useRef<number | null>(null);
  const lastScrollTop = useRef(0);
  const pendingPosition = useRef<{ report: (top: number) => void; top: number }>();
  const positionTimer = useRef<ReturnType<typeof setTimeout>>();
  function flushPosition() {
    clearTimeout(positionTimer.current);
    const pending = pendingPosition.current;
    pendingPosition.current = undefined;
    if (pending) pending.report(pending.top);
  }
  useLayoutEffect(() => {
    window.addEventListener('pagehide', flushPosition);
    return () => {
      window.removeEventListener('pagehide', flushPosition);
      flushPosition();
    };
  }, [id]);
  const initializingModel = useRef(false), modelRequest = useRef(0);
  const modelOwnerActive = useRef(false);
  useEffect(() => {
    modelOwnerActive.current = true;
    return () => { modelOwnerActive.current = false; };
  }, []);
  function ownsModelRequest(request: number) {
    return modelOwnerActive.current && request === modelRequest.current;
  }
  const [atBottom, setAtBottom] = useState(true);
  const [stopping, setStopping] = useState(false);
  const [outlineActive, setOutlineActive] = useState(0);
  const { turns, results: toolResults } = useMemo(() => groupTranscript(state.messages), [state.messages]);
  const outlineItems = useMemo(() => outlineFromMessages(state.messages, 0).items, [state.messages]);
  const tailTurn = turns.at(-1);

  useEffect(() => {
    setOutlineActive((current) => {
      if (!outlineItems.length) return 0;
      if (following.current) return outlineItems.length - 1;
      return Math.min(current, outlineItems.length - 1);
    });
  }, [outlineItems.length]);

  function syncOutlineFromScroll(node: HTMLDivElement, nearBottom: boolean) {
    if (!outlineItems.length) return;
    if (nearBottom) {
      setOutlineActive(outlineItems.length - 1);
      return;
    }
    const anchors = node.querySelectorAll<HTMLElement>('[data-temp-outline-index]');
    if (!anchors.length) return;
    const viewportTop = node.getBoundingClientRect().top + 36;
    let active = 0;
    for (const anchor of anchors) {
      const idx = Number(anchor.dataset.tempOutlineIndex);
      if (!Number.isFinite(idx)) continue;
      if (anchor.getBoundingClientRect().top <= viewportTop) active = idx;
      else break;
    }
    setOutlineActive(active);
  }

  function jumpToOutline(index: number) {
    const node = scroll.current;
    if (!node) return;
    pauseFollow();
    setOutlineActive(index);
    const target = node.querySelector<HTMLElement>(`[data-temp-outline-index="${index}"]`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const images = useMemo(
    () => state.images.map((image) => ({
      src: `data:${image.mimeType};base64,${image.data}`,
      alt: image.name,
    })),
    [state.images],
  );
  useEffect(() => {
    setComposerMenu(null);
    setComposerMenuIndex(0);
  }, [id]);
  useEffect(() => {
    setComposerMenuIndex(index => (composerOptionsCount > 0 ? Math.min(index, composerOptionsCount - 1) : 0));
  }, [composerOptionsCount]);
  useEffect(() => {
    if (state.historyStatus === 'loading') void loadTemporaryRecord(id);
  }, [id, state.historyStatus]);
  useEffect(() => {
    if (state.historyStatus !== 'ready' || state.selection.modelRef || initializingModel.current) return;
    initializingModel.current = true;
    const request = ++modelRequest.current;
    void window.piApi.temporaryModel()
      .then(next => { if (ownsModelRequest(request)) updateTemporary(id, { selection: next, modelSettled: true }); })
      .catch(error => { if (ownsModelRequest(request)) updateTemporary(id, { modelSettled: true, error: errorText(error) }); })
      .finally(() => { initializingModel.current = false; });
  }, [id, state.historyStatus, state.selection.modelRef]);
  useEffect(() => {
    if (!state.autoSubmit || !state.draft.trim() || state.busy || !state.selection.modelRef || state.selection.unavailable) return;
    updateTemporary(id, { autoSubmit: false });
    void sendTemporary(id);
  }, [id, state.autoSubmit, state.busy, state.draft, state.selection.modelRef, state.selection.unavailable]);
  function pinToBottom() {
    const node = scroll.current;
    if (!node || !following.current) return;
    const target = Math.max(0, node.scrollHeight - node.clientHeight);
    if (Math.abs(node.scrollTop - target) > 0.5) {
      node.scrollTop = target;
      programmedScrollTop.current = node.scrollTop;
    } else {
      programmedScrollTop.current = null;
    }
    lastScrollTop.current = node.scrollTop;
    setAtBottom(true);
  }
  function resumeFollow() {
    following.current = true;
    pinToBottom();
  }
  function pauseFollow() {
    following.current = false;
    programmedScrollTop.current = null;
  }
  function onTranscriptScroll(node: HTMLDivElement) {
    const top = node.scrollTop;
    const pinned = programmedScrollTop.current !== null && Math.abs(top - programmedScrollTop.current) <= 1.5;
    const nearBottom = isNearBottom(node);
    if (!pinned) {
      const nextFollow = resolveLiveFollow(following.current, lastScrollTop.current, node);
      if (nextFollow !== following.current) {
        if (nextFollow) following.current = true;
        else pauseFollow();
      }
    }
    programmedScrollTop.current = null;
    lastScrollTop.current = top;
    setAtBottom(following.current || nearBottom);
    syncOutlineFromScroll(node, following.current || nearBottom);
    if (layoutReady && state.historyStatus === 'ready' && node.clientHeight > 0 && !pinned && onScrollPosition) {
      pendingPosition.current = { report: onScrollPosition, top: nearBottom ? -1 : top };
      clearTimeout(positionTimer.current);
      positionTimer.current = setTimeout(flushPosition, 160);
    }
  }
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    following.current = savedScroll === undefined || savedScroll < 0;
    programmedScrollTop.current = null;
    if (following.current) pinToBottom();
    else if (layoutReady && state.historyStatus === 'ready') { node.scrollTop = savedScroll!; lastScrollTop.current = node.scrollTop; }

    // Observe real size changes, including streaming text, images and panel resizes.
    // Pin synchronously inside ResizeObserver (before paint) so newly streamed lines
    // never push the bottom status bar down for one frame before rAF snaps it back.
    const observer = new ResizeObserver(() => {
      if (following.current) {
        pinToBottom();
      } else if (isNearBottom(node, 1)) {
        resumeFollow();
      } else {
        setAtBottom(isNearBottom(node));
      }
    });
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => { observer.disconnect(); };
  }, [id, state.historyStatus, layoutReady]);
  async function addImages(files: File[]) {
    if (picking.current || state.historyStatus !== 'ready' || state.busy) return;
    picking.current = true;
    try {
      if (!state.selection.modelRef || state.selection.unavailable) {
        throw new Error('请先选择可用模型，再添加图片。');
      }
      if (files.length > 0 && state.selection.supportsImages === false) {
        throw new Error(`${state.selection.label || '当前模型'} 不支持图片输入。请切换到支持图片的模型后再添加图片。`);
      }
      const current = temporaryState(id, initialSelection);
      if (current.images.length + files.length > 8) throw new Error('最多添加 8 张图片');
      const images: TemporaryImage[] = [];
      for (const file of files) {
        if (!['image/png','image/jpeg','image/webp','image/gif'].includes(file.type)) throw new Error('请添加 PNG、JPEG、WebP 或 GIF 图片');
        if (file.size > 10*1024*1024) throw new Error('单张图片不能超过 10 MB');
        const data = await new Promise<string>((resolve,reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('图片读取失败')); reader.readAsDataURL(file); });
        images.push({ id: crypto.randomUUID(), name: file.name, mimeType: file.type, data });
      }
      const latest = peekTemporary(id); if (!latest) return;
      updateTemporary(id, { images: [...latest.images,...images], error: '' });
    } catch (err) { updateTemporary(id, { error: errorText(err) }); }
    finally { picking.current = false; }
  }
  async function chooseModel(modelRef: string, thinkingLevel?: ThinkingLevel) {
    const request = ++modelRequest.current;
    const next = await window.piApi.temporaryModel({ modelRef, thinkingLevel }).catch(error => {
      if (ownsModelRequest(request)) updateTemporary(id, { modelSettled: true });
      throw error;
    });
    if (!ownsModelRequest(request)) return;
    const latest = peekTemporary(id);
    if (latest?.images.length && next.supportsImages === false) {
      throw new Error(`${next.label || next.modelRef} 不支持图片输入。请先移除图片，再切换模型。`);
    }
    const changed = Boolean(latest && (
      latest.selection.modelRef !== next.modelRef
      || latest.selection.thinkingLevel !== next.thinkingLevel
    ));
    updateTemporary(id, { selection: next, modelSettled: true, error: '' });
    if (latest?.busy && changed) {
      toast.info('已切换模型，当前回复不受影响，将在下一轮生效');
    }
  }
  async function stop() {
    if (stopping) return;
    setStopping(true);
    try {
      await window.piApi.temporaryStop(id);
      updateTemporary(id, { error: '' });
    } catch (error) {
      updateTemporary(id, { error: errorText(error) });
    } finally {
      setStopping(false);
    }
  }
  function updateComposerMenu(value: string, caret: number) {
    setComposerMenu(previous => {
      const next = composerMenuAt(value, caret, previous, { kinds: TEMPORARY_MENU_KINDS });
      if (!next) return null;
      if (previous?.kind !== next.kind || previous.start !== next.start) {
        setComposerMenuIndex(0);
      }
      return next;
    });
  }
  function moveWithinMcpMenu(server: ComposerMenuState['mcpServer'], query: string) {
    if (!composerMenu) return;
    const { start, end } = composerMenu;
    const caret = start + 1 + query.length;
    const editor = editorRef.current;
    if (composerMenu.query !== query && editor) {
      editor.replaceText(editor.value.slice(0, start + 1) + query + editor.value.slice(end), caret);
    }
    setComposerMenu({ ...composerMenu, mcpServer: server, query, end: caret });
    setComposerMenuIndex(0);
    editor?.focus();
  }
  function openMcpMethods(index: number) {
    const item = suggestions.mentions[index];
    if (composerMenu?.capabilityType === 'mcp' && item?.type === 'mcp-server') {
      moveWithinMcpMenu({ id: item.id, name: item.name, parentQuery: composerMenu.query }, '');
    }
  }
  function backInCapabilityMenu() {
    if (composerMenu?.kind !== 'capability') return;
    if (composerMenu.mcpServer) {
      moveWithinMcpMenu(undefined, composerMenu.mcpServer.parentQuery);
      return;
    }
    setComposerMenu({ ...composerMenu, capabilityType: undefined });
    setComposerMenuIndex(0);
  }
  function selectComposerOption(index: number) {
    const menu = composerMenu;
    if (!menu) return;
    if (menu.kind === 'capability' && !menu.capabilityType) {
      const category = composerCapabilityCategories[index];
      if (!category) return;
      setComposerMenu({ ...menu, capabilityType: category.type });
      setComposerMenuIndex(0);
      return;
    }
    const mention = suggestions.mentions[index];
    if (!mention || 'path' in mention || mention.type === 'agent') return;
    const token = mention.type === 'secret' ? `{{secret:${mention.name}}}` : formatCapabilityReference(mention);
    const editor = editorRef.current;
    const insertion = insertComposerToken(editor?.value ?? state.draft, menu.start, menu.end, token);
    if (editor) {
      editor.focus();
      editor.replaceText(insertion.text, insertion.caret);
    } else {
      updateTemporary(id, { draft: insertion.text });
    }
    setComposerMenu(null);
    setComposerMenuIndex(0);
  }
  const hasUsableModel = Boolean(state.selection.modelRef) && !state.selection.unavailable;
  const submissionState = {
    draft: state.draft,
    imageCount: state.images.length,
    modelRef: state.selection.modelRef,
    unavailable: state.selection.unavailable,
    busy: state.busy,
  };
  const canSubmit = temporaryChatCanSubmit(submissionState);
  if (state.historyStatus === 'loading') return <PageLoading>正在读取临时对话…</PageLoading>;
  if (state.historyStatus === 'failed') return <section className="temporary-empty" aria-label="读取临时对话">
    <p role="alert">{state.error}</p>
    <button type="button" className="secondary-button" onClick={() => updateTemporary(id, { historyStatus: 'loading', error: '' })}>重试</button>
  </section>;
  return <section className={`temporary-chat${state.messages.length ? '' : ' is-empty'}`} aria-label="临时聊天" onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void addImages([...event.dataTransfer.files]); } }}>
    <div className="transcript-viewport">
      <div className="temporary-scroll" ref={scroll}
        onWheel={event => {
          if (event.deltaY < 0 && !nestedScrollableConsumesWheel(event.target, event.currentTarget, event.deltaY)) pauseFollow();
        }}
        onTouchMove={pauseFollow}
        onScroll={event => onTranscriptScroll(event.currentTarget)}>
        <div className="chat-column">
          {!state.messages.length && (
            <div className="temporary-empty-hero">
              <img src={typewriter} width="132" height="92" alt="" draggable={false} />
              <h1>临时对话</h1>
              <p>发送后自动保存为草稿，随时可以接着聊。</p>
            </div>
          )}
          {state.messages.length > 0 && <div className="messages temporary-messages">
            {(() => {
              let userTurnIndex = 0;
              return turns.map((turn, index) => {
                if (turn.kind === 'user') {
                  const outlineIndex = userTurnIndex++;
                  return (
                    <div key={`user:${turn.message.timestamp}:${index}`} data-temp-outline-index={outlineIndex}>
                      <ChatMessageView message={turn.message} />
                    </div>
                  );
                }
                const previousTurn = turns[index - 1];
                return <AssistantTurnView
                  key={`assistant:${index}`}
                  messages={turn.messages}
                  toolResults={toolResults}
                  startedAt={previousTurn?.kind === 'user' ? previousTurn.message.timestamp : undefined}
                  busy={state.busy && turn === tailTurn}
                  stepDisplay={stepDisplay}
                  stepCollapse={stepCollapse}
                />;
              });
            })()}
            {state.busy && tailTurn?.kind === 'user' && <NarrativeLiveStatus startedAt={tailTurn.message.timestamp} />}
          </div>}
        </div>
      </div>
      {!atBottom && <JumpToLatestButton onClick={resumeFollow} />}
      {outlineItems.length > 1 && (
        <ConversationOutline
          items={outlineItems}
          activeIndex={outlineActive}
          onJump={jumpToOutline}
        />
      )}
    </div>
    <div className="temporary-composer-dock">
      <div className="composer-wrap">
        {composerMenu && <ComposerSuggestions
          menu={composerMenu}
          commandOptions={suggestions.commandOptions}
          mentionOptions={suggestions.mentions}
          loading={suggestions.loading}
          error={suggestions.error || ''}
          activeIndex={composerMenuIndex}
          workspace=""
          onHover={setComposerMenuIndex}
          onSelect={selectComposerOption}
          onCategory={() => {}}
          onBack={backInCapabilityMenu}
          onOpenMethods={openMcpMethods}
          onRetry={suggestions.retry}
        />}
        {state.modelSettled && !hasUsableModel && !state.messages.length ? (
          <div className="scratch-model-tip">选择可用模型后即可开始对话。<button type="button" onClick={onManage}>配置模型</button></div>
        ) : state.error && <ComposerFeedback message={state.error} onDismiss={() => updateTemporary(id, { error: '' })} />}
        <div ref={composerRef} className={`composer temporary-composer${state.busy ? ' is-working' : ''}`} data-dictating={dictationMode}>
          {isInlineDictating && <InlineDictationBar hasExistingText={Boolean(state.draft.trim())} />}
          {state.images.length > 0 && <AttachmentStrip className="composer-attachments temporary-attachments" role="group" aria-label="待发送图片">{state.images.map((image, index) => <ComposerImageAttachment
            key={image.id}
            images={images}
            index={index}
            onRemove={() => updateTemporary(id, { images: state.images.filter(item => item.id !== image.id) })}
          />)}</AttachmentStrip>}
          <div className="composer-input">
            <ComposerEditor
              ref={editorRef}
              value={state.draft}
              scope={`temporary:${id}`}
              disableAtReferences
              commandNames={EMPTY_COMMANDS}
              aria-label="临时聊天消息"
              aria-autocomplete="list"
              aria-controls={composerMenu ? 'composer-suggestions' : undefined}
              aria-activedescendant={composerMenu && composerOptionsCount > composerMenuIndex ? `composer-suggestion-${composerMenuIndex}` : undefined}
              aria-expanded={Boolean(composerMenu)}
              spellCheck={false}
              placeholder={state.messages.length ? '输入消息…' : '输入问题，或按 $ 选择技能和工具'}
              onChange={(value, cursor) => {
                updateTemporary(id, { draft: value });
                updateComposerMenu(value, cursor);
              }}
              onClick={() => {
                updateComposerMenu(state.draft, editorRef.current?.selectionStart ?? state.draft.length);
              }}
              onPaste={event => {
                const pastedImages = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
                if (!pastedImages.length) return;
                event.preventDefault();
                const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
                // Image clipboard data can also carry useful text. Keep both instead of
                // replacing copied prose with the image attachment.
                if (text) editorRef.current?.replaceSelection(text);
                void addImages(pastedImages);
              }}
              onKeyDown={event => {
                const isComposing = composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
                if (composerMenu) {
                  const menuAction = composerKeyAction({
                    key: event.key,
                    shiftKey: event.shiftKey,
                    metaKey: event.metaKey,
                    ctrlKey: event.ctrlKey,
                    altKey: event.altKey,
                    isComposing,
                    busy: state.busy,
                    menuOpen: true,
                    optionCount: composerOptionsCount,
                    canOpenMethods: suggestions.mentions[composerMenuIndex]?.type === 'mcp-server',
                    pending: suggestions.loading || Boolean(suggestions.error || composerMenu.capabilityType),
                  });
                  if (menuAction === 'previous' || menuAction === 'next' || menuAction === 'select' || menuAction === 'methods' || menuAction === 'close' || menuAction === 'wait') {
                    event.preventDefault();
                    if (menuAction === 'previous') setComposerMenuIndex(index => (index - 1 + composerOptionsCount) % composerOptionsCount);
                    else if (menuAction === 'next') setComposerMenuIndex(index => (index + 1) % composerOptionsCount);
                    else if (menuAction === 'select') selectComposerOption(composerMenuIndex);
                    else if (menuAction === 'methods') openMcpMethods(composerMenuIndex);
                    else if (menuAction === 'close') {
                      if (composerMenu.capabilityType) backInCapabilityMenu();
                      else setComposerMenu(null);
                    }
                    return;
                  }
                }
                const action = temporaryChatEnterAction({
                  ...submissionState,
                  draft: editorRef.current?.value ?? state.draft,
                  key: event.key,
                  shiftKey: event.shiftKey,
                  altKey: event.altKey,
                  isComposing,
                  keyCode: event.nativeEvent.keyCode,
                });
                if (action === 'send') {
                  event.preventDefault();
                  setComposerMenu(null);
                  resumeFollow();
                  void sendTemporary(id);
                }
              }}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; }}
              onBlur={event => {
                composingRef.current = false;
                const nextTarget = event.relatedTarget as Node | null;
                if (composerMenu && (!nextTarget || !event.currentTarget.closest('.composer-wrap')?.querySelector('.composer-picker')?.contains(nextTarget))) {
                  setComposerMenu(null);
                }
              }}
            />
          </div>
          <div className="composer-bar">
            <div className="composer-left">
              <input ref={upload} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={event => { if (event.target.files) void addImages([...event.target.files]); event.target.value = ''; }} />
              <button type="button" className="composer-attach-button" disabled={state.busy || !hasUsableModel} title={!hasUsableModel ? '选择可用模型后再添加图片' : state.selection.supportsImages === false ? '当前模型不支持图片' : '添加图片'} aria-label="临时聊天添加图片" onClick={() => upload.current?.click()}><ImagePlus /></button>
              {state.mountedPlugins.length > 0 && (
                <div className="temporary-mounted-plugins" role="group" aria-label="已挂载插件">
                  {state.mountedPlugins.map((plugin) => (
                    <span
                      key={plugin.id}
                      className="temporary-mounted-plugin"
                      title={`已为本条临时对话挂载「${plugin.name}」插件工具`}
                    >
                      {plugin.iconDataUrl
                        ? <img className="temporary-mounted-plugin-icon" src={plugin.iconDataUrl} alt="" aria-hidden="true" />
                        : <Package className="temporary-mounted-plugin-fallback" aria-hidden="true" />}
                      <span className="temporary-mounted-plugin-name">{plugin.name}</span>
                      <button
                        type="button"
                        className="temporary-mounted-plugin-remove"
                        disabled={state.busy}
                        aria-label={`取消挂载 ${plugin.name}`}
                        title={`取消挂载 ${plugin.name}`}
                        onClick={() => void unmountTemporaryPlugin(id, plugin.id)}
                      >
                        <X aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="composer-right">
              <ScratchModelPicker
                key={id}
                selection={state.selection}
                disabled={state.historyStatus !== 'ready'}
                deferredNotice={state.busy ? '当前回复不受影响，切换后从下一轮生效' : undefined}
                onChoose={chooseModel}
              />
              {dictation && (
                <button
                  type="button"
                  className={`composer-mic-button ${dictation.isActive ? 'is-active' : ''}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => dictation.toggleFromButton({ preferElement: editorRef.current?.element ?? null })}
                  aria-label={dictation.isActive ? '结束语音听写' : '语音听写'}
                  title={dictation.isActive
                    ? `点击结束听写 · ${dictation.shortcutLabel}`
                    : dictation.enabled && dictation.ready
                      ? `语音听写 · ${dictation.shortcutLabel}`
                      : '配置语音听写'}
                >
                  <Mic size={16} aria-hidden="true" />
                </button>
              )}
              {state.busy
                ? <button type="button" className="send-button is-stop" disabled={stopping} aria-label={stopping ? '正在停止临时回复' : '停止临时回复'} title={stopping ? '正在停止临时回复' : '停止临时回复'} onClick={() => void stop()}>{stopping ? <LoadingIndicator /> : <Square aria-hidden="true" />}</button>
                : <button type="button" className="send-button" aria-label="发送临时消息" title={!hasUsableModel ? '选择可用模型后才能发送' : undefined} disabled={!canSubmit} onClick={() => { setComposerMenu(null); resumeFollow(); void sendTemporary(id); }}><ArrowUp /></button>}
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>;
}
