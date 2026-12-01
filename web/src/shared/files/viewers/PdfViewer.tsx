import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Moon,
  PanelLeft,
  RotateCw,
  Sun,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  GlobalWorkerOptions,
  TextLayer,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { FilePreviewResult } from '../../../types/file-preview-types';
import { LoadingState } from '../../ui/LoadingState';
import { clampZoom, dataUrlToUint8Array, formatZoomPercent } from './viewer-bytes';
import '../../styles/file-viewers.css';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type OutlineEntry = {
  title: string;
  pageNumber: number | null;
  level: number;
};

type PageMetric = {
  width: number;
  height: number;
};

function assetBaseUrl(subpath: string): string {
  try {
    return new URL(`./pdfjs/${subpath}/`, window.location.href).href;
  } catch {
    return `./pdfjs/${subpath}/`;
  }
}

async function resolveOutlineItems(
  doc: PDFDocumentProxy,
  items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>> | null,
  level = 0,
): Promise<OutlineEntry[]> {
  if (!items || !items.length || level > 4) return [];
  const result: OutlineEntry[] = [];
  for (const item of items) {
    let pageNumber: number | null = null;
    try {
      let dest = item.dest;
      if (typeof dest === 'string') dest = await doc.getDestination(dest);
      if (Array.isArray(dest) && dest[0]) {
        const pageIndex = typeof dest[0] === 'number'
          ? dest[0]
          : await doc.getPageIndex(dest[0]);
        pageNumber = pageIndex + 1;
      }
    } catch {
      pageNumber = null;
    }
    result.push({ title: item.title || '未命名章节', pageNumber, level });
    if (item.items?.length) {
      result.push(...await resolveOutlineItems(doc, item.items, level + 1));
    }
  }
  return result;
}

function PdfPageCanvas({
  doc,
  pageNumber,
  metric,
  scale,
  rotation,
  onRegister,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  metric: PageMetric;
  scale: number;
  rotation: number;
  onRegister: (page: number, el: HTMLDivElement | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(pageNumber <= 3);

  const isSideways = rotation % 180 !== 0;
  const cssWidth = Math.max(1, Math.round((isSideways ? metric.height : metric.width) * scale));
  const cssHeight = Math.max(1, Math.round((isSideways ? metric.width : metric.height) * scale));

  const setNode = useCallback((el: HTMLDivElement | null) => {
    wrapRef.current = el;
    onRegister(pageNumber, el);
  }, [onRegister, pageNumber]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setVisible(entry.isIntersecting);
      },
      { rootMargin: '500px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    let pageRef: PDFPageProxy | null = null;

    void (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        pageRef = page;
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const viewport = page.getViewport({ scale, rotation });
        const outputWidth = Math.max(1, Math.floor(viewport.width * dpr));
        const outputHeight = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.width = outputWidth;
        canvas.height = outputHeight;
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
        renderTask = page.render({ canvas, viewport, transform });
        await renderTask.promise;
        if (cancelled) return;

        const textHost = textLayerRef.current;
        if (textHost) {
          textHost.innerHTML = '';
          textHost.style.setProperty('--scale-factor', String(viewport.scale));
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textLayer = new TextLayer({
            textContentSource: textContent,
            container: textHost,
            viewport,
          });
          await textLayer.render();
        }
      } catch (err) {
        if (!cancelled && (err as { name?: string })?.name !== 'RenderingCancelledException') {
          // Ignore transient cancellations while scrolling/zooming.
        }
      }
    })();

    return () => {
      cancelled = true;
      try { renderTask?.cancel(); } catch { /* noop */ }
      try { textLayer?.cancel(); } catch { /* noop */ }
      pageRef?.cleanup();
    };
  }, [doc, pageNumber, visible, scale, rotation]);

  return (
    <div
      ref={setNode}
      className="fv-pdf-page-wrap"
      data-page-number={pageNumber}
      style={{ width: cssWidth, height: cssHeight }}
    >
      <canvas ref={canvasRef} />
      <div ref={textLayerRef} className="fv-pdf-text-layer" />
      <span className="fv-pdf-page-badge">{pageNumber}</span>
    </div>
  );
}

function PdfThumbnail({
  doc,
  pageNumber,
  active,
  onSelect,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  active: boolean;
  onSelect: (page: number) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const el = buttonRef.current;
    if (!el || rendered) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        observer.disconnect();
        void (async () => {
          try {
            const page = await doc.getPage(pageNumber);
            const canvas = canvasRef.current;
            if (!canvas) return;
            const base = page.getViewport({ scale: 1 });
            const scale = 144 / Math.max(base.width, 1);
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const viewport = page.getViewport({ scale });
            canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
            canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
            canvas.style.width = `${Math.floor(viewport.width)}px`;
            canvas.style.height = `${Math.floor(viewport.height)}px`;
            const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
            await page.render({ canvas, viewport, transform }).promise;
            setRendered(true);
            page.cleanup();
          } catch {
            // Thumbnail failures are non-fatal.
          }
        })();
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [doc, pageNumber, rendered]);

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`fv-thumb${active ? ' is-active' : ''}`}
      onClick={() => onSelect(pageNumber)}
    >
      <span className="fv-thumb-frame">
        <canvas ref={canvasRef} width={144} height={190} />
      </span>
      <span>第 {pageNumber} 页</span>
    </button>
  );
}

export function PdfViewer({ file }: { file: FilePreviewResult }) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [metrics, setMetrics] = useState<PageMetric[]>([]);
  const [outline, setOutline] = useState<OutlineEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [zoomMode, setZoomMode] = useState<'fit-width' | 'manual'>('fit-width');
  const [manualScale, setManualScale] = useState(1.1);
  const [stageWidth, setStageWidth] = useState(760);
  const [rotation, setRotation] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'thumbs' | 'outline'>('thumbs');
  const [darkPaper, setDarkPaper] = useState(false);

  // Load PDF document from dataUrl
  useEffect(() => {
    if (!file.dataUrl) {
      setDoc(null);
      setMetrics([]);
      setOutline([]);
      setLoading(false);
      setError('没有可预览的 PDF 内容');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCurrentPage(1);
    setPageInput('1');

    const loadingTask = getDocument({
      data: dataUrlToUint8Array(file.dataUrl),
      cMapUrl: assetBaseUrl('cmaps'),
      cMapPacked: true,
      standardFontDataUrl: assetBaseUrl('standard_fonts'),
    });

    void loadingTask.promise.then(async (pdf) => {
      if (cancelled) {
        void loadingTask.destroy().catch(() => undefined);
        return;
      }
      const firstPage = await pdf.getPage(1);
      const firstViewport = firstPage.getViewport({ scale: 1 });
      const fallbackMetric: PageMetric = { width: firstViewport.width, height: firstViewport.height };
      firstPage.cleanup();

      const pageMetrics: PageMetric[] = Array.from({ length: pdf.numPages }, () => fallbackMetric);
      // Sample exact dimensions for small/medium docs without blocking large 200-page PDFs.
      const inspectLimit = Math.min(pdf.numPages, 40);
      for (let p = 2; p <= inspectLimit; p += 1) {
        if (cancelled) return;
        const page = await pdf.getPage(p);
        const vp = page.getViewport({ scale: 1 });
        pageMetrics[p - 1] = { width: vp.width, height: vp.height };
        page.cleanup();
      }
      const rawOutline = await pdf.getOutline().catch(() => null);
      const flatOutline = await resolveOutlineItems(pdf, rawOutline);
      if (cancelled) return;

      setDoc(pdf);
      setMetrics(pageMetrics);
      setOutline(flatOutline);
      if (flatOutline.length > 0) setSidebarTab('outline');
      setLoading(false);
    }).catch((err: unknown) => {
      if (cancelled) return;
      setLoading(false);
      setError(err instanceof Error ? err.message : 'PDF 文档解析失败');
    });

    return () => {
      cancelled = true;
      void loadingTask.destroy().catch(() => undefined);
    };
  }, [file.dataUrl]);

  // Measure available stage width for fit-to-width scaling
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const inner = el.clientWidth - 48;
      if (inner > 120) setStageWidth(inner);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [sidebarOpen, loading]);

  const effectiveScale = useMemo(() => {
    if (zoomMode === 'manual') return manualScale;
    const refMetric = metrics[currentPage - 1] ?? metrics[0];
    if (!refMetric) return 1;
    const baseWidth = rotation % 180 === 0 ? refMetric.width : refMetric.height;
    return clampZoom(Math.min(stageWidth, 980) / Math.max(baseWidth, 1), 0.5, 2.2);
  }, [zoomMode, manualScale, metrics, currentPage, rotation, stageWidth]);

  const registerPage = useCallback((page: number, el: HTMLDivElement | null) => {
    if (el) pageElementsRef.current.set(page, el);
    else pageElementsRef.current.delete(page);
  }, []);

  // Track active page while scrolling
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !doc) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const stageRect = stage.getBoundingClientRect();
        const midY = stageRect.top + stageRect.height * 0.35;
        let closest = currentPage;
        let bestDist = Infinity;
        for (const [pageNumber, el] of pageElementsRef.current.entries()) {
          const rect = el.getBoundingClientRect();
          const dist = Math.abs((rect.top + rect.bottom) / 2 - midY);
          if (dist < bestDist) {
            bestDist = dist;
            closest = pageNumber;
          }
        }
        setCurrentPage(closest);
        setPageInput(String(closest));
      });
    };
    stage.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      stage.removeEventListener('scroll', onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [doc, currentPage]);

  const jumpToPage = useCallback((target: number) => {
    if (!doc) return;
    const bounded = Math.max(1, Math.min(doc.numPages, Math.round(target)));
    setCurrentPage(bounded);
    setPageInput(String(bounded));
    const el = pageElementsRef.current.get(bounded);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [doc]);

  const stepZoom = useCallback((delta: number) => {
    setZoomMode('manual');
    setManualScale((prev) => clampZoom((zoomMode === 'fit-width' ? effectiveScale : prev) + delta, 0.4, 3));
  }, [zoomMode, effectiveScale]);

  const numPages = doc?.numPages ?? 0;

  if (loading) {
    return <LoadingState variant="panel">正在解析 PDF 文档…</LoadingState>;
  }

  if (error || !doc) {
    return (
      <div className="file-preview-empty-inline">
        <AlertTriangle />
        <strong>无法内嵌渲染此 PDF</strong>
        <span>{error || '文件可能已加密或损坏，请使用系统应用打开。'}</span>
      </div>
    );
  }

  return (
    <div
      className={`fv-shell${darkPaper ? ' is-dark-paper' : ''}`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && (event.key === '=' || event.key === '+')) {
          event.preventDefault();
          stepZoom(0.15);
        } else if ((event.metaKey || event.ctrlKey) && event.key === '-') {
          event.preventDefault();
          stepZoom(-0.15);
        } else if ((event.metaKey || event.ctrlKey) && event.key === '0') {
          event.preventDefault();
          setZoomMode('fit-width');
        }
      }}
    >
      <div className="fv-bar" role="toolbar" aria-label="PDF 阅读控制">
        <div className="fv-bar-group">
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={sidebarOpen}
            aria-label="切换页面侧栏"
            title="目录与缩略图"
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <PanelLeft />
          </button>
          <span className="fv-bar-divider" aria-hidden="true" />
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="上一页"
            title="上一页"
            disabled={currentPage <= 1}
            onClick={() => jumpToPage(currentPage - 1)}
          >
            <ChevronLeft />
          </button>
          <input
            type="text"
            inputMode="numeric"
            className="fv-page-input"
            aria-label="当前页码"
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value.replace(/[^0-9]/g, ''))}
            onBlur={() => {
              const parsed = Number(pageInput);
              if (parsed >= 1 && parsed <= numPages) jumpToPage(parsed);
              else setPageInput(String(currentPage));
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                const parsed = Number(pageInput);
                if (parsed >= 1 && parsed <= numPages) jumpToPage(parsed);
                else setPageInput(String(currentPage));
              }
            }}
          />
          <span className="fv-page-total">/ {numPages}</span>
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="下一页"
            title="下一页"
            disabled={currentPage >= numPages}
            onClick={() => jumpToPage(currentPage + 1)}
          >
            <ChevronRight />
          </button>
        </div>

        <div className="fv-bar-group">
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="缩小"
            title="缩小"
            disabled={effectiveScale <= 0.4}
            onClick={() => stepZoom(-0.15)}
          >
            <ZoomOut />
          </button>
          <button
            type="button"
            className="fv-bar-btn fv-zoom-label"
            aria-label="重置为适应宽度"
            title="点击重置为适应宽度"
            onClick={() => setZoomMode('fit-width')}
          >
            {formatZoomPercent(effectiveScale)}
          </button>
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="放大"
            title="放大"
            disabled={effectiveScale >= 3}
            onClick={() => stepZoom(0.15)}
          >
            <ZoomIn />
          </button>
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={zoomMode === 'fit-width'}
            aria-label="适应宽度"
            title="适应宽度"
            onClick={() => setZoomMode('fit-width')}
          >
            <Maximize2 />
          </button>
          <span className="fv-bar-divider" aria-hidden="true" />
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="顺时针旋转 90 度"
            title="旋转 90°"
            onClick={() => setRotation((deg) => (deg + 90) % 360)}
          >
            <RotateCw />
          </button>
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

      <div className="fv-workspace">
        {sidebarOpen && (
          <aside className="fv-sidebar" aria-label="PDF 导航侧栏">
            <div className="fv-sidebar-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'thumbs'}
                onClick={() => setSidebarTab('thumbs')}
              >
                缩略图
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'outline'}
                onClick={() => setSidebarTab('outline')}
              >
                目录
              </button>
            </div>
            <div className="fv-sidebar-scroll">
              {sidebarTab === 'thumbs' ? (
                metrics.map((_, index) => (
                  <PdfThumbnail
                    key={index + 1}
                    doc={doc}
                    pageNumber={index + 1}
                    active={currentPage === index + 1}
                    onSelect={jumpToPage}
                  />
                ))
              ) : outline.length > 0 ? (
                <ul className="fv-outline-list">
                  {outline.map((item, idx) => (
                    <li key={`${idx}:${item.title}`}>
                      <button
                        type="button"
                        className="fv-outline-btn"
                        style={{ paddingInlineStart: `${8 + item.level * 12}px` }}
                        disabled={item.pageNumber === null}
                        onClick={() => { if (item.pageNumber) jumpToPage(item.pageNumber); }}
                        title={item.title}
                      >
                        <span>{item.title}</span>
                        {item.pageNumber !== null && <span className="fv-outline-page">{item.pageNumber}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="fv-sidebar-empty">此文档没有内嵌目录大纲</div>
              )}
            </div>
          </aside>
        )}

        <div ref={stageRef} className="fv-stage">
          <div className="fv-pdf-pages">
            {metrics.map((metric, index) => (
              <PdfPageCanvas
                key={index + 1}
                doc={doc}
                pageNumber={index + 1}
                metric={metric}
                scale={effectiveScale}
                rotation={rotation}
                onRegister={registerPage}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
