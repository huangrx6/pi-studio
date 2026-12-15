import { useBoardStyle } from '../../BoardStyle';

export type IllustrationName =
  | 'architecture'
  | 'analytics'
  | 'ai'
  | 'team'
  | 'timeline'
  | 'code'
  | 'security'
  | 'launch'
  | 'reading'
  | 'decision'
  | 'search'
  | 'planning';

/**
 * 12 curated offline vector illustrations.
 * Adapts automatically between `sketch` (hand-drawn open ink lines) and `poster`
 * (crisp geometric editorial plates), strictly using CSS theme variables.
 */
export function KitIllustration({ name }: { name?: string }) {
  const poster = useBoardStyle()?.style === 'poster';
  if (!name) return null;
  const stroke = poster ? 'var(--poster-type)' : 'var(--wb-ink)';
  const accent = poster ? 'var(--poster-red)' : 'var(--cat-1)';
  const soft1 = poster ? 'var(--poster-teal)' : 'var(--cat-1-soft)';
  const soft2 = poster ? 'var(--poster-orange)' : 'var(--cat-2-soft)';
  const soft3 = poster ? 'var(--poster-blue)' : 'var(--cat-4-soft)';
  const sw = poster ? 2 : 1.7;

  return (
    <svg className="kit-illustration" viewBox="0 0 160 112" fill="none" aria-hidden="true">
      {name === 'architecture' && (
        <>
          <rect x="18" y="14" width="124" height="22" rx={poster ? 3 : 8} fill={soft1} stroke={stroke} strokeWidth={sw} />
          <rect x="28" y="46" width="46" height="22" rx={poster ? 3 : 8} fill={soft2} stroke={stroke} strokeWidth={sw} />
          <rect x="86" y="46" width="46" height="22" rx={poster ? 3 : 8} fill={soft3} stroke={stroke} strokeWidth={sw} />
          <rect x="44" y="78" width="72" height="20" rx={poster ? 3 : 8} fill="var(--surface-canvas)" stroke={accent} strokeWidth={sw} />
          <path d="M51 36V46 M109 36V46 M51 68L68 78 M109 68L92 78" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        </>
      )}
      {name === 'analytics' && (
        <>
          <path d="M22 92H142 M22 20V92" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
          <rect x="34" y="58" width="16" height="34" rx="4" fill={soft1} stroke={stroke} strokeWidth={sw} />
          <rect x="60" y="42" width="16" height="50" rx="4" fill={soft2} stroke={stroke} strokeWidth={sw} />
          <rect x="86" y="50" width="16" height="42" rx="4" fill={soft3} stroke={stroke} strokeWidth={sw} />
          <rect x="112" y="28" width="16" height="64" rx="4" fill={accent} fillOpacity="0.25" stroke={accent} strokeWidth={sw} />
          <path d="M32 48 L68 30 L94 38 L124 18" stroke={accent} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="124" cy="18" r="4" fill={accent} />
        </>
      )}
      {name === 'ai' && (
        <>
          <circle cx="80" cy="56" r="24" fill={soft1} stroke={accent} strokeWidth={sw} />
          <circle cx="30" cy="30" r="10" fill={soft2} stroke={stroke} strokeWidth={sw} />
          <circle cx="130" cy="30" r="10" fill={soft3} stroke={stroke} strokeWidth={sw} />
          <circle cx="30" cy="84" r="10" fill={soft3} stroke={stroke} strokeWidth={sw} />
          <circle cx="130" cy="84" r="10" fill={soft2} stroke={stroke} strokeWidth={sw} />
          <path d="M39 35L60 46 M121 35L100 46 M39 79L60 66 M121 79L100 66" stroke={stroke} strokeWidth={sw} strokeDasharray="3 3" />
          <path d="M80 44L83 53L92 56L83 59L80 68L77 59L68 56L77 53Z" fill={accent} />
        </>
      )}
      {name === 'team' && (
        <>
          <circle cx="80" cy="36" r="13" fill={soft1} stroke={accent} strokeWidth={sw} />
          <path d="M56 80C56 64 66 56 80 56C94 56 104 64 104 80" fill={soft1} stroke={accent} strokeWidth={sw} strokeLinecap="round" />
          <circle cx="38" cy="46" r="10" fill={soft2} stroke={stroke} strokeWidth={sw} />
          <path d="M22 82C22 70 29 63 38 63C46 63 51 67 53 74" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
          <circle cx="122" cy="46" r="10" fill={soft3} stroke={stroke} strokeWidth={sw} />
          <path d="M107 74C109 67 114 63 122 63C131 63 138 70 138 82" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        </>
      )}
      {name === 'timeline' && (
        <>
          <path d="M20 56H140" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
          <circle cx="38" cy="56" r="7" fill={soft1} stroke={accent} strokeWidth={sw} />
          <circle cx="80" cy="56" r="7" fill={soft2} stroke={stroke} strokeWidth={sw} />
          <circle cx="122" cy="56" r="7" fill={soft3} stroke={stroke} strokeWidth={sw} />
          <rect x="20" y="20" width="38" height="20" rx="6" fill={soft1} stroke={stroke} strokeWidth={sw} />
          <rect x="61" y="72" width="38" height="20" rx="6" fill={soft2} stroke={stroke} strokeWidth={sw} />
          <rect x="102" y="20" width="38" height="20" rx="6" fill={soft3} stroke={stroke} strokeWidth={sw} />
          <path d="M38 40V49 M80 63V72 M122 40V49" stroke={stroke} strokeWidth={sw} />
        </>
      )}
      {name === 'code' && (
        <>
          <rect x="18" y="16" width="124" height="80" rx={poster ? 4 : 10} fill="var(--surface-canvas)" stroke={stroke} strokeWidth={sw} />
          <path d="M18 34H142" stroke={stroke} strokeWidth={sw} />
          <circle cx="30" cy="25" r="2.5" fill={accent} />
          <circle cx="40" cy="25" r="2.5" fill={soft2} stroke={stroke} strokeWidth="1" />
          <circle cx="50" cy="25" r="2.5" fill={soft3} stroke={stroke} strokeWidth="1" />
          <path d="M56 50L42 62L56 74 M104 50L118 62L104 74 M86 46L74 78" stroke={accent} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {name === 'security' && (
        <>
          <path d="M80 14L124 30V58C124 80 104 94 80 100C56 94 36 80 36 58V30L80 14Z" fill={soft1} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
          <path d="M64 58L75 69L98 46" stroke={accent} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {name === 'launch' && (
        <>
          <path d="M80 14C96 28 102 50 96 74H64C58 50 64 28 80 14Z" fill={soft1} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
          <circle cx="80" cy="46" r="7" fill="var(--surface-canvas)" stroke={accent} strokeWidth={sw} />
          <path d="M64 60L48 74H64 M96 60L112 74H96" fill={soft2} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
          <path d="M72 78L80 98L88 78" fill={soft2} stroke={accent} strokeWidth={sw} strokeLinejoin="round" />
        </>
      )}
      {name === 'reading' && (
        <>
          <path d="M24 26C44 22 64 26 80 36C96 26 116 22 136 26V86C116 82 96 86 80 94C64 86 44 82 24 86V26Z" fill={soft1} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
          <path d="M80 36V94 M36 44H68 M36 56H66 M36 68H60 M92 44H124 M92 56H120" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
          <circle cx="116" cy="70" r="6" fill={soft2} stroke={accent} strokeWidth={sw} />
        </>
      )}
      {name === 'decision' && (
        <>
          <path d="M80 96V28 M40 42H120" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
          <path d="M40 42L26 68H54L40 42Z M120 42L106 68H134L120 42Z" fill={soft1} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
          <circle cx="80" cy="28" r="6" fill={accent} />
          <path d="M58 96H102" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        </>
      )}
      {name === 'search' && (
        <>
          <circle cx="70" cy="50" r="28" fill={soft1} stroke={stroke} strokeWidth={sw} />
          <circle cx="70" cy="50" r="16" fill="var(--surface-canvas)" stroke={accent} strokeWidth={sw} strokeDasharray="4 3" />
          <path d="M91 71L124 96" stroke={stroke} strokeWidth="4" strokeLinecap="round" />
          <circle cx="122" cy="30" r="6" fill={soft2} stroke={stroke} strokeWidth={sw} />
          <circle cx="30" cy="78" r="5" fill={soft3} stroke={stroke} strokeWidth={sw} />
        </>
      )}
      {name === 'planning' && (
        <>
          <rect x="24" y="20" width="112" height="76" rx={poster ? 4 : 10} fill="var(--surface-canvas)" stroke={stroke} strokeWidth={sw} />
          <path d="M24 38H136 M54 14V26 M106 14V26" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
          <rect x="38" y="48" width="24" height="14" rx="4" fill={soft1} stroke={accent} strokeWidth="1.4" />
          <rect x="68" y="48" width="54" height="14" rx="4" fill={soft2} stroke={stroke} strokeWidth="1.2" />
          <rect x="38" y="70" width="52" height="14" rx="4" fill={soft3} stroke={stroke} strokeWidth="1.2" />
          <circle cx="110" cy="77" r="7" fill={soft1} stroke={accent} strokeWidth="1.5" />
        </>
      )}
    </svg>
  );
}
