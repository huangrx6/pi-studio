const DEFAULT_AUTO_COMPACT_PERCENT = 85;
/** 低于 50% 会让每次请求都触发压缩；高于 95% 已经没有给回答留出空间。 */
const MIN_AUTO_COMPACT_PERCENT = 50;
const MAX_AUTO_COMPACT_PERCENT = 95;

/** 0 表示关闭按比例压缩；未填写回落到默认值，其余数夹到 [50, 95]。 */
function normalizeAutoCompactPercent(value) {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    return DEFAULT_AUTO_COMPACT_PERCENT;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_AUTO_COMPACT_PERCENT;
  if (number === 0) return 0;
  return Math.max(MIN_AUTO_COMPACT_PERCENT, Math.min(MAX_AUTO_COMPACT_PERCENT, Math.trunc(number)));
}

module.exports = {
  DEFAULT_AUTO_COMPACT_PERCENT,
  MAX_AUTO_COMPACT_PERCENT,
  MIN_AUTO_COMPACT_PERCENT,
  normalizeAutoCompactPercent,
};
