/**
 * Renderer navigation and Content-Security-Policy policy.
 *
 * Keeping URL decisions in a dependency-free module makes the Electron window
 * wiring reviewable and testable without booting Chromium.
 */

function rendererContentSecurityPolicy({ dev = false } = {}) {
  // Vite marks its local React Refresh preamble with this development-only nonce.
  const scriptSources = dev ? "'self' 'unsafe-eval' 'nonce-pi-studio-dev'" : "'self'";
  const connectSources = dev
    ? "'self' http://127.0.0.1:5180 ws://127.0.0.1:5180"
    : "'self'";
  return [
    "default-src 'none'",
    `script-src ${scriptSources}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: pi-media: https: http:",
    "media-src 'self' data: blob: pi-media:",
    "font-src 'self' data:",
    `connect-src ${connectSources}`,
    "worker-src 'self' blob:",
    "frame-src pi-ext: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function isTrustedRendererUrl(value, { dev = false, devUrl, productionUrl } = {}) {
  let parsed;
  let expected;
  try {
    parsed = new URL(value);
    expected = new URL(dev ? devUrl : productionUrl);
  } catch {
    return false;
  }
  if (dev) return parsed.origin === expected.origin;
  return parsed.protocol === 'file:' && parsed.href === expected.href;
}

function resolvePermissionRequestUrl({ requestingUrl, webContentsUrl, requestingOrigin } = {}) {
  const req = typeof requestingUrl === 'string' ? requestingUrl.trim() : '';
  // On file:// pages Chromium reports origin-only "file:///" or "null" for
  // clipboard permission checks instead of the full document URL.
  if (req && req !== 'file:///' && req !== 'null') return req;
  const page = typeof webContentsUrl === 'string' ? webContentsUrl.trim() : '';
  if (page) return page;
  const origin = typeof requestingOrigin === 'string' ? requestingOrigin.trim() : '';
  return origin || req;
}

function isTrustedRendererPermission(
  { requestingUrl, webContentsUrl, requestingOrigin, isMainFrame = true } = {},
  { dev = false, devUrl, productionUrls = [] } = {},
) {
  if (isMainFrame === false) return false;
  const candidate = resolvePermissionRequestUrl({ requestingUrl, webContentsUrl, requestingOrigin });
  if (!candidate) return false;
  if (dev) return isTrustedRendererUrl(candidate, { dev: true, devUrl });
  return productionUrls.some((productionUrl) => (
    isTrustedRendererUrl(candidate, { dev: false, productionUrl })
  ));
}

module.exports = {
  isTrustedRendererPermission,
  isTrustedRendererUrl,
  rendererContentSecurityPolicy,
  resolvePermissionRequestUrl,
};
