import { useCallback, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Renderer, useIsStreaming, type ActionEvent, type ComponentRenderProps } from '@openuidev/react-lang';
import { ThemeProvider } from '@openuidev/react-ui';
import { openuiChatLibrary, openuiLibrary } from '@openuidev/react-ui/genui-lib';
import '@openuidev/react-ui/index.css';
import type { ReadingProps } from './OpenUIReading';
import { BoardFollowUps, BoardTable, BranchItem, BranchMap, ChartViews } from './BoardOpenUIBlocks';
import { CheckItem, CheckReport, MetricChange, MetricCompare } from './BoardInsights';
import { BoardCallout, BoardTextCallout, BoardCode } from './BoardOpenUIContent';
import { ArchitectureFlow, FlowEdge, FlowNode, KpiItem, KpiStrip, Timeline, TimelineItem } from './BoardOpenUIVisuals';
import { AnswerHeadline, AnswerPanels } from './BoardAnswerPanels';
import { CompareRow, PairCompare } from './BoardComparison';
import { ChartPreview } from './BoardTrend';
import { Markdown } from '../../shared/markdown/Markdown';
import './styles/board-openui.css';

const themeMode = () => document.documentElement.dataset.theme === 'dark';
const subscribeTheme = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
};

const STACK_ROOT_RE = /^\s*root\s*=\s*Stack\s*\(/m;

// OpenUI samples the middle for one series and its two neighbors for a pair.
// Use teal for a single series and blue/orange for comparisons in either mode.
const lightChartTheme = {
  defaultChartPalette: ['#1c7fa2', '#936515', '#bc4168', '#3466c8', '#008475', '#bf5b17', '#8452ba', '#527e22'],
};
const darkChartTheme = {
  defaultChartPalette: ['#65c9e6', '#e4cb72', '#f18fac', '#78a9ff', '#55d0bc', '#ffac69', '#bc9afa', '#a5d57c'],
};

// Keep SDK schemas and nested actions. Register the diagram components in
// Card.children, alongside the official components, without a second parser.
const {
  Callout,
  TextCallout,
  CodeBlock,
  CardHeader,
  FollowUpBlock,
  FollowUpItem,
  SectionBlock,
  SectionItem,
  Steps,
  Table,
} = openuiChatLibrary.components;
const { Stack } = openuiLibrary.components;
const FoldableSections = SectionBlock.component;
const StandardSteps = Steps.component;

function BoardHeader({ props }: ComponentRenderProps<{ title?: string; subtitle?: string }>) {
  if (!props.title && !props.subtitle) return null;
  return <AnswerHeadline>
    {props.title && <h3>{props.title}</h3>}
    {props.subtitle && <p>{props.subtitle}</p>}
  </AnswerHeadline>;
}

function BoardSections(input: ComponentRenderProps<{
  isFoldable?: boolean;
  sections?: { props?: { trigger?: string; content?: unknown } }[];
}>) {
  const { sections, isFoldable } = input.props;
  if (isFoldable !== false || !Array.isArray(sections) || !sections.length) return <FoldableSections {...input} />;
  const ready = sections.filter(section => section?.props?.trigger || section?.props?.content);
  if (!ready.length) return null;
  return <AnswerPanels panels={ready.map(section => ({
    title: String(section?.props?.trigger ?? ''),
    body: input.renderNode(section?.props?.content),
  }))} />;
}

function BoardSteps(input: ComponentRenderProps<{ items?: { props?: { title?: string; details?: string } }[] }>) {
  const streaming = useIsStreaming();
  const panels = [];
  for (const item of Array.isArray(input.props.items) ? input.props.items : []) {
    const step = item?.props;
    if (typeof step?.details !== 'string' || typeof step.title !== 'string') {
      // Forward references may arrive after the Steps block. Don't reset the
      // reader's current step while the next one is still being generated.
      if (streaming) break;
      return <StandardSteps {...input} />;
    }
    panels.push({ title: step.title, body: <Markdown>{step.details}</Markdown> });
  }
  return panels.length < 2 ? <StandardSteps {...input} /> : <AnswerPanels sequence panels={panels} />;
}

const chartNames = [
  'LineChart',
  'AreaChart',
  'BarChart',
  'HorizontalBarChart',
  'PieChart',
  'RadialChart',
  'RadarChart',
  'SingleStackedBarChart',
] as const;

const chartOverrides = chartNames.map(name => {
  const definition = openuiChatLibrary.components[name];
  const Chart = definition.component;
  return { ...definition, component: (input: ComponentRenderProps) =>
    <ChartViews {...input} chartType={name}><Chart {...input} /></ChartViews> };
});

const sharedOverrides = [
  ...chartOverrides,
  { ...Callout, component: BoardCallout },
  { ...TextCallout, component: BoardTextCallout },
  { ...CodeBlock, component: BoardCode },
  { ...CardHeader, component: BoardHeader },
  { ...Steps, component: BoardSteps },
  { ...Table, component: BoardTable },
];

const boardLibrary = openuiChatLibrary.extend({
  components: {
    add: [
      { component: Stack, slots: ['Card.children'] },
      CheckItem, { component: CheckReport, slots: ['Card.children'] },
      MetricChange, { component: MetricCompare, slots: ['Card.children'] },
      BranchItem, { component: BranchMap, slots: ['Card.children'] },
      CompareRow, { component: PairCompare, slots: ['Card.children'] },
      KpiItem, { component: KpiStrip, slots: ['Card.children'] },
      TimelineItem, { component: Timeline, slots: ['Card.children'] },
      FlowNode, FlowEdge, { component: ArchitectureFlow, slots: ['Card.children'] },
    ],
    override: [
      ...sharedOverrides,
      { ...SectionBlock, component: BoardSections },
      { ...FollowUpBlock, component: BoardFollowUps },
    ],
  },
});

// Keep root = Stack(...) on the full Weave component & override registry so
// multi-column or asymmetric layouts never downgrade to raw SDK defaults.
const boardStackLibrary = openuiLibrary.extend({
  components: {
    add: [
      SectionItem, { ...SectionBlock, component: BoardSections },
      FollowUpItem, { ...FollowUpBlock, component: BoardFollowUps },
      CheckItem, CheckReport,
      MetricChange, MetricCompare,
      BranchItem, BranchMap,
      CompareRow, PairCompare,
      KpiItem, KpiStrip,
      TimelineItem, Timeline,
      FlowNode, FlowEdge, ArchitectureFlow,
    ],
    override: sharedOverrides,
  },
});

function resolveLibrary(response: string) {
  return STACK_ROOT_RE.test(response) ? boardStackLibrary : boardLibrary;
}

// OpenUI wraps form values in { componentType, value }. Keep the draft
// human-readable and scoped to the submitted form, never the whole store.
function formLines(event: ActionEvent) {
  const fields = event.formName && event.formState?.[event.formName];
  if (!fields || typeof fields !== 'object') return [];
  return Object.entries(fields).flatMap(([name, field]) => {
    if (!field || typeof field !== 'object' || !('value' in field)) return [];
    const raw = field.value;
    const value = (Array.isArray(raw) ? raw : [raw])
      .filter(item => ['boolean', 'string', 'number'].includes(typeof item)).join('、').trim();
    return value ? [name + '：' + value] : [];
  });
}

export function BoardOpenUI({ scene, preview, streaming, tailBrush, onCardAction, onOpenFile, fallback }: ReadingProps & { fallback: ReactNode }) {
  const id = useId();
  const [empty, setEmpty] = useState<string>();
  const dark = useSyncExternalStore(subscribeTheme, themeMode, () => false);
  const library = useMemo(() => resolveLibrary(scene.response), [scene.response]);

  const handleAction = useCallback((event: ActionEvent) => {
    if (event.type === 'open_url') {
      const url = typeof event.params?.url === 'string' ? event.params.url.trim() : '';
      if (!url) return;
      if (/^https?:\/\//i.test(url)) {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else if (onOpenFile && !/^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(url)) {
        onOpenFile(url);
      }
      return;
    }
    const prompt = String(
      event.humanFriendlyMessage
      || (typeof event.params?.message === 'string' ? event.params.message : '')
      || (typeof event.params?.prompt === 'string' ? event.params.prompt : '')
      || (typeof event.params?.label === 'string' ? event.params.label : ''),
    ).trim();
    if (!prompt || !onCardAction) return;
    onCardAction({ action: 'branch', label: prompt, prompt: [prompt, ...formLines(event)].join('\n') });
  }, [onCardAction, onOpenFile]);

  return (
    <div
      className="studio-openui"
      id={id}
      data-preview={preview || undefined}
      aria-busy={Boolean(streaming)}
      onKeyDown={event => {
        // SDK list actions are focusable divs with only a click handler.
        if (event.defaultPrevented || event.nativeEvent.isComposing || !['Enter', ' '].includes(event.key)) return;
        const item = event.target;
        if (!(item instanceof HTMLElement) || !item.matches('.openui-list-item-clickable[role="button"]')) return;
        event.preventDefault();
        if (!event.repeat) item.click();
      }}
    >
      {empty === scene.response && !streaming ? fallback : <ChartPreview.Provider value={!!preview}>
        <ThemeProvider mode={dark ? 'dark' : 'light'} lightTheme={lightChartTheme} darkTheme={darkChartTheme}>
          <Renderer
            response={scene.response}
            library={library}
            isStreaming={Boolean(streaming)}
            onAction={handleAction}
            onParseResult={result => {
              if (streaming || !result) return;
              const children = result.root?.props.children;
              if (!result.root || (Array.isArray(children) && !children.some(Boolean))) setEmpty(scene.response);
            }}
          />
        </ThemeProvider>
      </ChartPreview.Provider>}
      {streaming && tailBrush && <div className="answer-drawing">{tailBrush}</div>}
    </div>
  );
}

export default BoardOpenUI;
