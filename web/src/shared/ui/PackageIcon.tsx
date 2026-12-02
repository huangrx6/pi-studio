import { useEffect, useState } from 'react';
import { Package } from 'lucide-react';

function isRenderableIconSource(source?: string): source is string {
  return Boolean(source && (source.startsWith('data:image/png;base64,') || source.startsWith('https://')));
}

export function PackageIcon({ source, fallback = true, name }: { source?: string; fallback?: boolean; name?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [source]);
  if (isRenderableIconSource(source) && !failed) {
    return (
      <img
        className="studio-package-mark"
        src={source}
        alt=""
        width={16}
        height={16}
        draggable={false}
        onError={() => setFailed(true)}
      />
    );
  }
  if (!fallback) return null;
  const words = name?.match(/[\p{L}\p{N}]+/gu);
  if (words?.length) {
    const initials = words.slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
    return <span className="plugin-package-initials" aria-hidden="true">{initials}</span>;
  }
  return <Package aria-hidden="true" />;
}
