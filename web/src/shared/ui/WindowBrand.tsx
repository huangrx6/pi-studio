export function WindowBrand({ compact = false }: { compact?: boolean }) {
  return <div className="spatial-brand" data-compact={compact || undefined} aria-label="Weave">
    <span aria-hidden="true" className="studio-weave pi-mark" />
    {!compact && <span aria-hidden="true" className="spatial-brand-tail">eave</span>}
  </div>;
}
