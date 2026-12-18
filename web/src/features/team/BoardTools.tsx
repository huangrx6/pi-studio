import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, FileCode2, FileSpreadsheet, FileText, Folder, FolderSearch, ImagePlus, Images, Maximize2, Paperclip, Search, Sparkles, Upload, X } from 'lucide-react';
import { ConversationImagePreview } from '../conversation/transcript/ConversationImageGallery';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import type { BoardFileRef } from '../../types/team';
import { canDrawRound, type BoardRound } from './board';
import { attachPicture } from './board-attachments';
import { mergeBoardFiles, pickLocalBoardFiles, splitFileDisplay, useWorkspaceFileSearch } from './BoardFilePicker';
import type { BoardCanvasScene } from './board-v2';

function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const { dialogRef, onKeyDown } = useModalDialog();
  return createPortal(<dialog ref={dialogRef} className="board-modal" aria-label={title} onKeyDown={onKeyDown}
    onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) close(); }}
    onCancel={e => { e.preventDefault(); close(); }}>
    <div><header><strong>{title}</strong><button aria-label="关闭" onClick={close}><X size={17} /></button></header>
      {children}</div>
  </dialog>, document.body);
}

export function IllustrationSlot({ threadId, round, slot, onSettings }: {
  threadId: string; round: BoardRound; slot: NonNullable<BoardCanvasScene['imageSlot']>; onSettings: () => void;
}) {
  const [prompt, setPrompt] = useState(slot.prompt);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const pending = submitting || round.drawing?.imageStatus === 'generating';
  const generate = async () => {
    if (pending || !round.turnId || !round.drawing?.revisionId || !prompt.trim()) return;
    setSubmitting(true);
    setError('');
    try {
      const models = await window.piApi.teamBoardImageModels();
      if (!models.length) {
        setError('请在「设置 → 模型来源」添加图像生成模型。提示词已保留。');
        return;
      }
      await window.piApi.teamBoardGenerateImage(threadId, {
        answerEventId: round.turnId, revisionId: round.drawing.revisionId, prompt: prompt.trim(),
      });
    } catch (e) { setError(errorText(e)); }
    finally { setSubmitting(false); }
  };
  return <div className="board-slot">
    <details>
      <summary title="编辑插画提示词">{slot.caption} · {slot.aspectRatio}</summary>
      <textarea aria-label="插画提示词" rows={3} maxLength={1200} value={prompt}
        disabled={pending} onChange={e => setPrompt(e.target.value)} />
    </details>
    <button className="board-action" disabled={pending || !prompt.trim()} aria-busy={pending}
      onClick={() => void generate()}><Sparkles />{pending ? '正在生成插画…' : '一键生成插画'}</button>
    <small>{error || (round.drawing?.imageStatus === 'failed' ? '上次生成失败，可手动重试。' :
      '展开可编辑提示词。生成图片可能产生费用。')}
      <button onClick={onSettings} aria-label="配置插画模型">模型设置</button>
    </small>
  </div>;
}

const imagePromptLimit = 2000;

export function BoardAttachDialog({
  threadId,
  cwd,
  round,
  onReferenceFiles,
  close,
}: {
  threadId: string;
  cwd?: string;
  round: BoardRound;
  onReferenceFiles?: (files: BoardFileRef[]) => void;
  close: () => void;
}) {
  const toast = useToast();
  const canAttachToCard = canDrawRound(round) && Boolean(round.turnId);
  const canAttachImage = canAttachToCard && (round.drawing?.assets?.length ?? 0) < 6;
  const [tab, setTab] = useState<'files' | 'image'>(cwd ? 'files' : 'image');
  const [query, setQuery] = useState('');
  const [pickedFiles, setPickedFiles] = useState<BoardFileRef[]>([]);
  const [pickingLocal, setPickingLocal] = useState(false);
  const [models, setModels] = useState<SelectOption[]>([]);
  const [modelRef, setModelRef] = useState('');
  const [prompt, setPrompt] = useState(round.prompt.slice(0, imagePromptLimit));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  const { files: workspaceFiles, loading: searching } = useWorkspaceFileSearch(cwd, query, tab === 'files');

  useEffect(() => {
    active.current = true;
    void Promise.all([window.piApi.teamBoardImageModels(), window.piApi.teamSettings()]).then(([items, settings]) => {
      if (!active.current) return;
      setModels(items);
      const ref = settings.boardImageModelRef || items[0]?.value;
      if (ref && items.some(item => item.value === ref)) setModelRef(ref);
    }).catch(() => {});
    return () => { active.current = false; };
  }, []);

  const selectedWorkspacePaths = new Set(pickedFiles.filter(f => f.kind === 'workspace').map(f => f.path));

  const toggleWorkspaceEntry = (filePath: string, isDirectory: boolean) => {
    if (selectedWorkspacePaths.has(filePath)) {
      setPickedFiles(prev => prev.filter(f => !(f.kind === 'workspace' && f.path === filePath)));
    } else {
      const { name } = splitFileDisplay(filePath);
      setPickedFiles(prev => mergeBoardFiles(prev, [{ kind: 'workspace', path: filePath, name, ...(isDirectory ? { isDirectory: true } : {}) }]));
    }
  };

  const handlePickLocalFiles = async () => {
    if (pickingLocal) return;
    setPickingLocal(true);
    setError('');
    try {
      const added = await pickLocalBoardFiles();
      if (added.length && active.current) {
        setPickedFiles(prev => mergeBoardFiles(prev, added));
      }
    } catch (e) {
      if (active.current) setError(errorText(e));
    } finally {
      if (active.current) setPickingLocal(false);
    }
  };

  const referenceIntoComposer = () => {
    if (!pickedFiles.length || !onReferenceFiles) return;
    onReferenceFiles(pickedFiles);
    close();
    toast.info(`已插入 ${pickedFiles.length} 个引用到提问框`);
  };

  const pinToCard = async () => {
    if (!pickedFiles.length || !canAttachToCard || !round.turnId || busy) return;
    setBusy(true);
    setError('');
    try {
      await window.piApi.teamBoardAttachFiles(threadId, { answerEventId: round.turnId, files: pickedFiles });
      if (active.current) close();
      toast.success(`已挂载 ${pickedFiles.length} 项到当前卡片`);
    } catch (e) {
      if (!active.current) { toast.error(e); return; }
      setError(errorText(e));
      setBusy(false);
    }
  };

  const submitImage = async (file?: File) => {
    if (busy || !round.turnId || !canAttachImage) return;
    setBusy(true);
    setError('');
    try {
      if (file) await attachPicture(threadId, round.turnId, file);
      else await window.piApi.teamBoardGenerateImage(threadId, { answerEventId: round.turnId, modelRef, prompt });
      if (active.current) close();
      toast.success('已贴到画板');
    } catch (e) {
      if (!active.current) { toast.error(e); return; }
      setError(errorText(e));
      setBusy(false);
    }
  };

  return <Dialog title="添加文件与配图" close={close}>
    <div className="board-attach-tabs" role="tablist" aria-label="添加类型">
      <button type="button" role="tab" aria-selected={tab === 'files'} onClick={() => { setTab('files'); setError(''); }}>
        <Paperclip size={14} /><span>文件与文件夹</span>
      </button>
      <button type="button" role="tab" aria-selected={tab === 'image'} onClick={() => { setTab('image'); setError(''); }}>
        <ImagePlus size={14} /><span>画板配图与插画</span>
      </button>
    </div>

    {tab === 'files' ? <>
      {cwd ? (
        <div className="board-attach-files-panel">
          <div className="board-file-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="text"
              autoFocus
              value={query}
              placeholder="搜索当前项目中的文件或文件夹…"
              aria-label="搜索项目文件或文件夹"
              onChange={e => setQuery(e.target.value)}
            />
          </div>
          <ul className="board-file-list board-attach-file-list" role="listbox" aria-label="项目文件与文件夹">
            {searching && workspaceFiles.length === 0 ? (
              <li className="board-file-empty">正在搜索项目文件…</li>
            ) : workspaceFiles.length === 0 ? (
              <li className="board-file-empty">
                <FolderSearch size={14} />
                <span>{query.trim() ? '未找到匹配的文件或文件夹' : '当前项目暂无可引用文件'}</span>
              </li>
            ) : workspaceFiles.map(item => {
              const checked = selectedWorkspacePaths.has(item.path);
              const isDir = item.type === 'directory';
              const { name, dir } = splitFileDisplay(item.path);
              return (
                <li key={item.path}>
                  <button
                    type="button"
                    className={`board-file-row${checked ? ' is-selected' : ''}`}
                    aria-selected={checked}
                    title={item.path}
                    onClick={() => toggleWorkspaceEntry(item.path, isDir)}
                  >
                    <span className="board-file-check" aria-hidden="true">
                      {checked && <Check size={11} />}
                    </span>
                    {isDir ? <Folder size={13} className="board-file-icon" aria-hidden="true" /> : <FileCode2 size={13} className="board-file-icon" aria-hidden="true" />}
                    <span className="board-file-meta">
                      <span className="board-file-name">{isDir ? `${name}/` : name}</span>
                      {dir && <span className="board-file-dir">{dir}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <p>当前线程未绑定项目目录，可直接从电脑选择本地文件。</p>
      )}

      <button type="button" className="board-attach-local-btn" disabled={pickingLocal} onClick={() => void handlePickLocalFiles()}>
        <Upload size={14} />
        <span>{pickingLocal ? '正在读取本地文件…' : '从电脑选择任意本地文件（文档 / 代码 / 图片等）…'}</span>
      </button>

      {pickedFiles.length > 0 && (
        <div className="board-attach-picked" role="list" aria-label="已选文件">
          {pickedFiles.map(file => (
            <span key={`${file.kind}:${file.path}`} className="board-composer-file-chip" role="listitem" title={file.path}>
              <span className="board-composer-file-label">
                {file.isDirectory ? <Folder size={12} /> : file.kind === 'workspace' ? <FileCode2 size={12} /> : <Paperclip size={12} />}
                <span>{file.isDirectory ? `${file.name}/` : file.name}</span>
              </span>
              <button
                type="button"
                className="board-composer-file-remove"
                aria-label={`移除 ${file.name}`}
                onClick={() => setPickedFiles(prev => prev.filter(item => !(item.kind === file.kind && item.path === file.path)))}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="spatial-secondary-btn" onClick={close}>关闭</button>
        {onReferenceFiles && (
          <button type="button" className="spatial-secondary-btn" disabled={pickedFiles.length === 0} onClick={referenceIntoComposer}>
            插入 @ 到提问框
          </button>
        )}
        {canAttachToCard && (
          <button type="button" className="spatial-primary-btn" disabled={busy || pickedFiles.length === 0} onClick={() => void pinToCard()}>
            挂载到当前卡片{pickedFiles.length > 0 ? ` (${pickedFiles.length})` : ''}
          </button>
        )}
      </footer>
    </> : <>
      <p className="board-image-target" title={round.prompt}>
        {canAttachImage ? `贴到「${round.prompt}」` : !canAttachToCard ? '当前选中卡片尚未完成回复，完成后即可贴图。' : '本轮已有 6 张配图，可在节点详情的「节点原文」中移除旧图。'}
      </p>
      <label className="board-image-upload" data-disabled={!canAttachImage ? 'true' : undefined} onDragOver={e => e.preventDefault()} onDrop={e => {
        e.preventDefault(); const file = e.dataTransfer.files[0]; if (file && canAttachImage) void submitImage(file);
      }}>
        <Upload size={18} />选择图片或拖入截图（PNG / JPEG / WebP）
        <input type="file" aria-label="选择配图" disabled={busy || !canAttachImage} accept="image/png,image/jpeg,image/webp"
          onChange={e => { const file = e.target.files?.[0]; if (file) void submitImage(file); e.target.value = ''; }} />
      </label>
      <h3><Sparkles size={16} />AI 生成配图</h3>
      {models.length > 0 ? <>
        <Select label="图像生成模型" options={models} value={modelRef} onChange={ref => {
          setModelRef(ref); setError('');
        }} disabled={busy || !canAttachImage} />
        <textarea aria-label="配图描述" value={prompt} onChange={e => setPrompt(e.target.value)} disabled={busy || !canAttachImage} rows={4} maxLength={imagePromptLimit} />
        <p>只发送上面的描述，生成一张图片，可能产生额外费用。</p>
      </> : <p>在「设置 → 模型 → 模型来源 → 媒体生成模型」中添加兼容的图像生成模型后即可使用。</p>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="spatial-secondary-btn" onClick={close}>{busy ? '后台处理' : '关闭'}</button>
        {modelRef && canAttachImage && (
          <button type="button" className="spatial-primary-btn" disabled={busy || !prompt.trim()} onClick={() => void submitImage()}>
            {busy ? '处理中…' : '生成配图'}
          </button>
        )}
      </footer>
    </>}
  </Dialog>;
}

const FILE_KIND_LABELS: Record<string, { label: string; tone: 'code' | 'sheet' | 'doc' }> = {
  html: { label: 'HTML 页面', tone: 'code' },
  htm: { label: 'HTML 页面', tone: 'code' },
  ts: { label: 'TypeScript', tone: 'code' },
  tsx: { label: 'TSX 组件', tone: 'code' },
  js: { label: 'JavaScript', tone: 'code' },
  jsx: { label: 'JSX 组件', tone: 'code' },
  cjs: { label: 'Node 模块', tone: 'code' },
  mjs: { label: 'ES 模块', tone: 'code' },
  json: { label: 'JSON 数据', tone: 'code' },
  css: { label: 'CSS 样式', tone: 'code' },
  py: { label: 'Python 脚本', tone: 'code' },
  go: { label: 'Go 源码', tone: 'code' },
  rs: { label: 'Rust 源码', tone: 'code' },
  sql: { label: 'SQL 脚本', tone: 'code' },
  yaml: { label: 'YAML 配置', tone: 'code' },
  yml: { label: 'YAML 配置', tone: 'code' },
  xlsx: { label: 'Excel 表格', tone: 'sheet' },
  xls: { label: 'Excel 表格', tone: 'sheet' },
  csv: { label: 'CSV 表格', tone: 'sheet' },
  md: { label: 'Markdown 文档', tone: 'doc' },
  pdf: { label: 'PDF 文档', tone: 'doc' },
  doc: { label: 'Word 文档', tone: 'doc' },
  docx: { label: 'Word 文档', tone: 'doc' },
  ppt: { label: '演示文稿', tone: 'doc' },
  pptx: { label: '演示文稿', tone: 'doc' },
  txt: { label: '纯文本', tone: 'doc' },
};

function describeBoardFile(file: BoardFileRef): { subtitle: string; tone: 'dir' | 'code' | 'sheet' | 'doc' } {
  if (file.isDirectory) {
    const { dir } = splitFileDisplay(file.path);
    return { subtitle: dir ? `${dir} · 文件夹` : '项目文件夹', tone: 'dir' };
  }
  const dot = file.name.lastIndexOf('.');
  const ext = dot > 0 && dot < file.name.length - 1 ? file.name.slice(dot + 1).toLowerCase() : '';
  const meta = FILE_KIND_LABELS[ext];
  if (file.kind === 'workspace') {
    const { dir } = splitFileDisplay(file.path);
    return { subtitle: dir || meta?.label || '项目文件', tone: meta?.tone || 'code' };
  }
  return {
    subtitle: meta?.label || (ext ? `${ext.toUpperCase()} 文件` : '本地附件'),
    tone: meta?.tone || 'doc',
  };
}

export function BoardImages({
  threadId,
  cwd,
  round,
  images,
  files = [],
  onOpenFile,
  onRemoveFile,
  portalRoot,
  children,
}: {
  threadId: string;
  cwd?: string;
  round: BoardRound;
  images: Record<string, string>;
  files?: readonly (BoardFileRef & { removable?: boolean })[];
  onOpenFile?: (path: string) => void;
  onRemoveFile?: (path: string) => Promise<void>;
  portalRoot?: HTMLElement | null;
  children?: ReactNode;
}) {
  const toast = useToast();
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [removingId, setRemovingId] = useState('');
  const assets = useMemo(() => {
    const list = [...(round.userImages || []), ...(round.drawing?.assets || [])];
    const seen = new Set<string>();
    return list.filter(a => {
      if (seen.has(a.assetId)) return false;
      seen.add(a.assetId);
      return true;
    });
  }, [round.userImages, round.drawing?.assets]);
  const scene = round.drawing?.scene;
  const slot = scene?.kind === 'canvas' ? scene.imageSlot : undefined;

  const previewSlides = useMemo(
    () => assets
      .filter(a => Boolean(images[a.assetId]))
      .map(a => ({
        assetId: a.assetId,
        src: images[a.assetId],
        alt: slot?.assetId === a.assetId ? slot.caption : a.alt,
      })),
    [assets, images, slot?.assetId, slot?.caption],
  );

  const openPreview = (assetId: string) => {
    const idx = previewSlides.findIndex(item => item.assetId === assetId);
    if (idx >= 0) setPreviewIndex(idx);
  };

  const remove = async (assetId: string) => {
    if (removingId || !round.turnId) return;
    setRemovingId(assetId);
    try {
      await window.piApi.teamBoardRemoveImage(threadId, { answerEventId: round.turnId, assetId });
      setPreviewIndex(null);
    } catch (e) {
      toast.error(e);
    } finally {
      setRemovingId('');
    }
  };

  const openFileTile = (file: BoardFileRef) => {
    if (file.isDirectory) {
      if (cwd && window.piApi?.revealFile) {
        void window.piApi.revealFile({ cwd, path: file.path, source: 'workspace' });
      }
      return;
    }
    if (file.kind === 'workspace' && onOpenFile) {
      onOpenFile(file.path);
    } else if (file.kind === 'attachment' && window.piApi?.openWith) {
      void window.piApi.openWith({ path: file.path, source: 'attachment' });
    }
  };

  return <>{children}
    {assets.length > 0 && (
      <div className="turn-images" role="group" aria-label={`画板配图（${assets.length} 张）`}>
        {assets.map(a => {
          const src = images[a.assetId];
          const isSlot = slot?.assetId === a.assetId;
          const label = isSlot ? slot.caption : a.alt;
          const busy = removingId === a.assetId;
          return (
            <div key={a.assetId} className="turn-image-tile" data-removing={busy ? 'true' : undefined}>
              <button
                type="button"
                className="turn-image-open"
                disabled={!src}
                onClick={() => openPreview(a.assetId)}
                title={src ? `${label} · 点击放大预览` : label}
                aria-label={`预览配图：${label}`}
              >
                {src ? (
                  <img alt={label} src={src} loading="lazy" decoding="async" draggable={false} />
                ) : (
                  <span className="turn-image-fallback"><Images size={16} /><span>{label}</span></span>
                )}
                {src && <span className="turn-image-expand" aria-hidden="true"><Maximize2 size={12} /></span>}
              </button>
              {a.removable && (
                <button
                  type="button"
                  className="turn-image-remove"
                  disabled={busy}
                  aria-label={`移除配图：${label}`}
                  title="从画板移除"
                  onClick={e => {
                    e.stopPropagation();
                    void remove(a.assetId);
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    )}
    {files.length > 0 && (
      <div className="turn-file-cards" role="group" aria-label={`关联文件（${files.length} 项）`}>
        {files.map(file => {
          const key = `${file.kind}:${file.path}`;
          const { subtitle, tone } = describeBoardFile(file);
          const displayName = file.isDirectory ? `${file.name}/` : file.name;
          const tooltip = file.kind === 'workspace' ? file.path : `${file.name} · ${subtitle}`;
          return (
            <div key={key} className="turn-file-card">
              <button
                type="button"
                className="turn-file-card-open"
                title={tooltip}
                onClick={() => openFileTile(file)}
              >
                <span className="turn-file-card-icon" data-tone={tone} aria-hidden="true">
                  {tone === 'dir' ? <Folder size={15} />
                    : tone === 'sheet' ? <FileSpreadsheet size={15} />
                    : tone === 'code' ? <FileCode2 size={15} />
                    : <FileText size={15} />}
                </span>
                <span className="turn-file-card-meta">
                  <span className="turn-file-card-name">{displayName}</span>
                  <span className="turn-file-card-sub">{subtitle}</span>
                </span>
              </button>
              {file.removable && onRemoveFile && (
                <button
                  type="button"
                  className="turn-file-card-remove"
                  aria-label={`移除文件：${file.name}`}
                  title="从卡片移除"
                  onClick={e => {
                    e.stopPropagation();
                    void onRemoveFile(file.path);
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    )}
    {previewIndex !== null && previewSlides.length > 0 && (
      <ConversationImagePreview
        images={previewSlides}
        index={Math.min(previewIndex, previewSlides.length - 1)}
        onIndexChange={setPreviewIndex}
        onClose={() => setPreviewIndex(null)}
        portalRoot={portalRoot}
      />
    )}
  </>;
}
