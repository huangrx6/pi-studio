import { encodeManualPairingCode, parsePairingQrUrl, zeroBytes } from '@pi-studio/remote-protocol';

export interface ExtractedPairingFragment {
  relayOrigin: string;
  manualCode: string;
}

/**
 * Extracts `#relay=...&s=...` from a QR pairing URL and immediately scrubs the
 * fragment from browser address bar and session history via `history.replaceState`,
 * ensuring the 128-bit pairing secret never lingers in URL history or screenshots.
 */
export function extractAndScrubPairingFragment(
  href: string,
  replaceUrl?: (cleanUrl: string) => void
): ExtractedPairingFragment | null {
  if (!href || !href.includes('#')) return null;
  let parsed: { relayOrigin: string; secretBytes: Uint8Array } | null = null;
  try {
    parsed = parsePairingQrUrl(href);
  } catch {
    return null;
  }
  if (!parsed) return null;

  try {
    const manualCode = encodeManualPairingCode(parsed.secretBytes);
    if (replaceUrl) {
      const clean = new URL(href);
      clean.hash = '';
      replaceUrl(clean.toString());
    }
    return {
      relayOrigin: parsed.relayOrigin,
      manualCode,
    };
  } finally {
    zeroBytes(parsed.secretBytes);
  }
}
