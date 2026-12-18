import assert from 'node:assert/strict';

/** Measure against the panel's owner, including the stage title bar but excluding its border. */
export async function checkPanelEdges(drawer, expanded) {
  const bounds = await drawer.evaluate(panel => {
    const frame = panel.closest('.studio-panel-frame');
    const host = frame.closest('dialog:modal, .spatial-stage');
    const area = host.getBoundingClientRect();
    const box = panel.getBoundingClientRect();
    const scale = area.width / host.offsetWidth;
    const style = getComputedStyle(panel);
    const source = host.querySelector(':scope > .spatial-workspace, :scope > form')?.getBoundingClientRect();
    const header = host.querySelector(':scope > .spatial-header')?.getBoundingClientRect();
    return {
      seam: source && box.left - source.right,
      baseline: header && header.bottom - panel.querySelector('.studio-panel-heading').getBoundingClientRect().bottom,
      top: (box.top - area.top) / scale - host.clientTop,
      left: (box.left - area.left) / scale - host.clientLeft,
      right: (area.right - box.right) / scale - parseFloat(getComputedStyle(host).borderRightWidth),
      bottom: (area.bottom - box.bottom) / scale - parseFloat(getComputedStyle(host).borderBottomWidth),
      radius: parseFloat(style.borderRadius),
      controlsInset: (box.right - panel.querySelector('.studio-panel-heading > :last-child').getBoundingClientRect().right) / scale,
      shadow: style.boxShadow,
      expanded: frame.hasAttribute('data-expanded'),
    };
  });
  assert.equal(bounds.expanded, expanded);
  if (expanded) assert.ok(bounds.controlsInset >= 8 && bounds.controlsInset <= 20, 'controls stay at the frame edge');
  assert.equal(bounds.radius, 0);
  assert.equal(bounds.shadow, 'none');
  if (!expanded) {
    assert.ok(Math.abs(bounds.seam) < 1, 'panes must meet: ' + JSON.stringify(bounds));
    if (bounds.baseline != null) assert.ok(Math.abs(bounds.baseline) < 1, 'both headers must align');
  }
  for (const edge of expanded ? ['top', 'right', 'bottom', 'left'] : ['top', 'right', 'bottom']) {
    assert.ok(Math.abs(bounds[edge]) <= 1, edge + ' inset ' + JSON.stringify(bounds));
  }
}

// Independent design expectations for both source pages and inspectors.
export function columnInset(width, layout) {
  const cap = layout === 'workspace' ? Infinity : layout === 'list' ? 960 : 860;
  return Math.max(16, Math.min(32, width * .03), (width - cap) / 2);
}
