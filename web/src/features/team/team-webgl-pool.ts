export const MAX_WEBGL_LEASES = 2;
export const MAX_VISIBLE_WALL_PANES = 4;
export const NARROW_WALL_BREAKPOINT_PX = 900;

export type WebglLeaseHooks = {
  release: () => void;
};

export type WebglFocusPool = {
  acquire: (id: string, hooks: WebglLeaseHooks) => boolean;
  release: (id: string) => void;
  releaseAll: () => void;
  has: (id: string) => boolean;
  size: () => number;
  activeIds: () => string[];
};

/**
 * Bounded LRU WebGL context lease pool for Multi-Bot CLI Terminal Wall.
 *
 * Chromium enforces a hard limit on concurrent WebGL contexts per renderer;
 * capping active xterm WebglAddon instances to <= 2 prevents `webglcontextlost`
 * black screens while keeping the focused pane(s) GPU-accelerated.
 */
export function createWebglFocusPool(maxActive = MAX_WEBGL_LEASES): WebglFocusPool {
  const cap = Math.max(1, Math.floor(maxActive));
  // Map iteration order preserves insertion/recency order (oldest first).
  const leases = new Map<string, WebglLeaseHooks>();

  function release(id: string): void {
    const entry = leases.get(id);
    if (!entry) return;
    leases.delete(id);
    try {
      entry.release();
    } catch {
      // Addon may already be disposed.
    }
  }

  function acquire(id: string, hooks: WebglLeaseHooks): boolean {
    if (!id) return false;
    const existing = leases.get(id);
    if (existing) {
      leases.delete(id);
      leases.set(id, hooks);
      return true;
    }
    while (leases.size >= cap) {
      const oldestKey = leases.keys().next().value;
      if (oldestKey === undefined) break;
      release(oldestKey);
    }
    leases.set(id, hooks);
    return true;
  }

  function releaseAll(): void {
    for (const id of [...leases.keys()]) {
      release(id);
    }
  }

  return {
    acquire,
    release,
    releaseAll,
    has: (id: string) => leases.has(id),
    size: () => leases.size,
    activeIds: () => [...leases.keys()],
  };
}

export const teamWebglPool = createWebglFocusPool(MAX_WEBGL_LEASES);

export type WallGridLayout = {
  columns: number;
  rows: number;
  maxVisible: number;
  isNarrow: boolean;
};

export function resolveWallGridLayout(
  totalSlots: number,
  containerWidth: number,
  zoomedBotId = '',
): WallGridLayout {
  if (zoomedBotId) {
    return { columns: 1, rows: 1, maxVisible: 1, isNarrow: false };
  }
  const isNarrow = containerWidth > 0 && containerWidth < NARROW_WALL_BREAKPOINT_PX;
  if (isNarrow || totalSlots <= 1) {
    return { columns: 1, rows: 1, maxVisible: 1, isNarrow };
  }
  if (totalSlots === 2) {
    return { columns: 2, rows: 1, maxVisible: 2, isNarrow: false };
  }
  return {
    columns: 2,
    rows: 2,
    maxVisible: MAX_VISIBLE_WALL_PANES,
    isNarrow: false,
  };
}
