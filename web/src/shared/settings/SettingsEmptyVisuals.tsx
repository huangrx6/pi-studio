import '../styles/settings-empty-state.css';

export function LogsEmptyVisual({ healthy = false }: { healthy?: boolean }) {
  const haloClass = healthy ? 'empty-art-success-halo' : 'empty-art-accent-halo';
  const fillClass = healthy ? 'empty-art-success-fill' : 'empty-art-accent-fill';
  const softClass = healthy ? 'empty-art-success-soft' : 'empty-art-accent-soft';
  const strokeClass = healthy ? 'empty-art-success-stroke' : 'empty-art-accent-stroke';

  return (
    <svg className="empty-art-svg is-log-stage" viewBox="0 0 228 96" fill="none" aria-hidden="true">
      {/* Miniature log inspector window */}
      <rect className="empty-art-surface" x="10" y="12" width="112" height="72" rx="8" />
      <path className="empty-art-wire-soft" d="M10 28 H122" />
      <circle className="empty-art-cell-mid" cx="21" cy="20" r="2" />
      <circle className="empty-art-cell-mid" cx="28" cy="20" r="2" />
      <circle className="empty-art-cell-mid" cx="35" cy="20" r="2" />
      <rect className="empty-art-cell" x="80" y="17.5" width="32" height="5" rx="2.5" />

      {/* Stream Row 1 */}
      <circle className="empty-art-cell-mid" cx="22" cy="40" r="2.2" />
      <rect className="empty-art-muted-fill" x="30" y="38.2" width="38" height="3.6" rx="1.8" opacity="0.6" />
      <rect className="empty-art-cell" x="90" y="38.5" width="22" height="3" rx="1.5" />

      {/* Stream Row 2 (highlighted signal row) */}
      <rect className={softClass} x="16" y="48.5" width="100" height="14" rx="4" />
      <circle className={fillClass} cx="24" cy="55.5" r="2.5" />
      <rect className="empty-art-muted-fill" x="32" y="53.7" width="46" height="3.6" rx="1.8" opacity="0.88" />
      <rect className="empty-art-cell-mid" x="88" y="54" width="22" height="3" rx="1.5" />

      {/* Stream Row 3 */}
      <circle className="empty-art-cell-mid" cx="22" cy="71" r="2.2" />
      <rect className="empty-art-muted-fill" x="30" y="69.2" width="30" height="3.6" rx="1.8" opacity="0.45" />
      <rect className="empty-art-cell" x="96" y="69.5" width="16" height="3" rx="1.5" />

      {/* Telemetry flow connector */}
      <path className="empty-art-wire-soft" d="M122 36 H134 C140 36 142 48 148 48" />
      <path className={strokeClass} d="M122 55.5 H142 C146 55.5 147 48 152 48" />
      <circle className={haloClass} cx="136" cy="55.5" r="5" />
      <circle className={fillClass} cx="136" cy="55.5" r="2.1" />

      {/* Concentric status emblem */}
      <circle className="empty-art-wire-soft" cx="182" cy="48" r="30" />
      <circle className={haloClass} cx="182" cy="48" r="21" />
      <circle className="empty-art-surface" cx="182" cy="48" r="14.5" />
      <circle className={softClass} cx="182" cy="48" r="14.5" />
      {healthy ? (
        <path className={strokeClass} d="M175.8 48.2 L180.1 52.4 L188.6 43.8" />
      ) : (
        <>
          <circle className={strokeClass} cx="180.5" cy="46.5" r="5.2" />
          <path className={strokeClass} d="M184.4 50.4 L188.2 54.2" />
          <circle className={fillClass} cx="180.5" cy="46.5" r="1.4" />
        </>
      )}
    </svg>
  );
}

/** Remote explorer tree -> code editor canvas schematic for Remote Workspace IDE empty state. */
export function RemoteCodeEmptyVisual() {
  return (
    <svg className="empty-art-svg is-ide-stage" viewBox="0 0 184 92" fill="none" aria-hidden="true">
      {/* Left miniature tree rail */}
      <rect className="empty-art-surface" x="10" y="12" width="48" height="68" rx="7" />
      <rect className="empty-art-cell-mid" x="18" y="22" width="20" height="3.5" rx="1.75" />
      <rect className="empty-art-accent-soft" x="15" y="31" width="38" height="12" rx="3.5" />
      <circle className="empty-art-accent-fill" cx="21" cy="37" r="2" />
      <rect className="empty-art-muted-fill" x="26" y="35.3" width="21" height="3.4" rx="1.7" opacity="0.82" />
      <rect className="empty-art-cell" x="22" y="49" width="24" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="22" y="58" width="18" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="18" y="67" width="26" height="3" rx="1.5" />

      {/* Connection bridge */}
      <path className="empty-art-accent-stroke" d="M58 37 H78" />
      <circle className="empty-art-accent-halo" cx="68" cy="37" r="5.5" />
      <circle className="empty-art-accent-fill" cx="68" cy="37" r="2.2" />

      {/* Right editor canvas */}
      <rect className="empty-art-surface" x="78" y="12" width="96" height="68" rx="7" />
      <path className="empty-art-wire-soft" d="M78 26 H174" />
      <rect className="empty-art-accent-soft" x="86" y="17" width="28" height="5" rx="2.5" />
      <rect className="empty-art-cell" x="119" y="17.5" width="18" height="4" rx="2" />
      {/* Code lines */}
      <rect className="empty-art-accent-fill" x="88" y="34" width="18" height="3.2" rx="1.6" opacity="0.72" />
      <rect className="empty-art-muted-fill" x="110" y="34" width="36" height="3.2" rx="1.6" opacity="0.65" />
      <rect className="empty-art-cell-mid" x="96" y="44" width="52" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="96" y="53" width="38" height="3" rx="1.5" />
      <rect className="empty-art-cell-mid" x="88" y="62" width="28" height="3" rx="1.5" />
      <rect className="empty-art-accent-soft" x="120" y="61" width="22" height="5" rx="2.5" />
    </svg>
  );
}
