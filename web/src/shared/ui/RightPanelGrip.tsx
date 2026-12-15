import { useRef } from 'react';

export function RightPanelGrip({ label, panelWidth, panelMaxWidth, resizePanel }: {
  label: string;
  panelWidth: number;
  panelMaxWidth: number;
  resizePanel: (value: number) => void;
}) {
  const drag = useRef(0);
  return (
    <div className="spatial-split" role="separator" aria-label={label} aria-orientation="vertical"
      aria-valuemin={320} aria-valuemax={panelMaxWidth} aria-valuenow={panelWidth} tabIndex={0}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        drag.current = panelWidth + e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizePanel(drag.current - e.clientX); }}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        resizePanel(panelWidth + (e.key === 'ArrowLeft' ? 24 : -24));
      }} />
  );
}
