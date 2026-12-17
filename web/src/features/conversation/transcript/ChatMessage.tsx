import { Accordion } from '../../../shared/ui/Accordion';
import { memo, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent } from 'react';
import type { ChatAttachment, ChatMessage } from '../../../types/chat-types';
import { AttachmentFileDetails } from '../composer/AttachmentFileDetails';
import { AttachmentStrip } from '../composer/AttachmentStrip';
import { LoadingIndicator } from '../../../shared/ui/LoadingState';
import { useToast } from '../../../shared/ui/Toast';
import { preloadFilePreview } from '../../../shared/files/DeferredFilePreview';
import { isComposingKey } from '../../../shared/lib/keyboard-navigation';
import { ConversationImageGallery } from './ConversationImageGallery';
import { imagesFromBlocks, textBlocks } from './message-content';
import { MessageActions } from './MessageActions';
import { readableComposerReferences, splitMessageText, type Reference } from '../composer/references';
import { ReferenceChip } from '../composer/ReferenceChip';
import { ComposerEditor, type ComposerEditorHandle } from '../composer/ComposerEditor';
import '../styles/attachment-strip.css';
import '../styles/user-message.css';

const editCommands = new Set<string>();

function copyPlainUserSelection(event: ClipboardEvent<HTMLDivElement>) {
  const message = event.currentTarget;
  const selection = message.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const text = message.querySelector('.user-text > span')?.firstChild;
  if (!(text instanceof Text) || !range.intersectsNode(text)) return;

  const bounds = message.ownerDocument.createRange();
  bounds.selectNode(message);
  if (range.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) return;
  if (range.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) {
    // A triple-click can end at offset zero of the following assistant turn.
    const remainder = range.cloneRange();
    remainder.setStartAfter(message);
    if (remainder.toString() || remainder.cloneContents().querySelector('img,video,canvas,svg')) return;
  }
  const attachments = message.querySelector('.user-attachments');
  if (attachments && range.intersectsNode(attachments)) return;

  // Chromium inserts layout line breaks at the bubble edge and can drop a real
  // trailing newline. Use offsets in the original text node for this selection.
  const start = range.startContainer === text ? range.startOffset : 0;
  const end = range.endContainer === text ? range.endOffset : text.length;
  const value = text.data.slice(start, end);
  if (selection.toString() === value) return;
  event.clipboardData.setData('text/plain', value);
  event.preventDefault();
}

function SentFileCard({ attachment, onOpenFile }: {
  attachment: ChatAttachment;
  onOpenFile?: (path: string, title?: string) => void;
}) {
  const details = <AttachmentFileDetails attachment={attachment} />;
  if (attachment.path && onOpenFile) {
    const warmPreview = () => { void preloadFilePreview().catch(() => {}); };
    return <button type="button" className="attachment-card is-openable" title={attachment.name}
      aria-label={`打开附件 ${attachment.name}`}
      onPointerEnter={warmPreview}
      onFocus={warmPreview}
      onClick={() => onOpenFile(attachment.path, attachment.name)}>
      {details}
    </button>;
  }
  return <div className="attachment-card" title={attachment.name}>{details}</div>;
}

/**
 * 与输入框共用引用徽章及文件类型图标。
 * 技能块还会把展开后的正文收进可折叠详情，避免一屏都是 SKILL.md。
 */
function MessageReference({ reference }: { reference: Reference }) {
  return <>
    <ReferenceChip reference={reference} />
    {reference.kind === 'skill' && reference.body && <Accordion className="ref-skill-body" summary="技能内容" compact>
      <pre>{reference.body}</pre>
    </Accordion>}
  </>;
}

const USER_TEXT_COLLAPSE_MAX_HEIGHT = 136;
const USER_TEXT_COLLAPSE_HYSTERESIS = 16;

/** 用户正文：普通文本原样输出，技能/当前工作区文件引用替换成徽章（不改变消息本身）。 */
function UserText({ text, cwd }: { text: string; cwd?: string }) {
  const segments = splitMessageText(text, { cwd });
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  // Short replies never need a disclosure; skip ResizeObserver cost on long histories.
  const maybeLong = text.length > 140 || text.includes('\n');
  useLayoutEffect(() => {
    setExpanded(false);
    if (!maybeLong) {
      setOverflow(false);
      return;
    }
    const node = content.current;
    if (!node) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      setOverflow(node.getBoundingClientRect().height > USER_TEXT_COLLAPSE_MAX_HEIGHT + USER_TEXT_COLLAPSE_HYSTERESIS);
    };
    measure();
    const observer = new ResizeObserver(() => {
      if (!raf) raf = requestAnimationFrame(measure);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [text, maybeLong]);

  const toggleExpand = () => {
    if (!overflow) return;
    if (expanded && container.current && container.current.getBoundingClientRect().top < 0) {
      container.current.scrollIntoView({ block: 'start' });
    }
    setExpanded(value => !value);
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!overflow) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('a, button, input, textarea, select')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    toggleExpand();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!overflow || event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggleExpand();
    }
  };

  const collapsed = overflow && !expanded;

  return <div
    ref={container}
    className={`user-text-disclosure${overflow ? ' is-collapsible' : ''}${collapsed ? ' is-collapsed' : ''}`}
    role={overflow ? 'button' : undefined}
    tabIndex={overflow ? 0 : undefined}
    aria-expanded={overflow ? expanded : undefined}
    title={collapsed ? '点击展开完整内容' : undefined}
    onClick={overflow ? handleClick : undefined}
    onKeyDown={overflow ? handleKeyDown : undefined}
  >
    <div className="user-text-viewport"><div ref={content} className="user-text">
    {segments.map((segment, index) => {
      if (segment.kind === 'reference') return <MessageReference key={index} reference={segment.reference} />;
      const before = segments[index - 1];
      // Older messages can have prose immediately after an inline reference.
      const gap = before?.kind === 'reference' && !before.reference.body && /^[\p{L}\p{N}]/u.test(segment.text) ? ' ' : '';
      return <span key={index}>{gap + segment.text}</span>;
    })}
    </div></div>
  </div>;
}

/**
 * 单条用户消息气泡。
 *
 * 正文取文本块；附件来自主进程落盘后的 ChatAttachment（展示体积与行数），
 * 图片则从 content 的 image 块内联渲染。
 *
 * @param message 必须是 role === 'user'；assistant / toolResult 由其他视图处理
 * @param id 锚点 id，供右侧大纲跳转
 */
type ChatMessageViewProps = {
  message: ChatMessage;
  id?: string;
  cwd?: string;
  onOpenFile?: (path: string, title?: string) => void;
  onEdit?: (entryId: number, text: string) => Promise<void>;
  editDisabled?: boolean;
};

function ChatMessageViewComponent({ message, id, cwd, onOpenFile, onEdit, editDisabled = false }: ChatMessageViewProps) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const roleEditRef = useRef<ComposerEditorHandle>(null);
  // 兜底：同一组件被误用于其他角色时不渲染，避免出现空气泡。
  if (message.role !== 'user') return null;
  const text = textBlocks(message.content);
  const images = imagesFromBlocks(message.content);
  // 历史里技能命令已被展开成 <skill> 块；复制时还原成用户实际输入的命令形式。
  const segments = splitMessageText(text, { cwd });
  const hasReferenceChip = segments.some(part => part.kind === 'reference' && (part.reference.kind === 'agent' || part.reference.capabilityId));
  const copyText = segments
    .map((segment) => segment.kind === 'text'
      ? segment.text
      : segment.reference.kind === 'skill' && !segment.reference.capabilityId
        ? `/skill:${segment.reference.label}`
        : segment.reference.token)
    .join('');
  const attachmentCount = images.length + (message.attachments?.length ?? 0);
  const canEdit = Boolean(onEdit && Number.isSafeInteger(message.sourceIndex));

  function resizeEdit() {
    const node = editRef.current;
    if (!node) return;
    const prevScrollTop = node.scrollTop;
    const prevHeight = node.style.height;
    node.style.height = '0px';
    const nextHeight = `${Math.min(320, Math.max(84, node.scrollHeight))}px`;
    node.style.height = nextHeight;
    if (nextHeight === prevHeight) node.scrollTop = prevScrollTop;
  }

  function beginEdit() {
    if (!canEdit || editDisabled) return;
    setDraft(copyText.trim());
    setEditing(true);
    requestAnimationFrame(() => {
      const editor = roleEditRef.current;
      if (editor) {
        editor.focus();
        editor.setSelectionRange(editor.value.length, editor.value.length);
        return;
      }
      resizeEdit();
      const node = editRef.current;
      if (!node) return;
      node.focus();
      node.selectionStart = node.selectionEnd = node.value.length;
    });
  }

  function cancelEdit() {
    if (savingEdit) return;
    setEditing(false);
  }

  async function saveEdit() {
    if (!onEdit || !canEdit || savingEdit || editDisabled) return;
    const next = draft.trim();
    // Empty draft cannot be sent. Unchanged text still resubmits so a failed
    // turn can be retried without forcing a cosmetic rewrite.
    if (!next) {
      setEditing(false);
      return;
    }
    setSavingEdit(true);
    try {
      await onEdit(message.sourceIndex as number, next);
      setEditing(false);
    } catch (error) {
      toast.error(error);
    } finally {
      setSavingEdit(false);
    }
  }

  function onEditKey(event: KeyboardEvent<HTMLElement>) {
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelEdit();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void saveEdit();
    }
  }

  return <div id={id} className={`message user ${editing ? 'is-editing' : ''}`}
    onCopy={!editing && segments.length === 1 && segments[0].kind === 'text' ? copyPlainUserSelection : undefined}>
    <div className="user-message">
      {attachmentCount > 0 && <AttachmentStrip className="user-attachments" role="group" aria-label="消息附件"
        tabIndex={attachmentCount > 1 ? 0 : undefined}>
        <ConversationImageGallery images={images} inAttachmentStrip />
        {message.attachments?.map((attachment) => <SentFileCard key={attachment.path} attachment={attachment} onOpenFile={onOpenFile} />)}
      </AttachmentStrip>}
      {editing
        ? <div className="message-edit">
          <div className="message-edit-body">
            {hasReferenceChip ? <ComposerEditor ref={roleEditRef} value={draft} scope={id || 'edit'} cwd={cwd} readOnly={savingEdit}
              aria-label="编辑消息" placeholder="编辑消息" commandNames={editCommands}
              onChange={setDraft} onKeyDown={onEditKey} /> : <textarea
              ref={editRef}
              value={draft}
              aria-label="编辑消息"
              disabled={savingEdit}
              onChange={(event) => {
                setDraft(event.target.value);
                requestAnimationFrame(resizeEdit);
              }}
              onKeyDown={onEditKey}
            />}
          </div>
          <div className="message-edit-actions">
            <button type="button" className="message-edit-cancel" disabled={savingEdit} onClick={cancelEdit}>取消</button>
            <button type="button" className="message-edit-send" disabled={savingEdit || !draft.trim()} onClick={() => void saveEdit()}>
              {savingEdit ? <LoadingIndicator /> : null}
              {savingEdit ? '发送中' : (draft.trim() === copyText.trim() ? '重新发送' : '发送')}
            </button>
          </div>
        </div>
        : text.trim() && <div className="user-bubble"><UserText text={text} cwd={cwd} /></div>}
    </div>
    {/* 用户消息同样在悬浮时显示复制、编辑与发送时间；复制时带上消息里的图片。 */}
    {!editing && <MessageActions
      text={readableComposerReferences(copyText)}
      images={images.map(image => image.src)}
      time={message.timestamp}
      label="复制消息"
      align="end"
      onEdit={canEdit ? beginEdit : undefined}
      editDisabled={editDisabled}
    />}
  </div>;
}

export const ChatMessageView = memo(ChatMessageViewComponent, (previous, next) =>
  previous.message === next.message
  && previous.id === next.id
  && previous.cwd === next.cwd
  && previous.onOpenFile === next.onOpenFile
  && previous.onEdit === next.onEdit
  && previous.editDisabled === next.editDisabled);
