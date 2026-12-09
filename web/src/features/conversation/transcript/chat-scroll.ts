type ScrollMetrics = Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'>;

/**
 * Chat transcript auto-follow policy.
 *
 * Keep the DOM-facing controller in App.tsx and the state transitions here so
 * the edge cases can be tested without mounting the whole application.
 */

export const FOLLOW_BOTTOM_THRESHOLD = 36;
export const SCROLL_INTENT_WINDOW_MS = 320;

export function distanceFromBottom({ scrollTop, clientHeight, scrollHeight }: ScrollMetrics) {
  return Math.max(0, scrollHeight - clientHeight - scrollTop);
}

export function isNearBottom(metrics: ScrollMetrics, threshold = FOLLOW_BOTTOM_THRESHOLD) {
  return distanceFromBottom(metrics) <= threshold;
}

/**
 * Only a pointer-down directly on the scroll container's scrollbar track should
 * immediately pause auto-follow. Clicking links, buttons, text, or empty
 * background inside the transcript (e.g. refocusing the window) must not kill
 * live auto-scroll.
 */
export function isScrollbarPointerDown({
  targetIsContainer,
  clientX,
  containerLeft,
  clientWidth,
  offsetWidth,
}: {
  targetIsContainer: boolean;
  clientX: number;
  containerLeft: number;
  clientWidth: number;
  offsetWidth: number;
}): boolean {
  if (!targetIsContainer) return false;
  if (offsetWidth <= clientWidth) return false;
  return clientX >= containerLeft + clientWidth || clientX < containerLeft;
}

/**
 * A wheel is scroll-away intent as soon as it has any upward vertical
 * component and is not being consumed by an inner scrollable element such as
 * a code block. Trackpads often begin diagonally with a tiny vertical delta;
 * requiring the vertical axis to dominate makes that first gesture feel stuck.
 */
export function shouldReleaseFollowOnWheel({ deltaY, nestedScrollable }: { deltaX: number; deltaY: number; nestedScrollable: boolean }) {
  if (nestedScrollable) return false;
  return deltaY < 0;
}

/**
 * A wheel event can bubble out of an overflowing code block or tool result.
 * While that inner element can still scroll in the requested direction, the
 * transcript itself must remain pinned.
 */
export function nestedScrollableConsumesWheel(target: EventTarget | null, viewport: HTMLElement | null, deltaY: number) {
  if (!viewport || !(target instanceof Element) || !deltaY) return false;
  let node = target instanceof HTMLElement ? target : target.parentElement;
  while (node && node !== viewport) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const overflowY = window.getComputedStyle(node).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        if (deltaY < 0 && node.scrollTop > 1) return true;
        if (deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * Re-evaluate following after a live panel scrolls. Pinning records its new
 * position before the queued scroll event. When content shrinks, the browser
 * can also clamp scrollTop to the new bottom.
 */
export function resolveLiveFollow(following: boolean, previousTop: number, metrics: ScrollMetrics) {
  const moved = metrics.scrollTop - previousTop;
  if (moved < -0.5 && !isNearBottom(metrics, 1)) return false;
  return following || (moved > 0.5 && isNearBottom(metrics));
}

/**
 * Programmatic scrolling is trusted too, so only an explicit user gesture may
 * change follow mode. A no-op gesture leaves the current mode intact.
 */
export function resolveAutoFollow({ following, nearBottom, userInitiated, movedTowardStart }: { following: boolean; nearBottom: boolean; userInitiated: boolean; movedTowardStart: boolean }) {
  if (!userInitiated) return following;
  if (movedTowardStart) return false;
  if (nearBottom) return true;
  return following;
}


/**
 * How far a pinned transcript node has drifted from its saved viewport offset.
 * Positive means the node moved down and scrollTop should increase to hold it.
 */
export function readingPinDelta({
  viewportTop,
  nodeTop,
  offset,
}: {
  viewportTop: number;
  nodeTop: number;
  offset: number;
}) {
  return nodeTop - viewportTop - offset;
}

/** Ignore sub-pixel drift from fractional layout and device pixel rounding. */
export function shouldCorrectReadingPin(delta: number, threshold = 0.5) {
  return Math.abs(delta) > threshold;
}
