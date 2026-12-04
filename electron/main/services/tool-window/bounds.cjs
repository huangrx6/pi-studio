// Native bounds include the 12 CSS px shadow gutter on each side of the panel.
const GUTTERS = 24;
const MIN_WIDTH = 320 + GUTTERS;
const MIN_HEIGHT = 200 + GUTTERS;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function centeredOrigin(area, width, height) {
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) * .43),
  };
}

const SIZE_PRESET_SPECS = {
  compact: { widthRatio: 0.62, minW: 420, maxW: 720, heightRatio: 0.48, minH: 260, maxH: 440, aspect: 440 / 720 },
  standard: { widthRatio: 0.77, minW: 500, maxW: 920, heightRatio: 0.56, minH: 300, maxH: 560, aspect: 560 / 920 },
  large: { widthRatio: 0.88, minW: 640, maxW: 1180, heightRatio: 0.72, minH: 380, maxH: 720, aspect: 720 / 1180 },
};

function fitToolBounds(area, placement, maximized, sizePreset = 'standard') {
  const { x, y, width, height, zoom } = area;
  if (maximized) return { x, y, width, height };
  const spec = SIZE_PRESET_SPECS[sizePreset] || SIZE_PRESET_SPECS.standard;
  const gutter = GUTTERS * zoom;
  const defaultWidth = clamp(width * spec.widthRatio, spec.minW * zoom, spec.maxW * zoom);
  const contentWidth = Math.min(defaultWidth, Math.max(0, width - gutter));
  const defaultHeight = clamp(Math.min(height * spec.heightRatio, contentWidth * spec.aspect), spec.minH * zoom, spec.maxH * zoom);
  const preferredWidth = placement.width === undefined ? defaultWidth + gutter : Math.max(MIN_WIDTH, placement.width) * zoom;
  const preferredHeight = placement.height === undefined ? defaultHeight + gutter : Math.max(MIN_HEIGHT, placement.height) * zoom;
  const panelWidth = Math.min(width, Math.round(preferredWidth));
  const panelHeight = Math.min(height, Math.round(preferredHeight));
  const center = centeredOrigin(area, panelWidth, panelHeight);
  return {
    x: clamp(center.x + Math.round(placement.offsetX * zoom), x, x + width - panelWidth),
    y: clamp(center.y + Math.round(placement.offsetY * zoom), y, y + height - panelHeight),
    width: panelWidth, height: panelHeight,
  };
}

function dragToolBounds(area, start, handle, dx, dy) {
  if (handle === 'move') return {
    ...start,
    x: clamp(start.x + dx, area.x, area.x + area.width - start.width),
    y: clamp(start.y + dy, area.y, area.y + area.height - start.height),
  };
  const minWidth = Math.min(area.width, Math.round(MIN_WIDTH * area.zoom));
  const minHeight = Math.min(area.height, Math.round(MIN_HEIGHT * area.zoom));
  let { x, y } = start;
  let right = x + start.width;
  let bottom = y + start.height;
  if (handle.includes('w')) x = clamp(x + dx, area.x, right - minWidth);
  if (handle.includes('e')) right = clamp(right + dx, x + minWidth, area.x + area.width);
  if (handle.includes('n')) y = clamp(y + dy, area.y, bottom - minHeight);
  if (handle.includes('s')) bottom = clamp(bottom + dy, y + minHeight, area.y + area.height);
  return { x, y, width: right - x, height: bottom - y };
}

function placementForBounds(area, bounds, previous, handle) {
  const center = centeredOrigin(area, bounds.width, bounds.height);
  return {
    width: handle === 'move' ? previous.width : bounds.width / area.zoom,
    height: handle === 'move' ? previous.height : bounds.height / area.zoom,
    offsetX: (bounds.x - center.x) / area.zoom,
    offsetY: (bounds.y - center.y) / area.zoom,
  };
}

function detachedToolBounds(workArea, mainBounds, panelBounds) {
  const gap = 12;
  const width = Math.min(workArea.width, Math.max(MIN_WIDTH, panelBounds.width));
  const height = Math.min(workArea.height, Math.max(MIN_HEIGHT, panelBounds.height));
  const rightEdge = workArea.x + workArea.width;
  const besideRight = mainBounds.x + mainBounds.width + gap;
  const besideLeft = mainBounds.x - gap - width;
  let x = rightEdge - width - gap;
  if (besideRight + width <= rightEdge) x = besideRight;
  else if (besideLeft >= workArea.x) x = besideLeft;
  return {
    x: clamp(x, workArea.x, rightEdge - width),
    y: clamp(mainBounds.y + panelBounds.y, workArea.y, workArea.y + workArea.height - height),
    width,
    height,
  };
}

function restoreDetachedToolBounds(saved, area) {
  if (!saved || saved.x >= area.x + area.width || saved.y >= area.y + area.height ||
      saved.x + saved.width <= area.x || saved.y + saved.height <= area.y) return null;
  const width = Math.min(area.width, Math.max(MIN_WIDTH, saved.width));
  const height = Math.min(area.height, Math.max(MIN_HEIGHT, saved.height));
  return {
    x: clamp(saved.x, area.x, area.x + area.width - width),
    y: clamp(saved.y, area.y, area.y + area.height - height),
    width,
    height,
  };
}

module.exports = { fitToolBounds, dragToolBounds, placementForBounds, detachedToolBounds, restoreDetachedToolBounds, MIN_WIDTH, MIN_HEIGHT };
