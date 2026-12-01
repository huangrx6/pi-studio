import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  GalleryVerticalEnd,
  Maximize2,
  Presentation,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { init as initPptxPreview, type PPTXPreviewer } from 'pptx-preview';
import type { FilePreviewResult } from '../../../types/file-preview-types';
import { LoadingState } from '../../ui/LoadingState';
import { ArchivePreview } from '../ArchivePreview';
import { clampZoom, dataUrlToArrayBuffer, formatZoomPercent } from './viewer-bytes';
import '../../styles/file-viewers.css';

const BASE_SLIDE_WIDTH = 960;
const BASE_SLIDE_HEIGHT = 540;

export function PptxViewer({ file }: { file: FilePreviewResult }) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const previewerRef = useRef<PPTXPreviewer | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'slide' | 'list'>('slide');
  const [slideCount, setSlideCount] = useState(0);
  const [currentSlide, setCurrentSlide] = useState(1);
  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>('fit');
  const [manualZoom, setManualZoom] = useState(1);
  const [fitZoom, setFitZoom] = useState(1);
  const [slideSize, setSlideSize] = useState({ width: BASE_SLIDE_WIDTH, height: BASE_SLIDE_HEIGHT });

  useEffect(() => {
    if (!file.dataUrl) {
      setLoading(false);
      setError('缺少演示文稿二进制内容');
      return;
    }
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    setLoading(true);
    setError(null);
    setCurrentSlide(1);
    host.innerHTML = '';

    let instance: PPTXPreviewer | null = null;
    void (async () => {
      try {
        const buffer = dataUrlToArrayBuffer(file.dataUrl!);
        instance = initPptxPreview(host, {
          width: BASE_SLIDE_WIDTH,
          height: BASE_SLIDE_HEIGHT,
          mode,
        });
        await instance.preview(buffer);
        if (cancelled) {
          instance.destroy();
          return;
        }
        previewerRef.current = instance;
        const count = instance.slideCount || 0;
        const nativeWidth = instance.pptx?.width || BASE_SLIDE_WIDTH;
        const nativeHeight = instance.pptx?.height || BASE_SLIDE_HEIGHT;
        const ratio = nativeHeight / Math.max(nativeWidth, 1);
        setSlideSize({
          width: BASE_SLIDE_WIDTH,
          height: Math.round(BASE_SLIDE_WIDTH * (Number.isFinite(ratio) && ratio > 0.3 && ratio < 2 ? ratio : 9 / 16)),
        });
        setSlideCount(count);
        setCurrentSlide(count > 0 ? 1 : 0);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : 'PPTX 演示文稿渲染失败');
      }
    })();

    return () => {
      cancelled = true;
      previewerRef.current = null;
      try { instance?.destroy(); } catch { /* noop */ }
      host.innerHTML = '';
    };
  }, [file.dataUrl, mode]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const availW = stage.clientWidth - 48;
      const availH = stage.clientHeight - 48;
      if (availW <= 120 || availH <= 120) return;
      const scaleW = availW / slideSize.width;
      const scaleH = mode === 'slide' ? availH / slideSize.height : scaleW;
      setFitZoom(clampZoom(Math.min(scaleW, scaleH, 1.35), 0.35, 1.35));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [slideSize, mode, loading]);

  const goToSlide = useCallback((nextIndex: number) => {
    const instance = previewerRef.current;
    if (!instance || mode !== 'slide' || slideCount <= 0) return;
    const bounded = Math.max(1, Math.min(slideCount, nextIndex));
    instance.renderSingleSlide(bounded - 1);
    setCurrentSlide(bounded);
  }, [mode, slideCount]);

  if (error) {
    if (file.archive) {
      return (
        <div className="fv-shell">
          <div className="file-preview-inline-note is-warning">
            <AlertTriangle size={14} />幻灯片完整渲染失败（{error}），已回退为文本预览。
          </div>
          <ArchivePreview data={file.archive} />
        </div>
      );
    }
    return (
      <div className="file-preview-empty-inline">
        <AlertTriangle />
        <strong>无法内嵌渲染此演示文稿</strong>
        <span>{error}</span>
      </div>
    );
  }

  const effectiveZoom = zoomMode === 'fit' ? fitZoom : manualZoom;

  function stepZoom(delta: number) {
    setZoomMode('manual');
    setManualZoom((prev) => clampZoom((zoomMode === 'fit' ? effectiveZoom : prev) + delta, 0.35, 2));
  }

  return (
    <div
      className="fv-shell"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (mode !== 'slide') return;
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault();
          goToSlide(currentSlide - 1);
        } else if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
          event.preventDefault();
          goToSlide(currentSlide + 1);
        }
      }}
    >
      <div className="fv-bar" role="toolbar" aria-label="演示文稿预览控制">
        <div className="fv-bar-group">
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={mode === 'slide'}
            onClick={() => setMode('slide')}
            title="单页放映模式"
          >
            <Presentation />
            <span>单页</span>
          </button>
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={mode === 'list'}
            onClick={() => setMode('list')}
            title="连续滚动全部幻灯片"
          >
            <GalleryVerticalEnd />
            <span>列表</span>
          </button>

          {mode === 'slide' && slideCount > 0 && (
            <>
              <span className="fv-bar-divider" aria-hidden="true" />
              <button
                type="button"
                className="fv-bar-btn"
                aria-label="上一张幻灯片"
                title="上一张 (←)"
                disabled={currentSlide <= 1}
                onClick={() => goToSlide(currentSlide - 1)}
              >
                <ChevronLeft />
              </button>
              <span className="fv-bar-pill">{currentSlide} / {slideCount}</span>
              <button
                type="button"
                className="fv-bar-btn"
                aria-label="下一张幻灯片"
                title="下一张 (→)"
                disabled={currentSlide >= slideCount}
                onClick={() => goToSlide(currentSlide + 1)}
              >
                <ChevronRight />
              </button>
            </>
          )}
          {mode === 'list' && slideCount > 0 && (
            <span className="fv-bar-pill">共 {slideCount} 页</span>
          )}
        </div>

        <div className="fv-bar-group">
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="缩小"
            title="缩小"
            disabled={effectiveZoom <= 0.35}
            onClick={() => stepZoom(-0.15)}
          >
            <ZoomOut />
          </button>
          <button
            type="button"
            className="fv-bar-btn fv-zoom-label"
            aria-label="适应窗口"
            title="点击适应窗口"
            onClick={() => setZoomMode('fit')}
          >
            {formatZoomPercent(effectiveZoom)}
          </button>
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="放大"
            title="放大"
            disabled={effectiveZoom >= 2}
            onClick={() => stepZoom(0.15)}
          >
            <ZoomIn />
          </button>
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={zoomMode === 'fit'}
            aria-label="适应窗口"
            title="适应窗口"
            onClick={() => setZoomMode('fit')}
          >
            <Maximize2 />
          </button>
        </div>
      </div>

      <div ref={stageRef} className="fv-stage">
        {loading && <LoadingState variant="panel">正在渲染演示文稿…</LoadingState>}
        <div
          className={`fv-pptx-stage${mode === 'list' ? ' is-list' : ''}`}
          style={{ display: loading ? 'none' : undefined }}
        >
          <div className="fv-pptx-frame" style={{ zoom: effectiveZoom }}>
            <div ref={hostRef} className="fv-pptx-host" />
          </div>
        </div>
      </div>
    </div>
  );
}
