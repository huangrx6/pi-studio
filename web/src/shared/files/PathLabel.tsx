import '../styles/path-label.css';

/** Keep the last path components visible. Preserve the full value for copying and hover. */
export function PathLabel({ path, className = '' }: { path: string; className?: string }) {
  return <code className={`studio-path ${className}`.trim()} title={path}>
    <bdi dir="ltr">{path}</bdi>
  </code>;
}

/** Keep the extension visible when a long file name has to be shortened. */
export function FileName({ name, className = '' }: { name: string; className?: string }) {
  const dot = name.lastIndexOf('.');
  const hasExtension = dot > Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1;
  return <span className={`studio-filename ${className}`.trim()}>
    <span>{hasExtension ? name.slice(0, dot) : name}</span>
    {hasExtension && <span>{name.slice(dot)}</span>}
  </span>;
}
