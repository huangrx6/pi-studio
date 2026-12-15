import { Component, useId, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { createLibrary, defineComponent, Renderer } from '@openuidev/react-lang';
import { ThemeProvider } from '@openuidev/react-components';
import { z } from 'zod';
import { useBoardStyle } from '../BoardStyle';
import { WhiteboardBlock } from '../WhiteboardBlock';
import type { ReadingProps } from '../OpenUIReading';
import { BoardKitContext, useBoardKit } from './context';
import { Panel } from './primitives/Panel';
import { BoardCalendar, BoardClock } from './widgets/TimeWidgets';
import { BoardChart, BoardGauge, BoardMetrics, DataTable } from './widgets/DataWidgets';
import { BoardGantt, BoardMatrix, BoardSequence, BoardVenn, KitFlow, KitLayers, KitMindMap } from './widgets/DiagramWidgets';
import { BoardChecklist, BoardCompare, BoardFindings, BoardKanban, BoardProCon, BoardSteps, KitCards, KitTimeline } from './widgets/ContentWidgets';
import { BoardCode, BoardDiff, BoardFollowUp, BoardFormula, BoardHeroBanner, BoardNote, BoardSpecSheet, BoardStatusBoard } from './widgets/TechWidgets';
import '../styles/board-openui.css';
import './styles/kit-time.css';
import './styles/kit-diagrams.css';
import './styles/kit-widgets.css';

const cell = z.union([z.string(), z.number()]);
const matrix = z.array(z.array(cell));
const named = { title: z.string(), items: matrix };

const blocks = [
  // Time & Date
  defineComponent({
    name: 'Clock',
    props: z.object({ title: z.string(), items: matrix, variant: z.string().optional() }),
    description: '时钟与表盘',
    component: ({ props }) => <BoardClock {...props} />,
  }),
  defineComponent({
    name: 'Calendar',
    props: z.object({ title: z.string(), items: matrix, variant: z.string().optional(), anchor: z.string().optional() }),
    description: '日历与日程',
    component: ({ props }) => <BoardCalendar {...props} />,
  }),

  // Data & Metrics
  defineComponent({
    name: 'Gauge',
    props: z.object({ title: z.string(), items: matrix, variant: z.string().optional() }),
    description: '仪表盘与进度',
    component: ({ props }) => <BoardGauge {...props} />,
  }),
  defineComponent({
    name: 'Metrics',
    props: z.object({ items: matrix, variant: z.string().optional() }),
    description: '关键指标',
    component: ({ props }) => <BoardMetrics {...props} />,
  }),
  defineComponent({
    name: 'Chart',
    props: z.object({ title: z.string(), kind: z.string(), labels: z.array(z.string()), series: matrix }),
    description: '统计图',
    component: ({ props }) => <BoardChart {...props} />,
  }),
  defineComponent({
    name: 'Table',
    props: z.object({ title: z.string(), columns: z.array(z.string()), rows: matrix, variant: z.string().optional() }),
    description: '数据表',
    component: ({ props }) => (
      <Panel title={props.title}>
        <DataTable columns={props.columns} rows={props.rows} compact={props.variant === 'compact'} />
      </Panel>
    ),
  }),

  // Diagrams & Graphs
  defineComponent({
    name: 'Flow',
    props: z.object({ title: z.string(), edges: matrix, variant: z.string().optional() }),
    description: '关系与流程图',
    component: ({ props }) => <KitFlow {...props} />,
  }),
  defineComponent({
    name: 'MindMap',
    props: z.object({ title: z.string(), center: z.string(), branches: matrix, variant: z.string().optional() }),
    description: '思维导图',
    component: ({ props }) => <KitMindMap {...props} />,
  }),
  defineComponent({
    name: 'Layers',
    props: z.object({ title: z.string(), tiers: matrix, variant: z.string().optional() }),
    description: '分层架构图',
    component: ({ props }) => <KitLayers {...props} />,
  }),
  defineComponent({
    name: 'Matrix',
    props: z.object({ title: z.string(), items: matrix, variant: z.string().optional(), axes: z.array(z.string()).optional() }),
    description: '象限与矩阵',
    component: ({ props }) => <BoardMatrix {...props} />,
  }),
  defineComponent({
    name: 'Venn',
    props: z.object({ title: z.string(), sets: matrix, overlap: z.array(z.string()).optional() }),
    description: '维恩交集图',
    component: ({ props }) => <BoardVenn {...props} />,
  }),
  defineComponent({
    name: 'Sequence',
    props: z.object({ title: z.string(), messages: matrix }),
    description: '时序泳道图',
    component: ({ props }) => <BoardSequence {...props} />,
  }),
  defineComponent({
    name: 'Gantt',
    props: z.object({ title: z.string(), tasks: matrix }),
    description: '甘特排期图',
    component: ({ props }) => <BoardGantt {...props} />,
  }),

  // Content, Decisions & Collaboration
  defineComponent({
    name: 'Cards',
    props: z.object({ title: z.string(), items: matrix, variant: z.string().optional() }),
    description: '概念卡片墙',
    component: ({ props }) => <KitCards {...props} />,
  }),
  defineComponent({
    name: 'Timeline',
    props: z.object({ title: z.string(), events: matrix, variant: z.string().optional() }),
    description: '时间轴',
    component: ({ props }) => <KitTimeline {...props} />,
  }),
  defineComponent({
    name: 'ProCon',
    props: z.object({ title: z.string(), pros: z.array(z.string()), cons: z.array(z.string()), variant: z.string().optional() }),
    description: '利弊天平',
    component: ({ props }) => <BoardProCon {...props} />,
  }),
  defineComponent({
    name: 'Checklist',
    props: z.object(named),
    description: '行动清单',
    component: ({ props }) => <BoardChecklist {...props} />,
  }),
  defineComponent({
    name: 'Kanban',
    props: z.object({ title: z.string(), columns: matrix }),
    description: '状态看板',
    component: ({ props }) => <BoardKanban {...props} />,
  }),
  defineComponent({
    name: 'Steps',
    props: z.object(named),
    description: '步骤',
    component: ({ props }) => <BoardSteps {...props} />,
  }),
  defineComponent({
    name: 'Compare',
    props: z.object({ title: z.string(), options: matrix }),
    description: '方案对比',
    component: ({ props }) => <BoardCompare {...props} />,
  }),
  defineComponent({
    name: 'Findings',
    props: z.object(named),
    description: '审查结果',
    component: ({ props }) => <BoardFindings {...props} />,
  }),

  // Engineering, Knowledge & Visual Accents
  defineComponent({
    name: 'HeroBanner',
    props: z.object({
      title: z.string(),
      subtitle: z.string(),
      illustration: z.string().optional(),
      pattern: z.string().optional(),
      badge: z.string().optional(),
    }),
    description: '视觉头图横幅',
    component: ({ props }) => <BoardHeroBanner {...props} />,
  }),
  defineComponent({
    name: 'StatusBoard',
    props: z.object(named),
    description: '状态面板',
    component: ({ props }) => <BoardStatusBoard {...props} />,
  }),
  defineComponent({
    name: 'Diff',
    props: z.object({ title: z.string(), items: matrix, variant: z.string().optional() }),
    description: '前后对比',
    component: ({ props }) => <BoardDiff {...props} />,
  }),
  defineComponent({
    name: 'SpecSheet',
    props: z.object(named),
    description: '规格与命令速查',
    component: ({ props }) => <BoardSpecSheet {...props} />,
  }),
  defineComponent({
    name: 'Note',
    props: z.object({
      title: z.string(),
      body: z.string(),
      tone: z.enum(['info', 'warning', 'success', 'danger', 'neutral']).optional(),
    }),
    description: '提示',
    component: ({ props }) => <BoardNote {...props} />,
  }),
  defineComponent({
    name: 'Formula',
    props: z.object({ title: z.string(), latex: z.string(), explanation: z.string() }),
    description: '公式',
    component: ({ props }) => <BoardFormula {...props} />,
  }),
  defineComponent({
    name: 'Code',
    props: z.object({ language: z.string(), code: z.string() }),
    description: '代码',
    component: ({ props }) => <BoardCode {...props} />,
  }),
  defineComponent({
    name: 'FollowUp',
    props: z.object({ questions: z.array(z.string()) }),
    description: '继续提问',
    component: ({ props }) => <BoardFollowUp {...props} />,
  }),
];

class BlockErrorBoundary extends Component<
  { blockKey: string; label: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) {
      return (
        <div className="oui-panel" role="note">
          <strong>{this.props.label}</strong>
          <div className="oui-copy">该组件渲染异常，其余内容已正常保留。</div>
        </div>
      );
    }
    return this.props.children;
  }
}

const root = defineComponent({
  name: 'Board',
  description: '回答图解',
  props: z.object({ title: z.string(), summary: z.string(), items: z.array(z.union(blocks.map(block => block.ref))) }),
  component: function Page({ props, renderNode }) {
    const { preview, question, image, tailBrush, scene } = useBoardKit();
    const style = useBoardStyle()?.style || 'sketch';
    const items = props.items.filter(node => node && (node.typeName !== 'FollowUp' || !preview));
    return (
      <>
        {(!preview || image || !scene?.implicitTitle) && <WhiteboardBlock id="sys-intro" className="oui-intro">
          {!preview && question && (
            <aside className="oui-question" title={question}>
              <b>{style === 'poster' ? 'YOU' : '问'}</b>
              <span>{question}</span>
            </aside>
          )}
          <strong><span>{props.title}</span></strong>
          {image && <figure><img alt="本轮配图" src={image} draggable={false} /></figure>}
          <div>{props.summary}</div>
        </WhiteboardBlock>}
        <div className="oui-grid">
          {items.map((node, i) => {
            const meta = node as { statementId?: string; componentId?: string };
            const rawId = meta.statementId || meta.componentId || `${node.typeName}_${i}`;
            // Namespace model-authored block IDs separately from system blocks (`sys-*`)
            // so a model statement like `intro = Note(...)` can never collide with `sys-intro`.
            const namespacedId = 'blk-' + rawId;
            return (
              <WhiteboardBlock className="oui-block" key={namespacedId} id={namespacedId} kind={node.typeName}
                revision={scene?.revisions?.[rawId]} highlighted={scene?.highlighted?.includes(rawId)}>
                <BlockErrorBoundary blockKey={namespacedId} label={node.typeName}>
                  {renderNode(node)}
                </BlockErrorBoundary>
              </WhiteboardBlock>
            );
          })}
        </div>
        {tailBrush && (
          <div className="oui-live-tail" aria-hidden="true">
            {tailBrush}
          </div>
        )}
      </>
    );
  },
});

const library = createLibrary({ root: root.name, components: [root, ...blocks] });
const theme = {
  fontBody: 'var(--font)',
  fontHeading: 'var(--font)',
  fontCode: 'var(--mono)',
  fontLabel: 'var(--font)',
  textNeutralPrimary: 'var(--text)',
  textNeutralSecondary: 'var(--muted)',
  borderDefault: 'var(--divider)',
};

function watchTheme(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function BoardOpenUI({ scene, ...actions }: ReadingProps) {
  const style = useBoardStyle()?.style || 'sketch';
  const id = 'board-oui-' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const dark = useSyncExternalStore(watchTheme, () => document.documentElement.dataset.theme === 'dark');
  const colors = useMemo(() => {
    const styles = getComputedStyle(document.documentElement);
    const palette = style === 'poster'
      ? ['poster-orange', 'poster-blue', 'poster-red', 'poster-teal', 'poster-type', 'bcv-violet']
      : ['wb-red', 'wb-gold', 'wb-blue', 'wb-green', 'bcv-violet', 'bcv-teal'];
    const defaultChartPalette = palette.map(key => styles.getPropertyValue('--' + key).trim()).filter(Boolean);
    return { ...theme, defaultChartPalette };
  }, [dark, style]);

  return (
    <div className="studio-openui" data-style={style} id={id} data-preview={actions.preview || undefined} aria-busy={!!actions.streaming}>
      <ThemeProvider mode={dark ? 'dark' : 'light'} lightTheme={colors} darkTheme={colors} cssSelector={'#' + id}>
        <BoardKitContext.Provider value={{ ...actions, scene }}>
          <Renderer
            library={library}
            response={scene.response}
            isStreaming={actions.streaming}
            publishObservability={false}
            toolProvider={null}
          />
        </BoardKitContext.Provider>
      </ThemeProvider>
    </div>
  );
}

export default BoardOpenUI;
