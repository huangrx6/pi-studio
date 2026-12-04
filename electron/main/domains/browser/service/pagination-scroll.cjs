// Serialized into the same isolated world as the table reader.
function paginationScroll(root, selector, virtualized, matches) {
  const hosts = selector ? matches(document, selector) : [document.scrollingElement];
  if (hosts.length > 1) return { status: 'ambiguous' };
  const [host] = hosts;
  if (!host || !host.contains(root)) return { status: 'invalid_scroll_target' };
  const viewport = host === document.scrollingElement;
  if (!viewport && !/^(auto|scroll|overlay)$/.test(getComputedStyle(host).overflowY)) return { status: 'invalid_scroll_target' };
  const height = viewport ? document.documentElement.clientHeight : host.clientHeight;
  if (!height) return { status: 'invalid_scroll_target' };
  const top = host.scrollTop;
  const max = Math.max(0, host.scrollHeight - height);
  if (max - top < 1) return { status: 'end', top, max };
  const target = virtualized ? Math.min(max, top + Math.max(1, Math.floor(height / 2))) : max;
  return { status: 'ready', host, top, max, target };
}

module.exports = { paginationScroll };
