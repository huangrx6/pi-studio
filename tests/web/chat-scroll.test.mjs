import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FOLLOW_BOTTOM_THRESHOLD,
  distanceFromBottom,
  isNearBottom,
  isScrollbarPointerDown,
  readingPinDelta,
  resolveAutoFollow,
  resolveLiveFollow,
  shouldCorrectReadingPin,
  shouldReleaseFollowOnWheel,
} from '../../web/src/features/conversation/transcript/chat-scroll.ts';

test('distance and follow threshold use the rendered viewport, not a 2px clamp', () => {
  const metrics = { scrollTop: 664, clientHeight: 300, scrollHeight: 1000 };
  assert.equal(distanceFromBottom(metrics), 36);
  assert.equal(isNearBottom(metrics), true);
  assert.equal(isNearBottom({ ...metrics, scrollTop: 663.9 }), false);
  assert.equal(FOLLOW_BOTTOM_THRESHOLD, 36);
});

test('overscroll is clamped to zero', () => {
  assert.equal(distanceFromBottom({ scrollTop: 800, clientHeight: 300, scrollHeight: 1000 }), 0);
});

test('any upward wheel component outside nested scrollers releases follow', () => {
  assert.equal(shouldReleaseFollowOnWheel({ deltaX: 0, deltaY: -4, nestedScrollable: false }), true);
  assert.equal(shouldReleaseFollowOnWheel({ deltaX: 0, deltaY: 4, nestedScrollable: false }), false);
  assert.equal(shouldReleaseFollowOnWheel({ deltaX: 8, deltaY: -4, nestedScrollable: false }), true);
  assert.equal(shouldReleaseFollowOnWheel({ deltaX: 0, deltaY: -4, nestedScrollable: true }), false);
});

test('programmatic and no-op scrolls never change follow mode', () => {
  assert.equal(resolveAutoFollow({
    following: true,
    nearBottom: false,
    userInitiated: false,
    movedTowardStart: true,
  }), true);
  assert.equal(resolveAutoFollow({
    following: false,
    nearBottom: true,
    userInitiated: false,
    movedTowardStart: false,
  }), false);
});

test('a small upward move releases immediately while downward intent can re-arm', () => {
  assert.equal(resolveAutoFollow({
    following: true,
    nearBottom: true,
    userInitiated: true,
    movedTowardStart: true,
  }), false);
  assert.equal(resolveAutoFollow({
    following: false,
    nearBottom: true,
    userInitiated: true,
    movedTowardStart: false,
  }), true);
});

test('a live panel ignores its own delayed scroll event and a clamp after reflow', () => {
  const metrics = { scrollTop: 200, clientHeight: 220, scrollHeight: 520 };
  assert.equal(resolveLiveFollow(true, 200, metrics), true);
  assert.equal(resolveLiveFollow(false, 200, { ...metrics, scrollHeight: 420 }), false);
  assert.equal(resolveLiveFollow(true, 250, { ...metrics, scrollHeight: 420 }), true);
  assert.equal(resolveLiveFollow(false, 250, { ...metrics, scrollHeight: 420 }), false);
});

test('a live panel releases on an upward move and follows after scrolling back down', () => {
  const bottom = { scrollTop: 200, clientHeight: 220, scrollHeight: 420 };
  assert.equal(resolveLiveFollow(true, 200, { ...bottom, scrollTop: 188 }), false);
  assert.equal(resolveLiveFollow(false, 160, { ...bottom, scrollTop: 161 }), false);
  assert.equal(resolveLiveFollow(false, 188, bottom), true);
});

test('reading pin delta reports how far a node drifted from its saved offset', () => {
  assert.equal(readingPinDelta({ viewportTop: 100, nodeTop: 140, offset: 40 }), 0);
  assert.equal(readingPinDelta({ viewportTop: 100, nodeTop: 180, offset: 40 }), 40);
  assert.equal(readingPinDelta({ viewportTop: 100, nodeTop: 110, offset: 40 }), -30);
  assert.equal(shouldCorrectReadingPin(0.4), false);
  assert.equal(shouldCorrectReadingPin(0.6), true);
  assert.equal(shouldCorrectReadingPin(-1), true);
});

test('only pointer-down on the native scrollbar track counts as scrollbar drag intent', () => {
  assert.equal(isScrollbarPointerDown({
    targetIsContainer: false,
    clientX: 795,
    containerLeft: 0,
    clientWidth: 786,
    offsetWidth: 800,
  }), false);
  assert.equal(isScrollbarPointerDown({
    targetIsContainer: true,
    clientX: 400,
    containerLeft: 0,
    clientWidth: 786,
    offsetWidth: 800,
  }), false);
  assert.equal(isScrollbarPointerDown({
    targetIsContainer: true,
    clientX: 792,
    containerLeft: 0,
    clientWidth: 800,
    offsetWidth: 800,
  }), false);
  assert.equal(isScrollbarPointerDown({
    targetIsContainer: true,
    clientX: 792,
    containerLeft: 0,
    clientWidth: 786,
    offsetWidth: 800,
  }), true);
});
