export type BrowserSearchEngineId = 'google' | 'bing' | 'baidu' | 'duckduckgo' | 'off';

export const SEARCH_ENGINE_CATALOG: ReadonlyArray<{
  id: BrowserSearchEngineId;
  label: string;
  template: string;
}> = [
  { id: 'google', label: 'Google', template: 'https://www.google.com/search?q={q}' },
  { id: 'bing', label: 'Bing', template: 'https://www.bing.com/search?q={q}' },
  { id: 'baidu', label: '百度', template: 'https://www.baidu.com/s?wd={q}' },
  { id: 'duckduckgo', label: 'DuckDuckGo', template: 'https://duckduckgo.com/?q={q}' },
  { id: 'off', label: '关闭（仅访问网址）', template: '' },
];

export function searchEngineLabel(id?: string): string {
  return SEARCH_ENGINE_CATALOG.find((item) => item.id === id)?.label || 'Google';
}

/**
 * Address-bar normalisation for the in-app browser.
 *
 * Users type bare hosts far more often than full URLs. Local HTML is also a
 * supported explicit target, while other schemes are refused instead of being
 * silently turned into a search or a `file:` navigation.
 */
export function normalizeBrowserTarget(input: string) {
  const text = String(input || '').trim();
  if (!text) return '';
  if (/^https?:\/\//i.test(text)) return text;
  if (/^file:\/\//i.test(text)) {
    try {
      const target = new URL(text);
      const pathname = decodeURIComponent(target.pathname || '');
      if (target.protocol === 'file:' && /\.html?$/i.test(pathname)) return target.href;
    } catch {
      // Fall through to the normal invalid-target result.
    }
    return '';
  }
  // Absolute local HTML path → file URL (Agent/report links often omit file://).
  if ((text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text)) && /\.html?$/i.test(text.split(/[?#]/)[0] || '')) {
    const normalized = text.replace(/\\/g, '/');
    const pathname = normalized.startsWith('/') ? normalized : `/${normalized}`;
    const encoded = pathname
      .split('/')
      .map((part, index) => (index === 0 ? '' : encodeURIComponent(part)))
      .join('/');
    return `file://${encoded}`;
  }
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/i.test(text) || /^localhost(:\d+)?([/?#].*)?$/i.test(text)) {
    return `https://${text}`;
  }
  return '';
}

/**
 * Resolve address bar submission with optional search-engine fallback for
 * free-text queries (still blocks explicit dangerous schemes & non-HTML local paths).
 */
export function resolveBrowserAddressInput(
  input: string,
  searchEngine: BrowserSearchEngineId | string = 'google',
): string {
  const direct = normalizeBrowserTarget(input);
  if (direct) return direct;
  const text = String(input || '').trim();
  if (!text) return '';
  // Never turn explicit schemes (javascript:, file:, data:) or absolute local paths into web searches.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return '';
  if (text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text)) return '';
  const engine = SEARCH_ENGINE_CATALOG.find((item) => item.id === searchEngine);
  if (!engine || !engine.template) return '';
  return engine.template.replace('{q}', encodeURIComponent(text));
}

export function isLocalBrowserUrl(url: string): boolean {
  const raw = String(url || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'file:'
      || parsed.hostname === 'localhost'
      || parsed.hostname === '127.0.0.1'
      || parsed.hostname === '[::1]'
      || parsed.hostname.endsWith('.localhost');
  } catch {
    return raw.startsWith('file:')
      || raw.startsWith('/')
      || raw.startsWith('~/')
      || raw.startsWith('./')
      || raw.startsWith('../')
      || /^[A-Za-z]:[\\/]/.test(raw)
      || /^localhost(?::\d+)?(?:[/?#].*)?$/i.test(raw)
      || /^127\.0\.0\.1(?::\d+)?(?:[/?#].*)?$/i.test(raw);
  }
}
