export type BoardDetailView = 'diagram' | 'trace' | 'full';

export const BOARD_DETAIL_VIEW_ORDER: readonly BoardDetailView[] = ['diagram', 'trace', 'full'];

/**
 * 节点详情弹窗默认进入菜单的固定优先级规则：
 * 1. 待人工处理或任务蓝图（needsAttention / blueprint） -> 'full'（节点原文，决策与审批操作在此）
 * 2. 存在可展示的图解/交互/插画（hasVisual）            -> 'diagram'（图解无限画布）
 * 3. 无图但正在生成图解中（isDrawing）                   -> 'trace'（绘图轨迹，直看实时构图思路）
 * 4. 其余情况（纯文本回答 / 对话生成中无图 / 未出图）     -> 'full'（节点原文）
 */
export function resolveBoardDetailInitialView(input: {
  needsAttention?: boolean;
  blueprint?: boolean;
  hasVisual: boolean;
  isDrawing: boolean;
}): BoardDetailView {
  if (input.needsAttention || input.blueprint) return 'full';
  if (input.hasVisual) return 'diagram';
  if (input.isDrawing) return 'trace';
  return 'full';
}
