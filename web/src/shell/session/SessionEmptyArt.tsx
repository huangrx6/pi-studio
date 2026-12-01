/**
 * 会话检视面板（进展 / 任务 / 历史 / 子智能体）共享的语义空状态示意图。
 * 全部采用 settings-empty-state.css 中的 `.empty-art-*` 语义类，
 * 自动随亮暗主题与 8 套强调色实时适配，不写任何硬编码色值。
 */

/** 任务清单：三步推进卡片（已完成 / 进行中强调 / 待开始）。 */
export function TasksChecklistArt() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 148 74" fill="none" aria-hidden="true" focusable="false">
      <rect x="14" y="8" width="120" height="58" rx="8" className="empty-art-canvas" />
      <circle cx="29" cy="22" r="4" className="empty-art-accent-fill" />
      <rect x="40" y="20" width="54" height="4" rx="2" className="empty-art-muted-fill" />
      <rect x="106" y="20" width="16" height="4" rx="2" className="empty-art-cell-mid" />

      <rect x="22" y="31" width="104" height="14" rx="4" className="empty-art-accent-soft" />
      <circle cx="29" cy="38" r="3" className="empty-art-accent-fill" />
      <line x1="38" y1="38" x2="86" y2="38" className="empty-art-accent-stroke" />

      <circle cx="29" cy="54" r="3.5" className="empty-art-wire" />
      <rect x="40" y="52" width="44" height="4" rx="2" className="empty-art-cell-mid" />
      <rect x="92" y="52" width="24" height="4" rx="2" className="empty-art-cell" />
    </svg>
  );
}

/** 子智能体：主节点向并行子任务节点分派的树状结构图。 */
export function SubagentDispatchArt() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 148 74" fill="none" aria-hidden="true" focusable="false">
      <rect x="8" y="25" width="34" height="24" rx="6" className="empty-art-accent-soft" />
      <circle cx="19" cy="37" r="3.5" className="empty-art-accent-fill" />
      <line x1="26" y1="37" x2="35" y2="37" className="empty-art-accent-stroke" />
      <path d="M42 37H58C63 37 64 21 72 21H82" className="empty-art-wire" />
      <path d="M58 37C63 37 64 53 72 53H82" className="empty-art-wire-soft" />
      <rect x="82" y="10" width="58" height="22" rx="6" className="empty-art-canvas" />
      <circle cx="93" cy="21" r="2.5" className="empty-art-accent-fill" />
      <rect x="100" y="19" width="28" height="4" rx="2" className="empty-art-muted-fill" />
      <rect x="82" y="42" width="58" height="22" rx="6" className="empty-art-surface" />
      <circle cx="93" cy="53" r="2.5" className="empty-art-muted-fill" />
      <rect x="100" y="51" width="24" height="4" rx="2" className="empty-art-cell-mid" />
    </svg>
  );
}

/** 历史清单：纵向时间轴与按时间归档的层叠清单卡。 */
export function TodoHistoryArt() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 148 74" fill="none" aria-hidden="true" focusable="false">
      <line x1="26" y1="14" x2="26" y2="60" className="empty-art-wire-soft" />
      <circle cx="26" cy="21" r="4" className="empty-art-accent-fill" />
      <circle cx="26" cy="40" r="3" className="empty-art-muted-fill" />
      <circle cx="26" cy="56" r="2.5" className="empty-art-cell-mid" />

      <rect x="38" y="11" width="96" height="19" rx="5" className="empty-art-accent-soft" />
      <line x1="48" y1="20.5" x2="96" y2="20.5" className="empty-art-accent-stroke" />
      <rect x="112" y="18.5" width="14" height="4" rx="2" className="empty-art-muted-fill" />

      <rect x="38" y="34" width="88" height="14" rx="4" className="empty-art-canvas" />
      <rect x="48" y="39" width="44" height="4" rx="2" className="empty-art-cell-mid" />

      <rect x="38" y="52" width="76" height="12" rx="4" className="empty-art-surface" />
      <rect x="48" y="56" width="32" height="4" rx="2" className="empty-art-cell" />
    </svg>
  );
}

/** 筛选/搜索无匹配：检索放大镜与微弱列表行。 */
export function SearchEmptyArt() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 148 74" fill="none" aria-hidden="true" focusable="false">
      <rect x="14" y="12" width="120" height="50" rx="8" className="empty-art-canvas" />
      <rect x="26" y="24" width="42" height="4" rx="2" className="empty-art-cell-mid" />
      <rect x="26" y="35" width="30" height="4" rx="2" className="empty-art-cell" />
      <rect x="26" y="46" width="38" height="4" rx="2" className="empty-art-cell" />

      <circle cx="98" cy="34" r="14" className="empty-art-accent-soft" />
      <circle cx="98" cy="34" r="10" className="empty-art-accent-stroke" />
      <line x1="106" y1="42" x2="115" y2="51" className="empty-art-accent-stroke" />
      <line x1="94" y1="34" x2="102" y2="34" className="empty-art-wire" />
    </svg>
  );
}

/** 空对话记录：极简双气泡轮廓。 */
export function TranscriptEmptyArt() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 148 74" fill="none" aria-hidden="true" focusable="false">
      <rect x="58" y="12" width="74" height="20" rx="6" className="empty-art-canvas" />
      <rect x="70" y="20" width="46" height="4" rx="2" className="empty-art-muted-fill" />

      <rect x="16" y="38" width="84" height="24" rx="6" className="empty-art-accent-soft" />
      <circle cx="28" cy="50" r="3" className="empty-art-accent-fill" />
      <line x1="37" y1="47" x2="84" y2="47" className="empty-art-accent-stroke" />
      <rect x="37" y="53" width="34" height="3.5" rx="1.75" className="empty-art-cell-mid" />
    </svg>
  );
}

/** 目标/未选择会话：同心圆信标图。 */
export function GoalBeaconArt() {
  return (
    <svg className="empty-art-svg" viewBox="0 0 148 74" fill="none" aria-hidden="true" focusable="false">
      <circle cx="74" cy="37" r="24" className="empty-art-wire-soft" />
      <circle cx="74" cy="37" r="15" className="empty-art-accent-soft" />
      <circle cx="74" cy="37" r="5" className="empty-art-accent-fill" />
      <line x1="32" y1="37" x2="46" y2="37" className="empty-art-wire" />
      <line x1="102" y1="37" x2="116" y2="37" className="empty-art-wire" />
    </svg>
  );
}
