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

/** Recurring calendar schedule -> independent & project plan cards for Plans zero state. */
export function PlansEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 152 76" fill="none" aria-hidden="true">
      {/* Schedule calendar card */}
      <rect className="empty-art-surface" x="6" y="14" width="46" height="48" rx="6" />
      <path className="empty-art-wire" d="M17 10 V17 M41 10 V17" />
      <path className="empty-art-wire-soft" d="M6 26 H52" />
      <rect className="empty-art-cell-mid" x="13" y="33" width="8" height="6" rx="1.5" />
      <rect className="empty-art-cell-mid" x="25" y="33" width="8" height="6" rx="1.5" />
      <rect className="empty-art-cell" x="37" y="33" width="8" height="6" rx="1.5" />
      <rect className="empty-art-cell" x="13" y="45" width="8" height="6" rx="1.5" />
      <rect className="empty-art-accent-soft" x="25" y="45" width="8" height="6" rx="1.5" />
      <rect className="empty-art-cell-mid" x="37" y="45" width="8" height="6" rx="1.5" />

      {/* Dispatch connectors */}
      <path className="empty-art-accent-stroke" d="M52 38 H72 C78 38 78 24 84 24 H88" />
      <path className="empty-art-wire-soft" d="M68 38 C75 38 75 52 84 52 H88" />
      <circle className="empty-art-accent-halo" cx="68" cy="38" r="5.5" />
      <circle className="empty-art-accent-fill" cx="68" cy="38" r="2.4" />

      {/* Active scheduled plan card */}
      <rect className="empty-art-accent-soft" x="88" y="12" width="58" height="24" rx="6" />
      <circle className="empty-art-accent-fill" cx="98" cy="24" r="2.6" />
      <rect className="empty-art-muted-fill" x="105" y="20" width="26" height="3" rx="1.5" />
      <rect className="empty-art-cell-mid" x="105" y="26.5" width="18" height="2.5" rx="1.25" />

      {/* Secondary project plan card */}
      <rect className="empty-art-surface" x="88" y="42" width="58" height="22" rx="6" />
      <circle className="empty-art-cell-mid" cx="98" cy="53" r="2.4" />
      <rect className="empty-art-muted-fill" x="105" y="49.5" width="22" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="105" y="55.5" width="30" height="2.5" rx="1.25" />
    </svg>
  );
}

/** Scheduled clock trigger -> Markdown report + artifact + audit shield for Plan Runs zero state. */
export function PlanRunsEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 184 92" fill="none" aria-hidden="true">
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

/** Local terminal node bridged over SSH to remote server cards for Remote Hosts zero state. */
export function RemoteHostsEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 184 92" fill="none" aria-hidden="true">
      {/* Local studio terminal node */}
      <rect className="empty-art-surface" x="10" y="28" width="46" height="36" rx="7" />
      <path className="empty-art-accent-stroke" d="M22 42 L27 46 L22 50" />
      <path className="empty-art-wire" d="M31 50 H43" />

      {/* Encrypted SSH bridge */}
      <path className="empty-art-accent-stroke" d="M56 46 H92" />
      <circle className="empty-art-accent-halo" cx="74" cy="46" r="8" />
      <circle className="empty-art-accent-fill" cx="74" cy="46" r="3" />

      {/* Stacked remote host rack */}
      <rect className="empty-art-surface" x="98" y="14" width="76" height="26" rx="6" />
      <circle className="empty-art-accent-fill" cx="110" cy="27" r="3" />
      <rect className="empty-art-muted-fill" x="119" y="23" width="28" height="3.5" rx="1.75" />
      <rect className="empty-art-cell" x="119" y="29" width="42" height="2.5" rx="1.25" />

      <rect className="empty-art-surface" x="98" y="50" width="76" height="26" rx="6" />
      <circle className="empty-art-cell-mid" cx="110" cy="63" r="3" />
      <rect className="empty-art-muted-fill" x="119" y="59" width="32" height="3.5" rx="1.75" />
      <rect className="empty-art-cell" x="119" y="65" width="38" height="2.5" rx="1.25" />
    </svg>
  );
}

/** Remote SFTP workspace folder paired with SHA256 CAS verification shield. */
export function RemoteWorkspacesEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 184 92" fill="none" aria-hidden="true">
      {/* Remote folder sheet */}
      <path className="empty-art-surface" d="M18 24 C18 20.7 20.7 18 24 18 H56 L64 26 H112 C115.3 26 118 28.7 118 32 V68 C118 71.3 115.3 74 112 74 H24 C20.7 74 18 71.3 18 68 Z" />
      <rect className="empty-art-muted-fill" x="30" y="38" width="44" height="3.5" rx="1.75" />
      <rect className="empty-art-cell-mid" x="30" y="47" width="64" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="30" y="55" width="50" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="30" y="63" width="36" height="3" rx="1.5" />

      {/* Bridge to CAS verification badge */}
      <path className="empty-art-accent-stroke" d="M118 48 H134" />
      <circle className="empty-art-accent-halo" cx="152" cy="48" r="18" />
      <rect className="empty-art-accent-soft" x="139" y="35" width="26" height="26" rx="7" />
      <path className="empty-art-accent-stroke" d="M146.5 48.5 L150.5 52.5 L158.5 44" />
    </svg>
  );
}

/** Local loopback port (127.0.0.1) bridged through an encrypted SSH tunnel to a remote service. */
export function RemoteTunnelsEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 184 92" fill="none" aria-hidden="true">
      {/* Local loopback node */}
      <rect className="empty-art-surface" x="10" y="24" width="52" height="44" rx="7" />
      <circle className="empty-art-accent-fill" cx="22" cy="36" r="2.8" />
      <rect className="empty-art-muted-fill" x="29" y="34" width="24" height="3.5" rx="1.75" />
      <rect className="empty-art-canvas" x="18" y="46" width="36" height="14" rx="4" />
      <rect className="empty-art-cell-mid" x="24" y="51.5" width="24" height="3" rx="1.5" />

      {/* Encrypted SSH pipe */}
      <path className="empty-art-accent-stroke" d="M62 40 H122" />
      <path className="empty-art-wire" d="M62 52 H122" />
      <circle className="empty-art-accent-halo" cx="92" cy="46" r="10" />
      <circle className="empty-art-accent-fill" cx="92" cy="46" r="3.5" />

      {/* Remote internal VPC service */}
      <rect className="empty-art-accent-soft" x="122" y="24" width="52" height="44" rx="7" />
      <rect className="empty-art-canvas" x="130" y="33" width="36" height="10" rx="3" />
      <rect className="empty-art-canvas" x="130" y="48" width="36" height="10" rx="3" />
      <circle className="empty-art-accent-fill" cx="137" cy="38" r="2" />
      <circle className="empty-art-cell-mid" cx="137" cy="53" r="2" />
    </svg>
  );
}

/** WAL-First remote placement pipeline: dispatch -> atomic slot -> OS liveness probe. */
export function RemotePlacementsEmptyVisual() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 184 92" fill="none" aria-hidden="true">
      {/* WAL task ledger */}
      <rect className="empty-art-surface" x="10" y="20" width="46" height="52" rx="7" />
      <rect className="empty-art-accent-fill" x="18" y="30" width="20" height="3.5" rx="1.75" />
      <rect className="empty-art-cell-mid" x="18" y="40" width="30" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="18" y="48" width="26" height="3" rx="1.5" />
      <rect className="empty-art-cell" x="18" y="56" width="22" height="3" rx="1.5" />

      {/* Atomic slot gate */}
      <path className="empty-art-accent-stroke" d="M56 46 H78" />
      <circle className="empty-art-accent-halo" cx="88" cy="46" r="11" />
      <rect className="empty-art-surface" x="80" y="38" width="16" height="16" rx="4" />
      <circle className="empty-art-accent-fill" cx="88" cy="46" r="3" />
      <path className="empty-art-accent-stroke" d="M98 46 H120" />

      {/* Remote OS process card */}
      <rect className="empty-art-surface" x="120" y="22" width="54" height="48" rx="7" />
      <circle className="empty-art-accent-fill" cx="132" cy="35" r="3" />
      <rect className="empty-art-muted-fill" x="140" y="33" width="24" height="3.5" rx="1.75" />
      <path className="empty-art-accent-stroke" d="M129 52 H137 L141 45 L146 58 L150 50 L154 52 H164" />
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

/** Structured log stream -> telemetry trace -> healthy radar or filter reticle for LogViewer empty state. */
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

/** 24×24 precision optical filter badge for inline filter empty states. */
export function FilterEmptyBadge() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="empty-art-glyph-stroke" cx="10.5" cy="10.5" r="5.5" />
      <path className="empty-art-glyph-accent" d="M14.8 14.8 L19.2 19.2" />
      <circle className="empty-art-accent-fill" cx="10.5" cy="10.5" r="1.6" />
    </svg>
  );
}
