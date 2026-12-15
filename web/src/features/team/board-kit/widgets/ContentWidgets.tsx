import { useState } from 'react';
import { Steps, StepsItem, Tag } from '@openuidev/react-components';
import { Check, ChevronDown, ChevronRight, FileCode2, Quote, ThumbsDown, ThumbsUp } from 'lucide-react';
import { KitIcon } from '../primitives/KitIcon';
import { Panel } from '../primitives/Panel';
import { useBoardKit, type Rows } from '../context';

export function KitCards({ title, items, variant = 'grid' }: { title: string; items: Rows; variant?: string }) {
  const mode = variant || 'grid';
  const [openIdx, setOpenIdx] = useState<number>(0);

  return (
    <Panel title={title} icon={mode === 'profile' ? 'users' : mode === 'quote' ? 'message' : 'grid'}>
      {mode === 'accordion' ? (
        <div className="kit-accordion">
          {items.map((row, idx) => {
            const open = openIdx === idx;
            const head = String(row[0] ?? '');
            const body = String(row[1] ?? '');
            const tag = row[2] !== undefined ? String(row[2]).trim() : '';
            const icon = row[3];
            return (
              <div key={idx} className={`kit-acc-item is-cat-${(idx % 6) + 1}`} data-open={open || undefined}>
                <button type="button" className="kit-acc-trigger" aria-expanded={open} onClick={() => setOpenIdx(open ? -1 : idx)}>
                  {icon !== undefined && <KitIcon name={icon} size={14} className="kit-acc-icon" />}
                  <strong>{head}</strong>
                  {tag && <span className="oui-card-tag">{tag}</span>}
                  <ChevronDown size={14} className="kit-acc-chevron" />
                </button>
                {open && <div className="kit-acc-body">{body}</div>}
              </div>
            );
          })}
        </div>
      ) : mode === 'quote' ? (
        <div className="kit-quotes">
          {items.map((row, idx) => (
            <blockquote key={idx} className={`kit-quote-card is-cat-${(idx % 6) + 1}`}>
              <Quote size={15} className="kit-quote-mark" aria-hidden="true" />
              <p>{String(row[1] ?? row[0] ?? '')}</p>
              <footer>
                <strong>{String(row[0] ?? '')}</strong>
                {row[2] !== undefined && String(row[2]).trim() && <span>{String(row[2])}</span>}
              </footer>
            </blockquote>
          ))}
        </div>
      ) : mode === 'profile' ? (
        <div className="kit-profiles">
          {items.map((row, idx) => {
            const name = String(row[0] ?? '');
            const bio = String(row[1] ?? '');
            const role = row[2] !== undefined ? String(row[2]).trim() : '';
            const icon = row[3];
            const monogram = Array.from(name.trim())[0] || '?';
            return (
              <article key={idx} className={`kit-profile-card is-cat-${(idx % 6) + 1}`}>
                <div className="kit-profile-avatar" aria-hidden="true">
                  {icon !== undefined ? <KitIcon name={icon} size={18} /> : <span>{monogram}</span>}
                </div>
                <div className="kit-profile-main">
                  <div className="kit-profile-head">
                    <strong>{name}</strong>
                    {role && <span className="oui-card-tag">{role}</span>}
                  </div>
                  <p>{bio}</p>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="oui-cards">
          {items.map((row, idx) => {
            const name = String(row[0] ?? '');
            const body = String(row[1] ?? '');
            const tag = row[2] !== undefined ? String(row[2]).trim() : '';
            const icon = row[3];
            return (
              <article key={idx} className={`oui-card-tile is-cat-${(idx % 6) + 1}`}>
                <div className="oui-card-tile-head">
                  {icon !== undefined ? (
                    <span className="kit-card-icon"><KitIcon name={icon} size={14} /></span>
                  ) : (
                    <i className="oui-card-dot" aria-hidden="true" />
                  )}
                  <strong>{name}</strong>
                  {tag && <span className="oui-card-tag">{tag}</span>}
                </div>
                <p className="oui-card-body">{body}</p>
              </article>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

export function KitTimeline({ title, events, variant = 'vertical' }: { title: string; events: Rows; variant?: string }) {
  const mode = variant || 'vertical';
  return (
    <Panel title={title} icon="flag">
      <ol className={mode === 'horizontal' ? 'kit-tl-horizontal' : mode === 'zigzag' ? 'kit-tl-zigzag' : 'oui-timeline'}>
        {events.map((row, idx) => {
          const hasThree = row.length >= 3 && String(row[2] ?? '').trim() !== '';
          const stage = hasThree ? String(row[0]) : `阶段 ${idx + 1}`;
          const heading = hasThree ? String(row[1]) : String(row[0]);
          const detail = hasThree ? String(row[2]) : String(row[1] ?? '');
          return (
            <li key={idx} className={`oui-tl-item is-cat-${(idx % 6) + 1}`}>
              <span className="oui-tl-marker" aria-hidden="true"><i /></span>
              <div className="oui-tl-card">
                <span className="oui-tl-stage">{stage}</span>
                <strong className="oui-tl-title">{heading}</strong>
                {detail && <p className="oui-tl-detail">{detail}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

export function BoardProCon({
  title,
  pros,
  cons,
  variant = 'balance',
}: {
  title: string;
  pros: string[];
  cons: string[];
  variant?: string;
}) {
  const tilt = Math.max(-10, Math.min(10, (cons.length - pros.length) * 3.5));

  return (
    <Panel title={title} icon="scale">
      {variant === 'balance' && (
        <div className="kit-procon-scale" aria-hidden="true">
          <svg viewBox="0 0 240 64" width="240" height="64">
            <line x1="120" y1="14" x2="120" y2="56" stroke="var(--border-strong)" strokeWidth="2.4" strokeLinecap="round" />
            <line x1="92" y1="56" x2="148" y2="56" stroke="var(--border-strong)" strokeWidth="2.6" strokeLinecap="round" />
            <g transform={`rotate(${tilt} 120 20)`}>
              <line x1="42" y1="20" x2="198" y2="20" stroke="var(--text)" strokeWidth="2.2" strokeLinecap="round" />
              <circle cx="42" cy="20" r="5" fill="var(--success)" />
              <circle cx="198" cy="20" r="5" fill="var(--error)" />
            </g>
            <circle cx="120" cy="20" r="4.5" fill="var(--accent)" />
          </svg>
        </div>
      )}
      <div className="kit-procon-cols">
        <div className="kit-procon-col is-pro">
          <div className="kit-procon-head"><ThumbsUp size={14} /><strong>优势 ({pros.length})</strong></div>
          <ul>{pros.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </div>
        <div className="kit-procon-col is-con">
          <div className="kit-procon-head"><ThumbsDown size={14} /><strong>局限 ({cons.length})</strong></div>
          <ul>{cons.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </div>
      </div>
    </Panel>
  );
}

export function BoardChecklist({ title, items }: { title: string; items: Rows }) {
  const { preview } = useBoardKit();
  const [checkedMap, setCheckedMap] = useState<Record<number, boolean>>(() => {
    const initial: Record<number, boolean> = {};
    items.forEach((row, i) => {
      const flag = String(row[1] ?? '').trim().toLowerCase();
      initial[i] = ['done', 'true', '1', 'yes', 'completed', '已完成', '是', '✓'].includes(flag);
    });
    return initial;
  });

  const doneCount = items.reduce((acc, _, i) => acc + (checkedMap[i] ? 1 : 0), 0);
  const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0;

  return (
    <Panel
      title={title}
      icon="checklist"
      tools={<span className="kit-check-summary">{doneCount}/{items.length} · {pct}%</span>}
    >
      <div className="kit-check-bar" aria-hidden="true">
        <div className="kit-check-bar-fill" style={{ width: `${pct}%` }} />
      </div>
      <ul className="kit-checklist">
        {items.map((row, idx) => {
          const checked = Boolean(checkedMap[idx]);
          const text = String(row[0] ?? '');
          const note = row[2] !== undefined ? String(row[2]).trim() : '';
          return (
            <li key={idx} className={checked ? 'kit-check-item is-done' : 'kit-check-item'}>
              <button
                type="button"
                className="kit-check-btn"
                disabled={preview}
                aria-pressed={checked}
                onClick={() => setCheckedMap(prev => ({ ...prev, [idx]: !prev[idx] }))}
              >
                <span className="kit-check-box" aria-hidden="true">
                  {checked && <Check size={12} strokeWidth={2.6} />}
                </span>
                <span className="kit-check-text">
                  <strong>{text}</strong>
                  {note && <small>{note}</small>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

export function BoardKanban({ title, columns }: { title: string; columns: Rows }) {
  return (
    <Panel title={title} icon="grid">
      <div className="kit-kanban">
        {columns.map((row, ci) => {
          const colTitle = String(row[0] ?? '');
          const cards = row.slice(1).map(v => String(v ?? '').trim()).filter(Boolean);
          return (
            <div key={ci} className={`kit-kanban-col is-cat-${(ci % 6) + 1}`}>
              <div className="kit-kanban-head">
                <i aria-hidden="true" />
                <strong>{colTitle}</strong>
                <span>{cards.length}</span>
              </div>
              <div className="kit-kanban-cards">
                {cards.map((card, ki) => (
                  <div key={ki} className="kit-kanban-card">{card}</div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

export function BoardSteps({ title, items }: { title: string; items: Rows }) {
  return (
    <Panel title={title}>
      <Steps>
        {items.map(([heading, details], i) => (
          <StepsItem key={i} number={i + 1} title={String(heading ?? '')} details={String(details ?? '')} />
        ))}
      </Steps>
    </Panel>
  );
}

export function BoardCompare({ title, options }: { title: string; options: Rows }) {
  const { onCardAction, cardState } = useBoardKit();
  return (
    <Panel title={title} icon="scale">
      <div className="oui-comparison">
        {options.map(([label, benefit, limit], i) => (
          <div key={i} data-selected={cardState?.chosen?.value === String(label) || undefined}>
            <strong>{label}</strong>
            <div>{benefit}</div>
            <div className="oui-copy">{limit}</div>
            {onCardAction && (
              <button
                type="button"
                className="oui-link"
                onClick={() => onCardAction({ action: 'choose', value: String(label), label: String(label) })}
              >
                {cardState?.chosen?.value === String(label) ? '已选择' : '选择此方案'}
                <ChevronRight size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}

export function BoardFindings({ title, items }: { title: string; items: Rows }) {
  const { onOpenFile, preview } = useBoardKit();
  const [selected, select] = useState('');
  const levels = [...new Set(items.map(row => String(row[2] ?? '')).filter(Boolean))];
  const visible = items.filter(row => !selected || String(row[2]) === selected);

  return (
    <Panel title={title} icon="search">
      {levels.length > 1 && !preview && (
        <div className="oui-filter">
          {['', ...levels].map(level => (
            <button type="button" key={level} aria-pressed={selected === level} onClick={() => select(level)}>
              {level || '全部'}
            </button>
          ))}
        </div>
      )}
      <div className="oui-findings">
        {visible.map(([label, body, level, file], i) => (
          <div key={i}>
            <div className="oui-heading">
              <strong>{label}</strong>
              {!!level && (
                <Tag
                  text={String(level)}
                  size="sm"
                  variant={level === 'P0' ? 'danger' : level === 'P1' ? 'warning' : 'neutral'}
                />
              )}
            </div>
            <div className="oui-copy">{body}</div>
            {!!file && (
              <button
                type="button"
                title={String(file)}
                disabled={!onOpenFile}
                className="oui-file"
                onClick={() => onOpenFile?.(String(file))}
              >
                <FileCode2 size={14} />
                <bdi dir="ltr">{file}</bdi>
              </button>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}
