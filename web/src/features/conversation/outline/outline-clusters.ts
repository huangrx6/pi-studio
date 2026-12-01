/**
 * 固定视觉槽位上限的对话大纲聚合模型。
 *
 * 目标：无论会话有 20 轮还是 500 轮，左侧轨道的总视觉刻度数永远不超过
 * `OUTLINE_MAX_SLOTS`（默认 20），从而保持高度恒定可控：
 * - 总数 <= 20：全部展示为逐轮圆点；
 * - 总数 > 20：当前焦点附近保留逐轮圆点，上方/下方超出部分分别聚合成胶囊段，
 *   每个聚合胶囊包含 >= 2 条提问，且所有提问 0..total-1 恰好覆盖一次。
 */

export const OUTLINE_MAX_SLOTS = 20;
const MAX_SINGLE_SIDE_CLUSTERS = 4;
const MAX_BOTH_SIDE_CLUSTERS = 6;

export type OutlineDotSlot = {
  kind: 'dot';
  key: string;
  index: number;
};

export type OutlineClusterSlot = {
  kind: 'cluster';
  key: string;
  /** 聚合段起始提问下标（含）。 */
  startIndex: number;
  /** 聚合段结束提问下标（含）。 */
  endIndex: number;
  count: number;
};

export type OutlineSlot = OutlineDotSlot | OutlineClusterSlot;

function partitionIntoClusters(
  start: number,
  endExclusive: number,
  buckets: number,
  side: 'top' | 'bottom',
): OutlineClusterSlot[] {
  const total = endExclusive - start;
  if (total <= 0 || buckets <= 0) return [];
  const count = Math.min(buckets, Math.floor(total / 2));
  if (count <= 0) return [];
  const result: OutlineClusterSlot[] = [];
  let cursor = start;
  for (let i = 0; i < count; i += 1) {
    const remainingItems = endExclusive - cursor;
    const remainingBuckets = count - i;
    const size = Math.ceil(remainingItems / remainingBuckets);
    const nextCursor = Math.min(endExclusive, cursor + size);
    result.push({
      kind: 'cluster',
      key: `${side}-${i}-${cursor}-${nextCursor - 1}`,
      startIndex: cursor,
      endIndex: nextCursor - 1,
      count: nextCursor - cursor,
    });
    cursor = nextCursor;
  }
  return result;
}

/**
 * 将 `0..total-1` 的提问下标压缩到最多 `maxSlots` 个视觉槽位。
 *
 * 保证：
 * 1. `total <= maxSlots` 时返回 `total` 个单点；
 * 2. `total > maxSlots` 时恰好返回 `maxSlots` 个槽位；
 * 3. `activeIndex` 始终落在单点槽位里，不被折叠进聚合胶囊；
 * 4. 每个聚合胶囊至少包含 2 条提问；
 * 5. 所有槽位按升序无缝覆盖 `0..total-1`。
 */
export function buildOutlineSlots(
  total: number,
  activeIndex: number,
  maxSlots = OUTLINE_MAX_SLOTS,
): OutlineSlot[] {
  if (total <= 0 || maxSlots <= 0) return [];
  if (total <= maxSlots) {
    return Array.from({ length: total }, (_, index) => ({
      kind: 'dot' as const,
      key: `dot-${index}`,
      index,
    }));
  }

  const active = Math.max(0, Math.min(total - 1, Number.isFinite(activeIndex) ? activeIndex : total - 1));
  const overflow = total - maxSlots;

  // 先根据溢出量决定期望的胶囊数量；单侧溢出一律最多 4 段，双侧溢出最多 6 段。
  const maxSingleBars = Math.min(MAX_SINGLE_SIDE_CLUSTERS, Math.max(1, maxSlots - 2));
  const maxBothBars = Math.min(MAX_BOTH_SIDE_CLUSTERS, Math.max(2, maxSlots - 2));

  // 用初步单侧预算试探焦点是否贴近两端。
  const singleBars = Math.min(maxSingleBars, Math.max(1, Math.ceil(overflow / 5)));
  const singleDots = maxSlots - singleBars;

  // 若焦点落在末尾单点窗口内（最常见：正在底部继续追问），仅顶部聚合。
  if (active >= total - singleDots) {
    const dotStart = total - singleDots;
    const topBars = Math.min(singleBars, Math.floor(dotStart / 2));
    const adjustedDotStart = topBars < singleBars ? total - (maxSlots - topBars) : dotStart;
    return [
      ...partitionIntoClusters(0, adjustedDotStart, topBars, 'top'),
      ...Array.from({ length: total - adjustedDotStart }, (_, offset) => ({
        kind: 'dot' as const,
        key: `dot-${adjustedDotStart + offset}`,
        index: adjustedDotStart + offset,
      })),
    ];
  }

  // 若焦点落在开头单点窗口内，仅底部聚合。
  if (active < singleDots) {
    const dotEnd = singleDots;
    const bottomBars = Math.min(singleBars, Math.floor((total - dotEnd) / 2));
    const adjustedDotEnd = bottomBars < singleBars ? maxSlots - bottomBars : dotEnd;
    return [
      ...Array.from({ length: adjustedDotEnd }, (_, index) => ({
        kind: 'dot' as const,
        key: `dot-${index}`,
        index,
      })),
      ...partitionIntoClusters(adjustedDotEnd, total, bottomBars, 'bottom'),
    ];
  }

  // 焦点位于中部：上下两端都聚合，焦点居中以单点展开。
  const desiredBars = overflow === 1
    ? 1
    : Math.min(maxBothBars, Math.max(2, Math.ceil(overflow / 5) + 1));

  // 只有 1 条溢出时无法在两端各放 >=2 条的胶囊，退化为较长一侧放 1 段胶囊。
  if (desiredBars === 1) {
    const putOnTop = active >= total / 2;
    if (putOnTop) {
      const dotStart = total - (maxSlots - 1);
      return [
        ...partitionIntoClusters(0, dotStart, 1, 'top'),
        ...Array.from({ length: total - dotStart }, (_, offset) => ({
          kind: 'dot' as const,
          key: `dot-${dotStart + offset}`,
          index: dotStart + offset,
        })),
      ];
    }
    const dotEnd = maxSlots - 1;
    return [
      ...Array.from({ length: dotEnd }, (_, index) => ({
        kind: 'dot' as const,
        key: `dot-${index}`,
        index,
      })),
      ...partitionIntoClusters(dotEnd, total, 1, 'bottom'),
    ];
  }

  let dotSlots = maxSlots - desiredBars;
  let dotStart = active - Math.floor((dotSlots - 1) / 2);
  let dotEnd = dotStart + dotSlots;

  // 确保两端都至少留出 2 条提问供胶囊聚合。
  if (dotStart < 2) {
    dotStart = 2;
    dotEnd = dotStart + dotSlots;
  }
  if (total - dotEnd < 2) {
    dotEnd = total - 2;
    dotStart = dotEnd - dotSlots;
  }

  const topTurns = dotStart;
  const bottomTurns = total - dotEnd;
  const maxTopBars = Math.floor(topTurns / 2);
  const maxBottomBars = Math.floor(bottomTurns / 2);

  let topBars = Math.round((desiredBars * topTurns) / (topTurns + bottomTurns));
  topBars = Math.max(1, Math.min(desiredBars - 1, maxTopBars, topBars));
  let bottomBars = Math.min(desiredBars - topBars, maxBottomBars);
  // 若底部分配被 maxBottomBars 截断，尝试把余量补给顶部。
  if (topBars + bottomBars < desiredBars) {
    topBars = Math.min(desiredBars - bottomBars, maxTopBars);
  }

  // 极端小 total 情况下若实际总胶囊数小于期望值，把多余槽位还给中间单点以维持严格 maxSlots。
  const leftover = desiredBars - (topBars + bottomBars);
  if (leftover > 0) {
    const addLeft = Math.min(Math.floor(leftover / 2), Math.max(0, topTurns - topBars * 2));
    dotStart -= addLeft;
    const addRight = Math.min(leftover - addLeft, Math.max(0, bottomTurns - bottomBars * 2));
    dotEnd += addRight;
    const stillLeft = leftover - addLeft - addRight;
    if (stillLeft > 0) {
      dotStart = Math.max(topBars * 2, dotStart - stillLeft);
    }
    dotSlots = dotEnd - dotStart;
  }

  return [
    ...partitionIntoClusters(0, dotStart, topBars, 'top'),
    ...Array.from({ length: dotSlots }, (_, offset) => ({
      kind: 'dot' as const,
      key: `dot-${dotStart + offset}`,
      index: dotStart + offset,
    })),
    ...partitionIntoClusters(dotEnd, total, bottomBars, 'bottom'),
  ];
}

const TIME_FMT = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const DATE_FMT = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', weekday: 'short' });

export function formatOutlineTime(timestamp?: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  return TIME_FMT.format(new Date(timestamp));
}

export function formatClusterMeta(
  startTimestamp: number | undefined,
  endTimestamp: number | undefined,
  count: number,
): string {
  const countLabel = `${count} 轮提问`;
  if (!startTimestamp || !Number.isFinite(startTimestamp)) return countLabel;
  const startDate = new Date(startTimestamp);
  const startTime = TIME_FMT.format(startDate);
  if (!endTimestamp || !Number.isFinite(endTimestamp) || endTimestamp === startTimestamp) {
    return `${DATE_FMT.format(startDate)} ${startTime} · ${countLabel}`;
  }
  const endDate = new Date(endTimestamp);
  const endTime = TIME_FMT.format(endDate);
  const sameDay = startDate.getFullYear() === endDate.getFullYear()
    && startDate.getMonth() === endDate.getMonth()
    && startDate.getDate() === endDate.getDate();
  if (sameDay) {
    return `${DATE_FMT.format(startDate)} ${startTime} – ${endTime} · ${countLabel}`;
  }
  return `${DATE_FMT.format(startDate)} ${startTime} – ${DATE_FMT.format(endDate)} ${endTime} · ${countLabel}`;
}
