import { useId, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, CircleAlert, Files, FlaskConical, Layers3, List, Maximize2, Minimize2, Sparkles, Waypoints } from 'lucide-react';
import { Markdown } from '../../shared/markdown/Markdown';
import { answerLayout } from './board-local';
import './styles/board-answer.css';

type Panel = { title: string; body: ReactNode };

export function AnswerHeadline({ children }: { children: ReactNode }) {
  return <header className="answer-heading">
    <span className="answer-mark" aria-hidden="true"><Sparkles /></span>
    <div className="answer-lead">{children}</div>
    <svg className="answer-traces" viewBox="0 0 118 60" fill="none" aria-hidden="true">
      <path d="M0 30H18C41 30 28 9 51 9H118M0 30H48C71 30 58 51 81 51H118M0 30H118" />
      <circle cx="58" cy="9" r="3" /><circle cx="79" cy="30" r="3" /><circle cx="98" cy="51" r="3" />
    </svg>
  </header>;
}

function sectionTone(title: string) {
  if (/注意|限制|风险|例外|待确认|未验证|失败|未覆盖|待验证|缺失|caveat|limit|warn|risk/i.test(title)) return 'note';
  if (/验证|测试|检查|verify|validation|test/i.test(title)) return 'check';
  if (/文件|产物|files|artifacts/i.test(title)) return 'file';
  return 'info';
}

function StepPath({ panels, current, select, id }: {
  panels: Panel[]; current: number; select: (index: number) => void; id: string;
}) {
  // Balance the groups so a nine-step path never ends with a lone ninth stop.
  const groups = Math.ceil(panels.length / 8);
  const group = Math.floor(current * groups / panels.length);
  const start = Math.ceil(group * panels.length / groups);
  const end = Math.ceil((group + 1) * panels.length / groups);
  const paged = groups > 1;
  return <div className="answer-path-nav" role="group" aria-label="流程步骤">
    {paged && <button type="button" aria-label="上一组步骤" disabled={!start}
      onClick={() => select(start - 1)}><ChevronLeft aria-hidden="true" /></button>}
    <div className="answer-path" data-long={end - start > 5 || undefined}>
      {panels.slice(start, end).map(({ title }, offset) => {
        const i = start + offset;
        return <button type="button" key={i} id={id + '-step-' + i} aria-controls={id + i} aria-pressed={i === current}
          aria-label={`第 ${i + 1} 步 · ${title}`} title={title} tabIndex={i === current ? 0 : -1}
          onClick={() => select(i)} onKeyDown={event => {
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? panels.length - 1
              : event.key === 'ArrowLeft' ? Math.max(0, i - 1)
                : event.key === 'ArrowRight' ? Math.min(panels.length - 1, i + 1) : undefined;
            if (next === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            select(next);
            requestAnimationFrame(() => document.getElementById(id + '-step-' + next)?.focus());
          }}>
          <b>{i + 1}</b><span>{title}</span>
        </button>;
      })}
    </div>
    {paged && <button type="button" aria-label="下一组步骤" disabled={end === panels.length}
      onClick={() => select(end)}><ChevronRight aria-hidden="true" /></button>}
  </div>;
}

export function AnswerPanels({ panels, sequence = false }: { panels: Panel[]; sequence?: boolean }) {
  const id = useId();
  const [focus, setFocus] = useState<number>();
  const [allSteps, showAllSteps] = useState(false);
  const long = sequence && panels.length > 3;
  const focused = long && allSteps ? undefined
    : focus !== undefined && focus < panels.length ? focus : long ? 0 : undefined;
  const comparison = panels.length === 2 && /^(之前|原来|旧版|改动前|修改前|调整前|before)$/i.test(panels[0].title)
    && /^(之后|现在|新版|改动后|修改后|调整后|after)$/i.test(panels[1].title);
  const showPath = sequence && focused !== undefined;
  return <>
    {long && <div className="answer-path-tools">
      <span><Waypoints aria-hidden="true" />{showPath ? `第 ${focused + 1} / ${panels.length} 步` : `${panels.length} 个步骤`}</span>
      <button type="button" aria-expanded={!showPath} onClick={() => showAllSteps(showPath)}>
        {showPath ? <List aria-hidden="true" /> : <Waypoints aria-hidden="true" />}{showPath ? '展开全部' : '逐步查看'}
      </button>
    </div>}
    {showPath && <StepPath id={id} panels={panels} current={focused} select={setFocus} />}
    <div className="answer-panels" data-layout={sequence ? 'steps' : comparison ? 'compare' : 'topics'}>
      {panels.map(({ title, body }, i) => {
        if (long && focused !== undefined && i !== focused) return <section key={i} id={id + i} hidden />;
        const tone = sectionTone(title);
        const Icon = { check: FlaskConical, file: Files, note: CircleAlert, info: Layers3 }[tone];
        const Expand = focused === i ? Minimize2 : Maximize2;
        return <section className="answer-panel" id={id + i} data-tone={tone} key={i} data-focused={focused === i || undefined}
          hidden={focused !== undefined && focused !== i}>
          <h4>{sequence ? <span>{i + 1}</span> : <Icon aria-hidden="true" />}{title}
            {panels.length > 1 && !(long && showPath) && <button type="button" className="answer-focus" aria-pressed={focused === i}
              aria-label={(focused === i ? '显示全部 · ' : '单独查看 · ') + title}
              title={focused === i ? '显示全部' : '单独查看'}
              onClick={() => {
                showAllSteps(false);
                setFocus(focused === i ? undefined : i);
              }}><Expand aria-hidden="true" /></button>}
          </h4>
          <div className="answer-panel-text">{body}</div>
          {focused === undefined && (sequence || comparison) && i < panels.length - 1 && <ArrowRight className="answer-next" aria-hidden="true" />}
        </section>;
      })}
    </div>
  </>;
}

export function MarkdownAnswer({ text, preview, executed }: { text: string; preview: boolean; executed?: boolean }) {
  const layout = useMemo(() => answerLayout(text), [text]);
  const render = (value: string) => <Markdown codeChrome={!preview} streaming={false}>{value}</Markdown>;
  if (!layout) {
    const body = <div className="reading-paragraph">{render(text)}</div>;
    return executed && text.length <= 280 && !text.includes('\n')
      ? <AnswerHeadline>{body}</AnswerHeadline> : body;
  }
  return <div className="answer-composition">
    {layout.intro && <AnswerHeadline><div className="answer-intro">{render(layout.intro)}</div></AnswerHeadline>}
    <AnswerPanels panels={layout.panels.map(({ title, body }) => ({ title, body: render(body) }))} sequence={layout.sequence} />
  </div>;
}
