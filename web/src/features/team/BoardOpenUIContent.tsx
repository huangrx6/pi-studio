import { useState } from 'react';
import { CodeBlock, MarkDownRenderer } from '@openuidev/react-ui';
import { openuiChatLibrary } from '@openuidev/react-ui/genui-lib';
import type { ComponentRenderProps } from '@openuidev/react-lang';
import { CircleAlert, CircleCheck, CircleX, CodeXml, Info, StickyNote, WrapText } from 'lucide-react';
import './styles/board-openui-content.css';

const noticeIcons = { info: Info, success: CircleCheck, warning: CircleAlert, error: CircleX, neutral: StickyNote };
type NoticeProps = { variant?: keyof typeof noticeIcons | 'danger'; title?: string; description?: string; visible?: unknown };

function Notice({ variant, title, description, plain }: NoticeProps & { plain?: boolean }) {
  const tone = variant === 'danger' ? 'error'
    : variant && Object.hasOwn(noticeIcons, variant) ? variant : 'neutral';
  const Icon = noticeIcons[tone];
  if (!title && !description) return null;
  return <aside className="answer-notice" data-tone={tone}>
    {title && <strong><Icon aria-hidden="true" />{title}</strong>}
    {description && (plain ? <span>{description}</span> : <MarkDownRenderer textMarkdown={description} />)}
  </aside>;
}

const StandardCallout = openuiChatLibrary.components.Callout.component;
export function BoardCallout(input: ComponentRenderProps<NoticeProps>) {
  // Keep the SDK's reactive visibility bindings and dismissal timer.
  if (input.props.visible != null) return <StandardCallout {...input} />;
  return <Notice {...input.props} />;
}

export function BoardTextCallout({ props }: ComponentRenderProps<NoticeProps>) {
  return <Notice {...props} plain />;
}

const syntax = {
  'pre[class*="language-"]': { background: 'var(--code-bg)', color: 'var(--text)' },
  'code[class*="language-"]': { color: 'var(--text)' },
  comment: { color: 'var(--muted)' },
  keyword: { color: 'var(--syntax-keyword)' },
  string: { color: 'var(--syntax-string)' },
  function: { color: 'var(--syntax-function)' },
  number: { color: 'var(--syntax-number)' },
  boolean: { color: 'var(--syntax-keyword)' },
  property: { color: 'var(--syntax-function)' },
  tag: { color: 'var(--syntax-keyword)' },
  'attr-value': { color: 'var(--syntax-string)' },
};

export function BoardCode({ props }: ComponentRenderProps<{ language?: string; codeString?: string }>) {
  const [wrap, setWrap] = useState(true);
  const language = props.language || 'text';
  if (typeof props.codeString !== 'string') return null;
  return <section className="answer-code" data-wrap={wrap}>
    <header>
      <CodeXml aria-hidden="true" /><span>{language}</span>
      <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
        <WrapText aria-hidden="true" />自动换行
      </button>
    </header>
    <CodeBlock language={language} codeString={props.codeString} theme={syntax} />
  </section>;
}
