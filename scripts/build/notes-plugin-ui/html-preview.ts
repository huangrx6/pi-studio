import { request, type LocalAsset } from './bridge';
import type { previewColor } from './appearance';

const DATA_IMAGE = /^data:image\/(?:png|gif|jpeg|webp|avif|svg\+xml)[;,]/i;
const STATIC_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
const INTERACTIVE_CSP = "default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src blob: data:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
const JS_SCRIPT_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module', 'text/ecmascript', 'application/ecmascript']);

export type HtmlPreviewResult = {
  html: string;
  hasScripts: boolean;
};

/**
 * Build a network-free HTML preview document.
 * - `interactive: true` (default): preserves inline scripts, inline event
 *   handlers, `<template>`, and inlines local relative `.js` files while
 *   stripping remote scripts and dangerous embeds. Rendered inside the
 *   host-served opaque-origin `pi-ext://sandbox/preview.html` frame
 *   (`sandbox="allow-scripts allow-downloads"`), so SVG/table/chart generators
 *   and PNG/SVG export buttons work offline with zero host or network access.
 * - `interactive: false`: removes all scripts, event handlers, and templates
 *   for strict scriptless static viewing (`sandbox=""`).
 */
export async function htmlPreview(
  source: string,
  from: string,
  library: string,
  { background, foreground, scheme }: ReturnType<typeof previewColor>,
  { interactive = true }: { interactive?: boolean } = {},
): Promise<HtmlPreviewResult> {
  const document = new DOMParser().parseFromString(source, 'text/html');
  const rawScripts = [...document.querySelectorAll('script')];
  const hasScripts = rawScripts.some((node) => {
    const type = (node.getAttribute('type') || '').trim().toLowerCase();
    return JS_SCRIPT_TYPES.has(type) && (Boolean(node.textContent?.trim()) || Boolean(node.getAttribute('src')?.trim()));
  });

  const stripSelector = interactive
    ? 'iframe, frame, frameset, object, embed, base, meta, form'
    : 'script, iframe, frame, frameset, object, embed, base, meta, form, template';
  document.querySelectorAll(stripSelector).forEach(node => node.remove());

  if (!interactive) {
    document.querySelectorAll('*').forEach(element => {
      for (const attr of [...element.attributes]) {
        if (attr.name.toLowerCase().startsWith('on')) element.removeAttribute(attr.name);
      }
    });
  }

  document.querySelectorAll('[srcset], [poster], [background], [ping], [target], [autofocus]').forEach(node => {
    for (const attribute of ['srcset', 'poster', 'background', 'ping', 'target', 'autofocus']) node.removeAttribute(attribute);
  });
  document.querySelectorAll('a[href], area[href], svg [href], svg [xlink\\:href]').forEach(node => {
    const href = node.getAttribute('href');
    if (href && !href.startsWith('#')) node.removeAttribute('href');
    const xlink = node.getAttribute('xlink:href');
    if (xlink && !xlink.startsWith('#')) node.removeAttribute('xlink:href');
  });

  let remaining = 12 * 1024 * 1024;
  const assets = new Map<string, Promise<LocalAsset | null>>();
  function local(href: string, base = from) {
    if (!href || /^[a-z][a-z\d+.-]*:|^\//i.test(href)) return Promise.resolve(null);
    const key = base + '\n' + href;
    if (!assets.has(key) && assets.size < 48) {
      assets.set(key, request<LocalAsset>('asset', { from: base, href, library }).then(asset => {
        remaining -= asset.dataUrl?.length ?? asset.css?.length ?? asset.js?.length ?? 0;
        return remaining >= 0 ? asset : null;
      }).catch(() => null));
    }
    return assets.get(key) ?? Promise.resolve(null);
  }

  async function css(text: string, base: string) {
    const withoutImports = text.replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;]*;/gi, '');
    const urls = [...withoutImports.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/gi)];
    const replacements = await Promise.all(urls.map(async match => {
      const href = match[1] ?? match[2] ?? match[3];
      if (DATA_IMAGE.test(href)) return match[0];
      const asset = await local(href, base);
      return asset?.dataUrl ? 'url("' + asset.dataUrl + '")' : 'none';
    }));
    let index = 0;
    return withoutImports.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/gi, () => replacements[index++]);
  }

  await Promise.all([
    ...[...document.querySelectorAll('img[src]')].map(async image => {
      const href = image.getAttribute('src') ?? '';
      if (DATA_IMAGE.test(href)) return;
      image.removeAttribute('src');
      const asset = await local(href);
      if (asset?.dataUrl) image.setAttribute('src', asset.dataUrl);
    }),
    ...[...document.querySelectorAll('link')].map(async link => {
      if (link.rel.toLowerCase() === 'stylesheet') {
        const asset = await local(link.getAttribute('href') ?? '');
        if (asset?.css) {
          const style = document.createElement('style');
          style.textContent = (await css(asset.css, asset.path)).replace(/<\/style/gi, '<\\/style');
          link.replaceWith(style);
          return;
        }
      }
      link.remove();
    }),
    ...[...document.querySelectorAll('style')].map(async style => {
      style.textContent = (await css(style.textContent ?? '', from)).replace(/<\/style/gi, '<\\/style');
    }),
    ...[...document.querySelectorAll('[style]')].map(async element => {
      element.setAttribute('style', await css(element.getAttribute('style') ?? '', from));
    }),
    ...(interactive
      ? [...document.querySelectorAll('script')].map(async script => {
          const type = (script.getAttribute('type') || '').trim().toLowerCase();
          if (!JS_SCRIPT_TYPES.has(type)) return; // Preserve JSON/data script blocks as-is
          const src = (script.getAttribute('src') || '').trim();
          if (!src) return; // Keep inline script as-is for sandboxed preview frame
          const asset = await local(src);
          if (!asset?.js) {
            script.remove(); // Strip external/remote network scripts
            return;
          }
          script.removeAttribute('src');
          script.removeAttribute('integrity');
          script.removeAttribute('crossorigin');
          script.removeAttribute('nonce');
          script.textContent = asset.js.replace(/<\/script/gi, '<\\/script');
        })
      : []),
  ]);

  const defaults = document.createElement('style');
  defaults.textContent = 'html{color-scheme:' + scheme + ';background:' + background + ';color:' + foreground
    + '}body{margin:24px;font-family:system-ui,sans-serif;line-height:1.65}img,video{max-width:100%;height:auto}pre{overflow:auto}';
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = interactive ? INTERACTIVE_CSP : STATIC_CSP;
  const charset = document.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  document.head.prepend(charset, policy, defaults);

  return {
    html: '<!doctype html>\n' + document.documentElement.outerHTML,
    hasScripts,
  };
}
