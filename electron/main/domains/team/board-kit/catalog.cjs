'use strict';

// OpenUI Lang catalog for Weave Board Visual Kit.
// Only flat, literal data calls are allowed — never actions, queries, scripts, or arbitrary styles.
const { createLibrary, createParser, defineComponent } = require('@openuidev/lang-core');
const { z } = require('zod');

// Discard runaway non-program output without a root declaration. Valid programs
// are governed by the model window and structural validation, not a byte quota.
const MAX_BYTES = 128 * 1024;

const CLOCK_VARIANTS = ['analog', 'digital', 'flip', 'world', 'countdown'];
const CALENDAR_VARIANTS = ['tearoff', 'month', 'schedule', 'range'];
const GAUGE_VARIANTS = ['dial', 'ring', 'segments', 'battery', 'thermometer'];
const METRICS_VARIANTS = ['cards', 'flip', 'hero', 'compact'];
const CHART_KINDS = ['bar', 'line', 'area', 'pie', 'radar', 'funnel', 'heatmap'];
const TABLE_VARIANTS = ['default', 'compact'];
const FLOW_VARIANTS = ['lr', 'tb', 'cycle'];
const MINDMAP_VARIANTS = ['tree', 'radial'];
const LAYERS_VARIANTS = ['stack', 'pyramid', 'concentric'];
const MATRIX_VARIANTS = ['quadrant', 'swot', 'grid'];
const CARDS_VARIANTS = ['grid', 'profile', 'quote', 'accordion'];
const TIMELINE_VARIANTS = ['vertical', 'horizontal', 'zigzag'];
const PROCON_VARIANTS = ['balance', 'split'];
const DIFF_VARIANTS = ['split', 'inline'];
const NOTE_TONES = ['info', 'warning', 'success', 'danger', 'neutral'];
const PATTERN_NAMES = ['dots', 'grid', 'diagonal', 'topo', 'circuit', 'waves', 'cross', 'paper'];
const ILLUSTRATION_NAMES = [
  'architecture', 'analytics', 'ai', 'team', 'timeline', 'code',
  'security', 'launch', 'reading', 'decision', 'search', 'planning',
];

const text = z.string().trim().min(1);
const optionalText = z.string().trim();
const title = z.string().trim().min(1);
const cell = z.union([z.string(), z.number().finite()]);
const rows = (min, max) => {
  const rowSchema = max === undefined ? z.array(cell).min(min) : z.array(cell).min(min).max(max);
  return z.array(rowSchema).min(1);
};
const block = (name, fields, description) => defineComponent({ name, props: z.object(fields), description });

const blocks = [
  // --- Time & Date ---
  block('Clock', {
    title,
    items: rows(1, 4),
    variant: z.enum(CLOCK_VARIANTS).optional(),
  }, '时钟/表盘/倒计时：items 每行 [名称或城市,时间如"14:30:00",可选说明或时区]，variant 可选 analog(表盘)/digital(数字)/flip(翻页)/world(多时区)/countdown(倒计时)。'),
  block('Calendar', {
    title,
    items: rows(1, 4),
    variant: z.enum(CALENDAR_VARIANTS).optional(),
    anchor: optionalText.optional(),
  }, '日历/日程/周期：variant 可选 tearoff(撕页日历)/month(月历标记)/schedule(当日时间轴)/range(周期跨度)；items 每行 [日期或时段,标题,可选备注,可选级别]，anchor 可选 "YYYY-MM"。'),

  // --- Data & Metrics ---
  block('Gauge', {
    title,
    items: rows(2, 4),
    variant: z.enum(GAUGE_VARIANTS).optional(),
  }, '仪表盘/进度刻度：items 每行 [名称,数值(0-100或实值),可选上限或单位,可选说明]，variant 可选 dial(指针仪表盘)/ring(圆环)/segments(分段条)/battery(容量槽)/thermometer(水位温度计)。'),
  block('Metrics', {
    items: rows(2, 4),
    variant: z.enum(METRICS_VARIANTS).optional(),
  }, '关键指标数字：items 每行 [名称,数值含单位,可选补充,可选图标名]，variant 可选 cards/flip(翻牌大字)/hero(超大KPI)/compact(紧凑条)。'),
  block('Chart', {
    title,
    kind: z.enum(CHART_KINDS),
    labels: z.array(z.union([title, z.number().finite()])).min(2),
    series: z.array(z.array(cell).min(3)).min(1),
  }, '统计图与函数曲线：kind 支持 bar/line/area/pie/radar/funnel(漏斗)/heatmap(热力矩阵)，series 每行 [系列名,数字1,数字2,...]。占比 pie 只用一个非负系列。'),
  block('Table', {
    title,
    columns: z.array(title).min(1),
    rows: rows(1),
    variant: z.enum(TABLE_VARIANTS).optional(),
  }, '仅用于需要精确多列速查对照的数据，每行与列数一致，variant 可选 default/compact。'),

  // --- Diagrams & Graphs ---
  block('Flow', {
    title,
    edges: rows(3, 3),
    variant: z.enum(FLOW_VARIANTS).optional(),
  }, '关系图/流程图/闭环图：edges 每行 [起点,关系,终点]，variant 可选 lr(横向)/tb(纵向)/cycle(闭环)。'),
  block('MindMap', {
    title,
    center: title,
    branches: rows(1),
    variant: z.enum(MINDMAP_VARIANTS).optional(),
  }, '思维导图/知识树：center 为中心主题，branches 每行 [分支名,子节点1,子节点2,...]，variant 可选 tree/radial。'),
  block('Layers', {
    title,
    tiers: rows(2, 3),
    variant: z.enum(LAYERS_VARIANTS).optional(),
  }, '分层架构/金字塔/洋葱图：tiers 每行 [层名称,职责说明,可选模块列表用顿号分隔]，variant 可选 stack/pyramid/concentric。'),
  block('Matrix', {
    title,
    items: rows(2, 4),
    variant: z.enum(MATRIX_VARIANTS).optional(),
    axes: z.array(title).max(4).optional(),
  }, '四象限/SWOT/评分矩阵：variant 可选 quadrant/swot/grid；items 每行 [象限或行名,标题,可选说明,可选标签]，axes 可选 [上轴,下轴,左轴,右轴]。'),
  block('Venn', {
    title,
    sets: rows(2),
    overlap: z.array(title).optional(),
  }, '维恩交集图（2-3 圆）：sets 每行 [集合名,独有要点1,独有要点2,...]，overlap 为交集共同点数组。'),
  block('Sequence', {
    title,
    messages: rows(3, 4),
  }, '时序泳道交互图：messages 每行 [发送方,消息或步骤,接收方,可选类型(sync/reply/async)]。适合 API 调用、协议握手、多角色交互。'),
  block('Gantt', {
    title,
    tasks: rows(3, 5),
  }, '甘特排期图：tasks 每行 [任务名,起始位置(0-100或标签),结束位置(0-100或标签),可选分组,可选进度百分比]。'),

  // --- Content, Decisions & Collaboration ---
  block('Cards', {
    title,
    items: rows(2, 4),
    variant: z.enum(CARDS_VARIANTS).optional(),
  }, '多彩卡片墙/人物名片/金句/手风琴：items 每行 [名称,正文,可选标签,可选图标名]，variant 可选 grid/profile/quote/accordion。'),
  block('Timeline', {
    title,
    events: rows(2, 3),
    variant: z.enum(TIMELINE_VARIANTS).optional(),
  }, '视觉时间轴/故事主线：events 每行 [阶段或时间,事件标题,可选简述]，variant 可选 vertical/horizontal/zigzag。'),
  block('ProCon', {
    title,
    pros: z.array(title).min(1),
    cons: z.array(title).min(1),
    variant: z.enum(PROCON_VARIANTS).optional(),
  }, '利弊权衡天平/优缺点对比：pros 为优势数组，cons 为局限数组，variant 可选 balance(天平)/split(双栏)。'),
  block('Checklist', {
    title,
    items: rows(1, 3),
  }, '可勾选行动清单：items 每行 [事项,可选状态("done"/"todo"),可选补充说明]。'),
  block('Kanban', {
    title,
    columns: rows(2),
  }, '多列状态看板：columns 每行 [列名,卡片1,卡片2,...]。'),
  block('Steps', { title, items: rows(2, 2) }, '操作步骤或严格顺序流程，每行 [步骤,说明]。'),
  block('Compare', { title, options: rows(3, 3) }, '备选方案对比，每行 [选项,优点,局限或适用条件]。'),
  block('Findings', { title, items: rows(2, 4) }, '逐项代码/问题审查，每行 [问题,依据,可选级别,可选项目相对路径]。'),

  // --- Engineering, Knowledge & Visual Accents ---
  block('HeroBanner', {
    title,
    subtitle: optionalText,
    illustration: z.enum(ILLUSTRATION_NAMES).optional(),
    pattern: z.enum(PATTERN_NAMES).optional(),
    badge: optionalText.optional(),
  }, '带场景插画与极简底纹的视觉头图横幅：illustration 支持 architecture/analytics/ai/team/timeline/code/security/launch/reading/decision/search/planning，pattern 支持 dots/grid/diagonal/topo/circuit/waves/cross/paper。'),
  block('StatusBoard', {
    title,
    items: rows(2, 4),
  }, '状态巡检/服务健康面板：items 每行 [名称,状态("ok"/"warn"/"error"/"info"),可选指标,可选说明]。'),
  block('Diff', {
    title,
    items: rows(3, 3),
    variant: z.enum(DIFF_VARIANTS).optional(),
  }, '改动前后对比：items 每行 [维度或标题,改动前,改动后]，variant 可选 split/inline。'),
  block('SpecSheet', {
    title,
    items: rows(2, 3),
  }, '参数规格单/命令速查卡：items 每行 [字段或命令,说明或值,可选"cmd"标记可复制命令]。'),
  block('Note', { title, body: text, tone: z.enum(NOTE_TONES).optional() }, '重要提示、边界条件或核心洞察。'),
  block('Formula', { title, latex: text, explanation: optionalText }, '数学公式与直觉解释，LaTeX 反斜线需转义。'),
  block('Code', { language: title, code: z.string().min(1) }, '原文里的关键代码片段。'),
  block('FollowUp', { questions: z.array(title).min(1) }, '可选的后续讨论问题，仅在存在待决问题时使用。'),
];

const board = block('Board', {
  title,
  summary: text,
  items: z.array(z.union(blocks.map(b => b.ref))),
}, '标题、概要、按阅读顺序排列的组件引用。');

const library = createLibrary({ root: 'Board', components: [board, ...blocks] });
const parser = createParser(library.toJSONSchema());
const names = new Map(blocks.map(b => [b.name, b]));
const signatures = Object.values(library.toSpec().components).map(c => c.signature + ' — ' + c.description);

module.exports = {
  MAX_BYTES,
  CLOCK_VARIANTS,
  CALENDAR_VARIANTS,
  GAUGE_VARIANTS,
  METRICS_VARIANTS,
  CHART_KINDS,
  TABLE_VARIANTS,
  FLOW_VARIANTS,
  MINDMAP_VARIANTS,
  LAYERS_VARIANTS,
  MATRIX_VARIANTS,
  CARDS_VARIANTS,
  TIMELINE_VARIANTS,
  PROCON_VARIANTS,
  DIFF_VARIANTS,
  NOTE_TONES,
  PATTERN_NAMES,
  ILLUSTRATION_NAMES,
  text,
  title,
  blocks,
  board,
  library,
  parser,
  names,
  signatures,
};
