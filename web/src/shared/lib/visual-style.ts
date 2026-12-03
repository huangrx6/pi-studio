import { useEffect, useState } from 'react';
import { DEFAULT_PREFERENCES, type VisualStyle } from './preferences';

function readDocumentVisualStyle(): VisualStyle {
  if (typeof document === 'undefined') return DEFAULT_PREFERENCES.visualStyle;
  return document.documentElement.dataset.visualStyle === 'pop3d' ? 'pop3d' : 'sculpture';
}

export function useVisualStyle(): VisualStyle {
  const [style, setStyle] = useState<VisualStyle>(readDocumentVisualStyle);

  useEffect(() => {
    setStyle(readDocumentVisualStyle());
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const observer = new MutationObserver(() => {
      setStyle(readDocumentVisualStyle());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-visual-style'],
    });
    return () => observer.disconnect();
  }, []);

  return style;
}
