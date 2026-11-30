import '../styles/settings-empty-state.css';

/**
 * Domain-specific architectural SVG schematics for Pi Studio settings empty states.
 * Every fill and stroke consumes semantic CSS classes backed by palette.css tokens.
 */

/** Model providers -> router -> active default model chip. */
export function ModelEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 152 76" fill="none" aria-hidden="true">
      {/* Three upstream provider nodes */}
      <rect className="empty-art-surface" x="6" y="8" width="34" height="16" rx="4" />
      <rect className="empty-art-muted-fill" x="13" y="14.5" width="14" height="3" rx="1.5" />
      <rect className="empty-art-surface" x="6" y="30" width="34" height="16" rx="4" />
      <rect className="empty-art-muted-fill" x="13" y="36.5" width="18" height="3" rx="1.5" />
      <rect className="empty-art-surface" x="6" y="52" width="34" height="16" rx="4" />
      <rect className="empty-art-muted-fill" x="13" y="58.5" width="12" height="3" rx="1.5" />

      {/* Routing paths converging into default model card */}
      <path className="empty-art-wire-soft" d="M40 16 H56 C62 16 62 38 68 38" />
      <path className="empty-art-accent-stroke" d="M40 38 H86" />
      <path className="empty-art-wire-soft" d="M40 60 H56 C62 60 62 38 68 38" />
      <circle className="empty-art-accent-halo" cx="68" cy="38" r="6" />
      <circle className="empty-art-accent-fill" cx="68" cy="38" r="2.6" />

      {/* Active model card */}
      <rect className="empty-art-accent-soft" x="86" y="18" width="60" height="40" rx="7" />
      <circle className="empty-art-accent-fill" cx="97" cy="30" r="2.5" />
      <rect className="empty-art-muted-fill" x="104" y="28.5" width="26" height="3" rx="1.5" />
      <rect className="empty-art-cell-mid" x="95" y="39" width="38" height="2.5" rx="1.25" />
      <rect className="empty-art-cell-mid" x="95" y="46" width="24" height="2.5" rx="1.25" />
    </svg>
  );
}

/** Dormant daily usage lattice & baseline sparkline for Token Usage zero state. */
export function UsageEmptyVisual({ paused = false }: { paused?: boolean }) {
  const cols = 22;
  const rows = 4;
  const cells: Array<{ x: number; y: number; tone: string }> = [];
  for (let col = 0; col < cols; col += 1) {
    for (let row = 0; row < rows; row += 1) {
      const edgeFade = col < 2 || col > cols - 3;
      const subtleAccent = !paused && col === cols - 2 && row === 1;
      const tone = subtleAccent ? 'empty-art-cell-soft' : edgeFade ? 'empty-art-cell' : 'empty-art-cell-mid';
      cells.push({ x: 16 + col * 15, y: 10 + row * 12, tone });
    }
  }
  return (
    <svg className="empty-art-svg is-wide" viewBox="0 0 360 68" fill="none" aria-hidden="true">
      {cells.map((cell, index) => (
        <rect key={index} className={cell.tone} x={cell.x} y={cell.y} width="9" height="8" rx="2" opacity={index % 7 === 0 ? 0.45 : 0.72} />
      ))}
      <path className="empty-art-wire-soft" d="M16 58 H332" />
      {paused ? (
        <circle className="empty-art-wire" cx="335" cy="58" r="3.5" />
      ) : (
        <>
          <path className="empty-art-accent-stroke" d="M294 58 H335" />
          <circle className="empty-art-accent-halo" cx="335" cy="58" r="7" />
          <circle className="empty-art-accent-fill" cx="335" cy="58" r="3" />
        </>
      )}
    </svg>
  );
}

/** Per-request telemetry waterfall & latency stream schematic for Request Events zero state. */
export function RequestEventsEmptyVisual({ paused = false }: { paused?: boolean }) {
  return (
    <svg className="empty-art-svg is-wide" viewBox="0 0 360 68" fill="none" aria-hidden="true">
      {/* Vertical timing grid guides */}
      <path className="empty-art-wire-soft" d="M126 8 V60" />
      <path className="empty-art-wire-soft" d="M196 8 V60" />
      <path className="empty-art-wire-soft" d="M266 8 V60" />

      {/* Row 1: completed request span */}
      <circle className="empty-art-cell-mid" cx="22" cy="17" r="3" />
      <rect className="empty-art-muted-fill" x="32" y="14.5" width="46" height="5" rx="2.5" opacity="0.65" />
      <rect className="empty-art-cell" x="84" y="15" width="26" height="4" rx="2" opacity="0.7" />
      <rect className="empty-art-cell" x="126" y="13.5" width="24" height="7" rx="3.5" />
      <rect className="empty-art-cell-mid" x="153" y="13.5" width="68" height="7" rx="3.5" />
      <rect className="empty-art-cell" x="304" y="14" width="36" height="6" rx="3" opacity="0.75" />

      {/* Row 2: highlighted active / sampled request trace (TTFT + generation + cache hit) */}
      {paused ? (
        <circle className="empty-art-wire" cx="22" cy="34" r="3" />
      ) : (
        <>
          <circle className="empty-art-accent-halo" cx="22" cy="34" r="6" />
          <circle className="empty-art-accent-fill" cx="22" cy="34" r="2.8" />
        </>
      )}
      <rect className="empty-art-muted-fill" x="32" y="31.5" width="56" height="5" rx="2.5" opacity="0.82" />
      <rect className="empty-art-cell" x="94" y="32" width="18" height="4" rx="2" opacity="0.75" />
      <rect className={paused ? 'empty-art-cell' : 'empty-art-accent-soft'} x="144" y="30.5" width="32" height="7" rx="3.5" />
      <rect className={paused ? 'empty-art-cell-mid' : 'empty-art-accent-fill'} x="179" y="30.5" width="96" height="7" rx="3.5" opacity={paused ? 0.7 : 0.85} />
      <rect className={paused ? 'empty-art-cell' : 'empty-art-accent-soft'} x="298" y="31" width="42" height="6" rx="3" />

      {/* Row 3: follow-up cached request span */}
      <circle className="empty-art-cell-mid" cx="22" cy="51" r="3" />
      <rect className="empty-art-muted-fill" x="32" y="48.5" width="40" height="5" rx="2.5" opacity="0.5" />
      <rect className="empty-art-cell" x="78" y="49" width="22" height="4" rx="2" opacity="0.55" />
      <rect className="empty-art-cell" x="196" y="47.5" width="18" height="7" rx="3.5" opacity="0.8" />
      <rect className="empty-art-cell-mid" x="217" y="47.5" width="48" height="7" rx="3.5" opacity="0.65" />
      <rect className="empty-art-cell" x="310" y="48" width="30" height="6" rx="3" opacity="0.6" />
    </svg>
  );
}

/** Scheduled clock trigger -> Markdown report + artifact + audit shield for Plan Runs zero state. */
export function PlanRunsEmptyVisual() {
  return (
    <svg className="empty-art-svg plan-runs-empty-svg" viewBox="0 0 184 92" fill="none" aria-hidden="true">
      {/* Subtle timeline spine on left */}
      <path className="empty-art-wire-soft" d="M26 14 V78" />
      <circle className="empty-art-cell-mid" cx="26" cy="20" r="2.6" />
      <circle className="empty-art-cell-mid" cx="26" cy="72" r="2.6" />

      {/* Scheduled clock trigger node */}
      <circle className="empty-art-accent-halo" cx="26" cy="46" r="15" />
      <circle className="empty-art-surface" cx="26" cy="46" r="11" />
      <path className="empty-art-accent-stroke" d="M26 40.5 V46 L30 48.5" />

      {/* Flow bridge into run deliverable sheet */}
      <path className="empty-art-accent-stroke" d="M37 46 H62" />
      <path className="empty-art-accent-stroke" d="M57.5 42 L62.5 46 L57.5 50" />

      {/* Deliverable ledger sheet (report.md + files/ + audit badge) */}
      <rect className="empty-art-surface" x="68" y="12" width="104" height="68" rx="8" />
      {/* Top status bar inside deliverable */}
      <circle className="empty-art-accent-fill" cx="79" cy="24" r="2.6" />
      <rect className="empty-art-muted-fill" x="86" y="22" width="34" height="4" rx="2" />
      <rect className="empty-art-cell" x="142" y="21.5" width="20" height="5" rx="2.5" />

      {/* Markdown report lines */}
      <rect className="empty-art-cell-mid" x="77" y="34" width="66" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="77" y="41" width="52" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="77" y="48" width="58" height="3" rx="1.5" />

      {/* Bottom chips: artifact file + verified audit shield */}
      <rect className="empty-art-canvas" x="77" y="58" width="44" height="14" rx="4" />
      <rect className="empty-art-cell-mid" x="84" y="63.5" width="24" height="3" rx="1.5" />

      <rect className="empty-art-accent-soft" x="126" y="58" width="36" height="14" rx="4" />
      <path className="empty-art-accent-stroke" d="M137 65 L140.5 68 L147.5 62" />
    </svg>
  );
}

/** STDIO / HTTP transports bridging into Pi Studio MCP tool hub. */
export function McpEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 152 76" fill="none" aria-hidden="true">
      {/* STDIO node */}
      <rect className="empty-art-surface" x="6" y="10" width="42" height="22" rx="5" />
      <path className="empty-art-wire" d="M14 18 L18 21 L14 24" />
      <path className="empty-art-wire" d="M21 24 H27" />
      <rect className="empty-art-cell-mid" x="32" y="19.5" width="9" height="3" rx="1.5" />

      {/* HTTP node */}
      <rect className="empty-art-surface" x="6" y="44" width="42" height="22" rx="5" />
      <circle className="empty-art-wire" cx="18" cy="55" r="4.5" />
      <path className="empty-art-wire" d="M13.5 55 H22.5" />
      <rect className="empty-art-cell-mid" x="27" y="53.5" width="14" height="3" rx="1.5" />

      {/* Connectors into central bridge */}
      <path className="empty-art-wire" d="M48 21 H62 C68 21 68 38 74 38" />
      <path className="empty-art-wire" d="M48 55 H62 C68 55 68 38 74 38" />
      <path className="empty-art-accent-stroke" d="M74 38 H96" />
      <circle className="empty-art-accent-halo" cx="74" cy="38" r="5.5" />
      <circle className="empty-art-accent-fill" cx="74" cy="38" r="2.4" />

      {/* Tool capability grid */}
      <rect className="empty-art-accent-soft" x="96" y="14" width="50" height="48" rx="7" />
      <rect className="empty-art-canvas" x="103" y="21" width="16" height="14" rx="3" />
      <rect className="empty-art-canvas" x="123" y="21" width="16" height="14" rx="3" />
      <rect className="empty-art-canvas" x="103" y="39" width="16" height="14" rx="3" />
      <rect className="empty-art-canvas" x="123" y="39" width="16" height="14" rx="3" />
      <circle className="empty-art-accent-fill" cx="111" cy="28" r="2" />
    </svg>
  );
}

/** Repository / folder source cards feeding a SKILL.md playbook card. */
export function SkillSourceEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 152 76" fill="none" aria-hidden="true">
      {/* Stacked remote/local source cards */}
      <rect className="empty-art-surface" x="8" y="20" width="44" height="38" rx="6" />
      <rect className="empty-art-canvas" x="14" y="14" width="44" height="38" rx="6" />
      <circle className="empty-art-wire" cx="24" cy="25" r="3.5" />
      <rect className="empty-art-muted-fill" x="32" y="23.5" width="18" height="3" rx="1.5" />
      <rect className="empty-art-cell-mid" x="21" y="34" width="28" height="2.5" rx="1.25" />
      <rect className="empty-art-cell-mid" x="21" y="41" width="20" height="2.5" rx="1.25" />

      {/* Transfer arrow */}
      <path className="empty-art-accent-stroke" d="M64 38 H86" />
      <path className="empty-art-accent-stroke" d="M81 33.5 L86.5 38 L81 42.5" />

      {/* Highlighted SKILL.md playbook card */}
      <rect className="empty-art-accent-soft" x="94" y="10" width="50" height="56" rx="7" />
      <rect className="empty-art-accent-fill" x="103" y="20" width="18" height="3.2" rx="1.6" />
      <rect className="empty-art-muted-fill" x="103" y="29" width="32" height="2.6" rx="1.3" />
      <rect className="empty-art-cell-mid" x="103" y="36" width="28" height="2.6" rx="1.3" />
      <rect className="empty-art-cell-mid" x="103" y="43" width="32" height="2.6" rx="1.3" />
      <rect className="empty-art-cell-mid" x="103" y="50" width="20" height="2.6" rx="1.3" />
    </svg>
  );
}

/** Modular sandboxed extension snapping into the Pi Studio workspace frame. */
export function ExtensionEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 152 76" fill="none" aria-hidden="true">
      {/* Studio shell outline */}
      <rect className="empty-art-surface" x="8" y="10" width="90" height="56" rx="7" />
      <path className="empty-art-wire" d="M30 10 V66" />
      <rect className="empty-art-cell-mid" x="14" y="18" width="10" height="3" rx="1.5" />
      <rect className="empty-art-cell-mid" x="14" y="26" width="10" height="3" rx="1.5" />
      <rect className="empty-art-cell-mid" x="14" y="34" width="10" height="3" rx="1.5" />
      {/* Target dashed slot */}
      <rect className="empty-art-wire-soft" x="62" y="17" width="29" height="42" rx="4" />

      {/* Docking guide */}
      <path className="empty-art-accent-stroke" d="M108 38 H86" />
      <path className="empty-art-accent-stroke" d="M91 33.5 L85.5 38 L91 42.5" />

      {/* Pluggable extension panel */}
      <rect className="empty-art-accent-soft" x="108" y="14" width="36" height="48" rx="6" />
      <circle className="empty-art-accent-fill" cx="117" cy="24" r="2.4" />
      <rect className="empty-art-muted-fill" x="123" y="22.5" width="13" height="3" rx="1.5" />
      <rect className="empty-art-canvas" x="114" y="32" width="24" height="10" rx="3" />
      <rect className="empty-art-canvas" x="114" y="46" width="24" height="10" rx="3" />
    </svg>
  );
}

/** Calm archival conversation tray with restorable arc. */
export function ArchiveEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 152 76" fill="none" aria-hidden="true">
      {/* Back archived thread card */}
      <rect className="empty-art-canvas" x="26" y="12" width="72" height="30" rx="5" />
      <rect className="empty-art-cell-mid" x="35" y="20" width="28" height="2.8" rx="1.4" />
      <rect className="empty-art-cell" x="35" y="27" width="44" height="2.4" rx="1.2" />

      {/* Front archival container */}
      <rect className="empty-art-surface" x="18" y="30" width="88" height="36" rx="7" />
      <path className="empty-art-wire" d="M18 41 H48 C50 46 54 48 62 48 C70 48 74 46 76 41 H106" />
      <rect className="empty-art-muted-fill" x="53" y="54" width="18" height="3" rx="1.5" />

      {/* Restore arc */}
      <path className="empty-art-accent-stroke" d="M116 48 C132 48 134 22 114 22" />
      <path className="empty-art-accent-stroke" d="M119 17.5 L113.5 22 L119 26.5" />
      <circle className="empty-art-accent-halo" cx="116" cy="48" r="5" />
      <circle className="empty-art-accent-fill" cx="116" cy="48" r="2.2" />
    </svg>
  );
}

/** Git trunk + isolated worktree branch graph. */
export function GitEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 152 76" fill="none" aria-hidden="true">
      {/* Main branch trunk */}
      <path className="empty-art-wire" d="M18 52 H134" />
      <circle className="empty-art-canvas" cx="28" cy="52" r="4.5" />
      <circle className="empty-art-canvas" cx="68" cy="52" r="4.5" />
      <circle className="empty-art-canvas" cx="122" cy="52" r="4.5" />

      {/* Feature / worktree branch */}
      <path className="empty-art-accent-stroke" d="M32 50 C44 48 48 24 64 24 H116" />
      <circle className="empty-art-accent-halo" cx="116" cy="24" r="6" />
      <circle className="empty-art-accent-fill" cx="116" cy="24" r="2.8" />
      <circle className="empty-art-canvas" cx="84" cy="24" r="4" />

      {/* Branch label pill */}
      <rect className="empty-art-accent-soft" x="14" y="14" width="34" height="18" rx="4" />
      <rect className="empty-art-muted-fill" x="21" y="21.5" width="20" height="3" rx="1.5" />
    </svg>
  );
}

/** Compact inline badge: SKILL.md document glyph. */
export function SkillDocBadge() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path className="empty-art-glyph-stroke" d="M6.5 3.5H14L18.5 8V19.5C18.5 20.1 18.1 20.5 17.5 20.5H6.5C5.9 20.5 5.5 20.1 5.5 19.5V4.5C5.5 3.9 5.9 3.5 6.5 3.5Z" />
      <path className="empty-art-glyph-accent" d="M14 3.5V8H18.5" />
      <path className="empty-art-glyph-soft" d="M8.5 12H15.5M8.5 15.5H13.5" />
    </svg>
  );
}

/** Compact inline badge: Encrypted vault key & shield. */
export function SecretVaultBadge() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect className="empty-art-glyph-stroke" x="4.5" y="10.5" width="15" height="10" rx="2.5" />
      <path className="empty-art-glyph-stroke" d="M8.5 10.5V7.8C8.5 5.7 10.1 4 12 4C13.9 4 15.5 5.7 15.5 7.8V10.5" />
      <circle className="empty-art-accent-fill" cx="12" cy="15" r="1.6" />
      <path className="empty-art-glyph-accent" d="M12 16.5V18" />
    </svg>
  );
}

/** Compact inline badge: Authorized desktop application window. */
export function DesktopAppBadge() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect className="empty-art-glyph-stroke" x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path className="empty-art-glyph-soft" d="M3.5 9H20.5" />
      <path className="empty-art-glyph-accent" d="M9 14.3L11 16.2L15.2 12.2" />
    </svg>
  );
}

/** Compact inline badge: Desktop activity log pulse. */
export function DesktopActivityBadge() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path className="empty-art-glyph-soft" d="M4 12H7.5" />
      <path className="empty-art-glyph-accent" d="M7.5 12L10 7.5L13.5 16.5L16 12H20" />
    </svg>
  );
}

/** Compact inline badge: Browser site policy / credentials / extensions. */
export function BrowserInlineBadge({ kind }: { kind: 'password' | 'contact' | 'extension' | 'policy' }) {
  if (kind === 'password') {
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle className="empty-art-glyph-stroke" cx="9" cy="12" r="3.5" />
        <path className="empty-art-glyph-accent" d="M12.5 12H20M17 12V15M19.5 12V14.5" />
      </svg>
    );
  }
  if (kind === 'contact') {
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect className="empty-art-glyph-stroke" x="3.5" y="5" width="17" height="14" rx="2.5" />
        <circle className="empty-art-glyph-accent" cx="9.2" cy="10.5" r="2" />
        <path className="empty-art-glyph-soft" d="M6.5 15.5C7.2 14.3 8.2 13.8 9.2 13.8C10.2 13.8 11.2 14.3 11.9 15.5M14 10H17.5M14 13.5H17" />
      </svg>
    );
  }
  if (kind === 'extension') {
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect className="empty-art-glyph-stroke" x="4.5" y="4.5" width="6.5" height="6.5" rx="1.5" />
        <rect className="empty-art-glyph-accent" x="13" y="4.5" width="6.5" height="6.5" rx="1.5" />
        <rect className="empty-art-glyph-stroke" x="4.5" y="13" width="6.5" height="6.5" rx="1.5" />
        <rect className="empty-art-glyph-soft" x="13" y="13" width="6.5" height="6.5" rx="1.5" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="empty-art-glyph-stroke" cx="12" cy="12" r="7.5" />
      <path className="empty-art-glyph-soft" d="M4.8 12H19.2M12 4.5C14.2 6.8 15.2 9.3 15.2 12C15.2 14.7 14.2 17.2 12 19.5C9.8 17.2 8.8 14.7 8.8 12C8.8 9.3 9.8 6.8 12 4.5Z" />
      <circle className="empty-art-accent-fill" cx="17.5" cy="6.5" r="2" />
    </svg>
  );
}
