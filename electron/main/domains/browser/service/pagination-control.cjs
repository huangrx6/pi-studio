// Also executed in an isolated Chromium world. Inspect the actual control on
// the caller's page just before dispatch, using the same rules as the read.
function paginationControl(selector, inFrame = false, loadMore = false) {
  const visible = element => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  let node;
  for (const element of document.querySelectorAll(selector)) {
    if (!visible(element)) continue;
    if (node) return { status: 'ambiguous' };
    node = element;
  }
  if (!node) return { status: 'missing' };
  if (node.matches(':disabled') || node.closest('[aria-disabled="true"],[inert]')) return { status: 'disabled' };
  if (node.closest('a[href]') && node.localName !== 'a') return { status: 'unsupported' };
  let destinationOrigin;
  if (node.localName === 'a') {
    const target = node.target || document.querySelector('base[target]')?.target;
    if (!node.hasAttribute('href') || node.hasAttribute('download') || (target && target.toLowerCase() !== '_self')) {
      return { status: 'unsupported' };
    }
    try {
      const url = new URL(node.href);
      if (!['https:', 'http:'].includes(url.protocol) || (!inFrame && url.origin !== location.origin)) return { status: 'unsupported' };
      if (loadMore && (url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search || !node.getAttribute('href').includes('#'))) {
        return { status: 'unsupported' };
      }
      if (url.origin !== location.origin) destinationOrigin = url.origin;
    } catch { return { status: 'unsupported' }; }
  } else if (node.localName === 'button' || node.localName === 'input') {
    if (node.type !== 'button' && (node.localName === 'input' || node.form || node.type === 'reset')) {
      return { status: 'unsupported' };
    }
  } else if (node.getAttribute('role') !== 'button' || node.closest('button,input')) {
    return { status: 'unsupported' };
  }
  return { status: 'ready', node, destinationOrigin };
}

module.exports = { paginationControl };
