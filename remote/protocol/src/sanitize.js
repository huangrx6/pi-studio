// Security Invariant 7: strip ASCII controls, C1 controls, zero-width and Unicode bidi
// override/isolate formatting characters, then truncate to maxLen codepoints.
const UNSAFE_PEER_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

export const MAX_PEER_LABEL_LENGTH = 32;

export function sanitizePeerString(value, maxLen = MAX_PEER_LABEL_LENGTH) {
  if (typeof value !== 'string') return '';
  const stripped = value
    .replace(UNSAFE_PEER_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '';
  const codepoints = Array.from(stripped);
  return codepoints.length <= maxLen ? stripped : codepoints.slice(0, maxLen).join('').trim();
}
