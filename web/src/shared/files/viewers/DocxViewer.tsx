import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  FileSpreadsheet,
  Maximize2,
  Moon,
  Sun,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { renderAsync } from 'docx-preview';
import type { FilePreviewResult } from '../../../types/file-preview-types';
import { LoadingState } from '../../ui/LoadingState';
import { ArchivePreview } from '../ArchivePreview';
import { clampZoom, dataUrlToArrayBuffer, formatZoomPercent } from './viewer-bytes';
import '../../styles/file-viewers.css';

export function DocxViewer({ file }: { file: FilePreviewResult }) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const bodyHostRef = useRef<HTMLDivElement | null>(null);
  const styleHostRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [breakPages, setBreakPages] = useState(true);
  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>('fit');
  const [manualZoom, setManualZoom] = useState(1);
  const [fitZoom, setFitZoom] = useState(1);
  const [darkPaper, setDarkPaper] = useState(false);

  useEffect(() => {
    if (!file.dataUrl) {
      setLoading(false);
      setError('缺少文档二进制内容');
      return;
    }
    const bodyHost = bodyHostRef.current;
    const styleHost = styleHostRef.current;
    if (!bodyHost || !styleHost) return;

    let cancelled = false;
    setLoading(true);
    setError(null);
    bodyHost.innerHTML = '';
    styleHost.innerHTML = '';

    void (async () => {
      try {
        const buffer = dataUrlToArrayBuffer(file.dataUrl!);
        await renderAsync(buffer, bodyHost, styleHost, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          className: 'pi-docx',
        });
        if (cancelled) return;
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : 'Word 文档渲染失败');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [file.dataUrl, breakPages]);

  // Compute responsive fit-to-width zoom against rendered paper width
  useEffect(() => {
    const stage = stageRef.current;
    const bodyHost = bodyHostRef.current;
    if (!stage || !bodyHost || loading || error) return;

    const measure = () => {
      const firstSection = bodyHost.querySelector<HTMLElement>('section.pi-docx');
      const paperWidth = firstSection?.offsetWidth || 794;
      const available = stage.clientWidth - 48;
      if (available > 120 && paperWidth > 0) {
        setFitZoom(clampZoom(Math.min(1, available / paperWidth), 0.45, 1.25));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [loading, error, breakPages]);

  if (error) {
    if (file.archive) {
      return (
        <div className="fv-shell">
          <div className="file-preview-inline-note is-warning">
            <AlertTriangle size={14} />完整排版渲染失败（{error}），已回退为文本预览。
          </div>
          <ArchivePreview data={file.archive} />
        </div>
      );
    }
    return (
      <div className="file-preview-empty-inline">
        <AlertTriangle />
        <strong>无法内嵌渲染此 Word 文档</strong>
        <span>{error}</span>
      </div>
    );
  }

  const effectiveZoom = zoomMode === 'fit' ? fitZoom : manualZoom;

  function stepZoom(delta: number) {
    setZoomMode('manual');
    setManualZoom((prev) => clampZoom((zoomMode === 'fit' ? effectiveZoom : prev) + delta, 0.5, 2));
  }

  return (
    <div className={`fv-shell${darkPaper ? ' is-dark-paper' : ''}`}>
      <div className="fv-bar" role="toolbar" aria-label="Word 文档预览控制">
        <div className="fv-bar-group">
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={breakPages}
            onClick={() => setBreakPages((prev) => !prev)}
            title={breakPages ? '切换为连续流式阅读' : '切换为分页纸张视图'}
          >
            <FileSpreadsheet />
            <span>{breakPages ? '分页视图' : '连续视图'}</span>
          </button>
        </div>

        <div className="fv-bar-group">
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="缩小"
            title="缩小"
            disabled={effectiveZoom <= 0.5}
            onClick={() => stepZoom(-0.15)}
          >
            <ZoomOut />
          </button>
          <button
            type="button"
            className="fv-bar-btn fv-zoom-label"
            aria-label="适应宽度"
            title="点击适应宽度"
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
            aria-label="适应窗口宽度"
            title="适应窗口宽度"
            onClick={() => setZoomMode('fit')}
          >
            <Maximize2 />
          </button>
          <span className="fv-bar-divider" aria-hidden="true" />
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={darkPaper}
            aria-label={darkPaper ? '恢复原纸背景' : '切换护眼暗色纸面'}
            title={darkPaper ? '恢复原纸背景' : '护眼暗色纸面'}
            onClick={() => setDarkPaper((prev) => !prev)}
          >
            {darkPaper ? <Sun /> : <Moon />}
          </button>
        </div>
      </div>

      <div ref={stageRef} className="fv-stage">
        {loading && <LoadingState variant="panel">正在渲染 Word 文档…</LoadingState>}
        <div className="fv-docx-stage" style={{ display: loading ? 'none' : undefined }}>
          <div className="fv-docx-scale-wrap" style={{ zoom: effectiveZoom }}>
            <div ref={styleHostRef} />
            <div ref={bodyHostRef} className="fv-docx-host" />
          </div>
        </div>
      </div>
    </div>
  );
}
