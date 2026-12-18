import { MIN_PANEL_WIDTH } from './panel-width';
import { useRef } from 'react';

export function RightPanelGrip({ label, panelWidth, panelMaxWidth, resetPanel, resizePanel }: {
  label: string;
  panelWidth: number;
  panelMaxWidth: number;
  resetPanel: () => void;
  resizePanel: (value: number) => void;
}) {
  const drag = useRef(0);
  return (
    <div className="spatial-split" role="separator" aria-label={label} aria-orientation="vertical"
      title="拖动调整宽度，双击恢复默认宽度" onDoubleClick={resetPanel} aria-valuemin={MIN_PANEL_WIDTH} aria-valuemax={panelMaxWidth} aria-valuenow={panelWidth} tabIndex={0}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        drag.current = panelWidth + e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizePanel(drag.current - e.clientX); }}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); resetPanel(); return; }
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        resizePanel(panelWidth + (e.key === 'ArrowLeft' ? 24 : -24));
      }} />
  );
}
