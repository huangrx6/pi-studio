import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Grid2x2,
  Maximize2,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { FilePreviewResult } from '../../../types/file-preview-types';
import '../../styles/file-viewers.css';

export function ImageViewer({ file }: { file: FilePreviewResult }) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<'fit' | 'manual'>('fit');
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [checkerboard, setCheckerboard] = useState(false);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [panning, setPanning] = useState(false);
  const panOriginRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null);

  useLayoutEffect(() => {
    setFailed(false);
    setMode('fit');
    setScale(1);
    setRotation(0);
    setNatural(null);
  }, [file.dataUrl]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      setViewport({ width: contentRect.width, height: contentRect.height });
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [file.dataUrl, failed]);

  if (!file.dataUrl) {
    return (
      <div className="file-preview-empty-inline">
        <strong>没有可预览的图片内容</strong>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="file-preview-empty-inline">
        <AlertTriangle />
        <strong>这个图片无法在 Studio 中显示</strong>
        <span>{file.unavailableReason || '文件可能已损坏，或当前系统不支持该编码。'}</span>
      </div>
    );
  }

  const isManual = mode === 'manual';

  const turned = rotation % 180 !== 0;
  const width = natural ? (turned ? natural.height : natural.width) : 0;
  const height = natural ? (turned ? natural.width : natural.height) : 0;
  const fit = width && height ? Math.min(3, viewport.width / width, viewport.height / height) : 0;
  const zoom = isManual ? scale : fit;
  const minZoom = Math.min(fit, 0.1);

  function stepZoom(delta: number) {
    setMode('manual');
    setScale(prev => Math.min(4, Math.max(minZoom, (isManual ? prev : fit) * (1.25 ** (delta / 0.25)))));
  }

  return (
    <div className="fv-shell">
      <div className="fv-bar" role="toolbar" aria-label="图片预览控制">
        <div className="fv-bar-group">
          {natural && (
            <span className="fv-bar-pill">{natural.width} × {natural.height}</span>
          )}
        </div>
        <div className="fv-bar-group">
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="缩小"
            title="缩小"
            disabled={!zoom || zoom <= minZoom}
            onClick={() => stepZoom(-0.25)}
          >
            <ZoomOut />
          </button>
          <button
            type="button"
            className="fv-bar-btn fv-zoom-label"
            aria-label="切换 100% 原始尺寸"
            title="点击切换原始尺寸 1:1"
            onClick={() => {
              if (mode === 'fit') {
                setMode('manual');
                setScale(1);
              } else {
                setMode('fit');
                setScale(1);
              }
            }}
          >
            {mode === 'fit' ? '适应' : Math.round(scale * 100) + '%'}
          </button>
          <button
            type="button"
            className="fv-bar-btn"
            aria-label="放大"
            title="放大"
            disabled={!zoom || zoom >= 4}
            onClick={() => stepZoom(0.25)}
          >
            <ZoomIn />
          </button>
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={mode === 'fit'}
            aria-label="适应窗口"
            title="适应窗口"
            onClick={() => { setMode('fit'); setScale(1); }}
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
            aria-pressed={checkerboard}
            aria-label="切换透明背景棋盘格"
            title="透明背景网格"
            onClick={() => setCheckerboard((prev) => !prev)}
          >
            <Grid2x2 />
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className={`fv-image-stage${checkerboard ? ' is-checkerboard' : ''}${isManual ? ' is-pannable' : ''}${panning ? ' is-panning' : ''}`}
        onWheel={(event) => {
          if (!event.ctrlKey && !event.metaKey) return;
          event.preventDefault();
          stepZoom(event.deltaY < 0 ? 0.15 : -0.15);
        }}
        onPointerDown={(event) => {
          if (!isManual || event.button !== 0 || !stageRef.current) return;
          panOriginRef.current = {
            x: event.clientX,
            y: event.clientY,
            scrollLeft: stageRef.current.scrollLeft,
            scrollTop: stageRef.current.scrollTop,
          };
          setPanning(true);
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const origin = panOriginRef.current;
          const stage = stageRef.current;
          if (!origin || !stage) return;
          stage.scrollLeft = origin.scrollLeft - (event.clientX - origin.x);
          stage.scrollTop = origin.scrollTop - (event.clientY - origin.y);
        }}
        onPointerUp={() => {
          panOriginRef.current = null;
          setPanning(false);
        }}
        onPointerCancel={() => {
          panOriginRef.current = null;
          setPanning(false);
        }}
      >
        <div className="fv-image-bounds" style={{ width: width * zoom, height: height * zoom }}>
          <img
            className="fv-image-canvas"
            src={file.dataUrl}
            alt={file.name}
            draggable={false}
            style={{
              width: (natural?.width ?? 0) * zoom,
              height: (natural?.height ?? 0) * zoom,
              transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
            }}
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                setNatural({ width: img.naturalWidth, height: img.naturalHeight });
              }
            }}
            onDoubleClick={() => {
              if (mode === 'fit') {
                setMode('manual');
                setScale(1);
              } else {
                setMode('fit');
                setScale(1);
              }
            }}
            onError={() => setFailed(true)}
          />
        </div>
      </div>
    </div>
  );
}
