import { useState } from 'react';
import { Callout, CodeBlock } from '@openuidev/react-components';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { Formula } from '../../BoardSceneParts';
import { InkFrame } from '../primitives/InkFrame';
import { KitIllustration } from '../primitives/illustrations';
import { Panel } from '../primitives/Panel';
import { KitPattern } from '../primitives/patterns';
import { useBoardKit, type Rows } from '../context';

export function BoardHeroBanner({
  title,
  subtitle,
  illustration,
  pattern,
  badge,
}: {
  title: string;
  subtitle: string;
  illustration?: string;
  pattern?: string;
  badge?: string;
}) {
  return (
    <section className="kit-hero-banner">
      <InkFrame seed={77} />
      <KitPattern name={pattern || 'dots'} className="kit-hero-pattern" />
      <div className="kit-hero-copy">
        {badge && <span className="kit-hero-badge">{badge}</span>}
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {illustration && (
        <div className="kit-hero-art">
          <KitIllustration name={illustration} />
        </div>
      )}
    </section>
  );
}

function normalizeStatusTone(raw: string | number): 'ok' | 'warn' | 'error' | 'info' {
  const s = String(raw ?? '').trim().toLowerCase();
  if (['ok', 'healthy', 'pass', 'passed', 'up', 'ready', 'normal', '正常', '通过', '在线'].includes(s)) return 'ok';
  if (['warn', 'warning', 'degraded', 'slow', '警告', '降级', '偏高'].includes(s)) return 'warn';
  if (['error', 'fail', 'failed', 'down', 'critical', '异常', '失败', '离线'].includes(s)) return 'error';
  return 'info';
}

export function BoardStatusBoard({ title, items }: { title: string; items: Rows }) {
  return (
    <Panel title={title} icon="activity">
      <div className="kit-status-grid">
        {items.map((row, idx) => {
          const name = String(row[0] ?? '');
          const rawStatus = String(row[1] ?? '');
          const tone = normalizeStatusTone(rawStatus);
          const metric = row[2] !== undefined ? String(row[2]).trim() : '';
          const note = row[3] !== undefined ? String(row[3]).trim() : '';
          return (
            <div key={idx} className={`kit-status-item is-${tone}`}>
              <div className="kit-status-head">
                <i className="kit-status-led" aria-hidden="true" />
                <strong>{name}</strong>
                <span className="kit-status-pill">{rawStatus || tone}</span>
              </div>
              {(metric || note) && (
                <div className="kit-status-meta">
                  {metric && <code>{metric}</code>}
                  {note && <span>{note}</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

export function BoardDiff({
  title,
  items,
  variant = 'split',
}: {
  title: string;
  items: Rows;
  variant?: string;
}) {
  return (
    <Panel title={title} icon="git">
      <div className={variant === 'inline' ? 'kit-diff is-inline' : 'kit-diff is-split'}>
        {items.map(([label, before, after], idx) => (
          <div key={idx} className="kit-diff-row">
            <strong className="kit-diff-label">{String(label ?? '')}</strong>
            <div className="kit-diff-pair">
              <div className="kit-diff-side is-before">
                <span className="kit-diff-tag">前</span>
                <p>{String(before ?? '')}</p>
              </div>
              <div className="kit-diff-side is-after">
                <span className="kit-diff-tag">后</span>
                <p>{String(after ?? '')}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}

export function BoardSpecSheet({ title, items }: { title: string; items: Rows }) {
  const { preview } = useBoardKit();
  const [copiedIdx, setCopiedIdx] = useState<number>(-1);

  const copyText = (text: string, idx: number) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedIdx(idx);
      window.setTimeout(() => setCopiedIdx(c => (c === idx ? -1 : c)), 1400);
    });
  };

  return (
    <Panel title={title} icon="terminal">
      <dl className="kit-spec-list">
        {items.map((row, idx) => {
          const key = String(row[0] ?? '');
          const val = String(row[1] ?? '');
          const kind = String(row[2] ?? '').trim().toLowerCase();
          const isCmd = kind === 'cmd' || kind === 'copy' || kind === 'command';
          return (
            <div key={idx} className="kit-spec-row">
              <dt>{isCmd ? <code>{key}</code> : key}</dt>
              <dd>
                <span>{val}</span>
                {isCmd && !preview && (
                  <button
                    type="button"
                    className="kit-spec-copy"
                    title="复制命令"
                    onClick={() => copyText(key, idx)}
                  >
                    {copiedIdx === idx ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </Panel>
  );
}

export function BoardFormula({ title, latex, explanation }: { title: string; latex: string; explanation: string }) {
  return (
    <Panel title={title}>
      <Formula tex={latex} />
      {explanation && <div className="oui-copy">{explanation}</div>}
    </Panel>
  );
}

const CODE_COLLAPSE_LINES = 40;
const CODE_PREVIEW_LINES = 20;

export function BoardCode({ language, code }: { language: string; code: string }) {
  const { preview } = useBoardKit();
  const [expanded, setExpanded] = useState(false);
  const lines = code.split('\n');
  const limit = preview ? CODE_PREVIEW_LINES : CODE_COLLAPSE_LINES;
  const isLong = lines.length > limit;
  const displayed = isLong && !expanded ? lines.slice(0, limit).join('\n') : code;

  return (
    <div className="kit-code-wrap">
      <CodeBlock language={language} codeString={displayed} />
      {isLong && (
        <div className="kit-code-footer">
          <span>共 {lines.length} 行</span>
          {preview ? (
            <span>双击查看完整代码</span>
          ) : (
            <button type="button" onClick={() => setExpanded(v => !v)}>
              {expanded ? '收起代码' : `展开剩余 ${lines.length - limit} 行`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function BoardNote({
  title,
  body,
  tone,
}: {
  title: string;
  body: string;
  tone?: 'info' | 'warning' | 'success' | 'danger' | 'neutral';
}) {
  return <Callout title={title} description={body} variant={tone || 'info'} />;
}

export function BoardFollowUp({ questions }: { questions: string[] }) {
  const { onCardAction } = useBoardKit();
  if (!onCardAction) return null;
  return (
    <div className="oui-questions">
      {questions.map((label, i) => (
        <button
          type="button"
          key={i}
          onClick={() => onCardAction({ action: 'branch', label, prompt: label })}
        >
          <b aria-hidden="true">{String(i + 1).padStart(2, '0')}</b>
          <span>{label} <ArrowUpRight size={18} /></span>
        </button>
      ))}
    </div>
  );
}
