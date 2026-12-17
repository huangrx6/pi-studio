// Minimum native size for the independent tools window.
const MIN_WIDTH = 344;
const MIN_HEIGHT = 224;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// The anchor is measured in CSS pixels. Electron expects host-relative DIP.
function embeddedToolBounds([width, height], zoom, anchor) {
  if (!anchor) return { x: 0, y: 0, width, height };
  const x = clamp(Math.round(anchor.x * zoom), 0, width - 1);
  const y = clamp(Math.round(anchor.y * zoom), 0, height - 1);
  return {
    x, y,
    width: clamp(Math.round((anchor.x + anchor.width) * zoom) - x, 1, width - x),
    height: clamp(Math.round((anchor.y + anchor.height) * zoom) - y, 1, height - y),
  };
}

function detachedToolBounds(workArea, mainBounds) {
  const gap = 12;
  const width = Math.min(workArea.width, clamp(mainBounds.width, MIN_WIDTH, 960));
  const height = Math.min(workArea.height, clamp(mainBounds.height, MIN_HEIGHT, 640));
  const rightEdge = workArea.x + workArea.width;
  const besideRight = mainBounds.x + mainBounds.width + gap;
  const besideLeft = mainBounds.x - gap - width;
  let x = rightEdge - width - gap;
  if (besideRight + width <= rightEdge) x = besideRight;
  else if (besideLeft >= workArea.x) x = besideLeft;
  return {
    x: clamp(x, workArea.x, rightEdge - width),
    y: clamp(mainBounds.y + Math.round((mainBounds.height - height) / 2), workArea.y, workArea.y + workArea.height - height),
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

module.exports = { embeddedToolBounds, detachedToolBounds, restoreDetachedToolBounds, MIN_WIDTH, MIN_HEIGHT };
