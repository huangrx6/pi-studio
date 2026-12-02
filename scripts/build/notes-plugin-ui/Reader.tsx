import { Children, isValidElement, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Braces, Check, Clock, Copy, ImageOff } from 'lucide-react';
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import katex from 'katex';
import { parse as parseYaml } from 'yaml';
import { htmlPreview } from './html-preview';
import { previewColor, type Scheme } from './appearance';
import { message, request, type Entry, type LocalAsset } from './bridge';
import 'katex/dist/katex.min.css';

const DocumentViewer = lazy(() => import('./DocumentViewer'));

export type Heading = { id: string; text: string; level: number };

type AstNode = { type: string; value?: string; children?: AstNode[]; data?: { hProperties: Record<string, string> } };
const WIKI = /\[\[([^|\]\r\n]+)(?:\|([^\]\r\n]+))?\]\]/g;
const IMAGE = /^data:image\/(?:png|gif|jpeg|webp|avif|svg\+xml)[;,]/i;
const MATH_SCOPE = { trust: false, maxExpand: 160, maxSize: 14, strict: 'ignore', throwOnError: false } as const;

function noteSyntax() {
  return (tree: AstNode) => {
    function visit(node: AstNode) {
      if (!node.children || ['link', 'linkReference', 'image', 'inlineCode', 'code'].includes(node.type)) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text' || !child.value?.includes('[[')) { visit(child); return [child]; }
        const text = child.value;
        const nodes: AstNode[] = [];
        let end = 0;
        for (const match of text.matchAll(WIKI)) {
          if (match.index > end) nodes.push({ type: 'text', value: text.slice(end, match.index) });
          const target = match[1].trim();
          nodes.push({ type: 'link', url: 'notes-wiki:' + encodeURIComponent(target),
            children: [{ type: 'text', value: match[2] || target }] } as AstNode);
          end = match.index + match[0].length;
        }
        if (end < text.length) nodes.push({ type: 'text', value: text.slice(end) });
        return nodes;
      });
      if (node.type !== 'blockquote') return;
      const first = node.children[0]?.children?.[0];
      const callout = first?.value?.match(/^\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\][ \t]*(?:\r?\n)?/i);
      if (first && callout) {
        node.data = { hProperties: { 'data-callout': callout[1].toLowerCase() } };
        first.value = first.value?.slice(callout[0].length);
      }
    }
    visit(tree);
  };
}

function fields(text: string) {
  const match = text.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match || match[1].length > 16_000) return { body: text, properties: [] as Array<[string, string]>, tags: [] as string[] };
  try {
    const value = parseYaml(match[1], { maxAliasCount: 0 });
    const properties: Array<[string, string]> = [];
    const tags: string[] = [];
    for (const [key, label] of [['title', '标题'], ['created', '创建'], ['updated', '更新'], ['tags', '标签'], ['status', '状态']]) {
      const item = value?.[key];
      if (typeof item === 'string' || typeof item === 'number') {
        properties.push([label, String(item)]);
        if (key === 'tags') tags.push(String(item));
      } else if (Array.isArray(item) && item.every(tag => typeof tag === 'string') && item.length) {
        properties.push([label, item.join(' · ')]);
        if (key === 'tags') tags.push(...item);
      }
    }
    return { body: text.slice(match[0].length), properties, tags };
  } catch {
    return { body: text, properties: [] as Array<[string, string]>, tags: [] as string[] };
  }
}

function readingStats(body: string) {
  const plain = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`[\]()|!-]/g, ' ')
    .trim();
  const cjk = (plain.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []).length;
  const words = (plain.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ').match(/[A-Za-z0-9_]+/g) ?? []).length;
  const total = cjk + words;
  const minutes = Math.max(1, Math.round(total / 260));
  return { total, minutes };
}

function textOf(children: ReactNode): string {
  return Children.toArray(children).map(item => {
    if (isValidElement<{ children?: ReactNode }>(item)) return textOf(item.props.children);
    return typeof item === 'string' || typeof item === 'number' ? String(item) : '';
  }).join('');
}

function LocalImage({ from, src, alt, library }: { from: string; src?: string; alt?: string; library: string }) {
  const [loaded, setLoaded] = useState('');
  useEffect(() => {
    if (!src || IMAGE.test(src) || /^[a-z][a-z\d+.-]*:|^\//i.test(src)) return;
    let active = true;
    void request<LocalAsset>('asset', { from, href: src, library }).then(asset => {
      if (active) setLoaded(asset.dataUrl ?? '');
    }).catch(() => {});
    return () => { active = false; };
  }, [from, library, src]);
  const url = src && IMAGE.test(src) ? src : loaded;
  return url ? <img className="note-image" src={url} alt={alt || ''} loading="lazy" />
    : <span className="note-image-placeholder"><ImageOff size="calc(var(--icon-sm) + 1px)" />{alt || '图片暂不可预览'}</span>;
}

let diagramOrdinal = 0;
function Mermaid({ code, scheme }: { code: string; scheme: Scheme }) {
  const [svg, setSvg] = useState('');
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const source = code.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').replace(/%%\{[\s\S]*?\}%%/g, '');
    void (async () => {
      try {
        if (source.length > 40_000) throw new Error('图表过大');
        const { default: mermaid } = await import('mermaid');
        if (!active) return;
        mermaid.initialize({
          startOnLoad: false, securityLevel: 'strict', theme: scheme === 'dark' ? 'dark' : 'neutral',
          htmlLabels: false, maxTextSize: 40_000, maxEdges: 300, suppressErrorRendering: true,
        });
        const result = await mermaid.render('note-diagram-' + (++diagramOrdinal), source);
        if (active) setSvg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(result.svg));
      } catch { if (active) setError(true); }
    })();
    return () => { active = false; };
  }, [code, scheme]);
  return svg ? <div className="note-diagram"><img src={svg} alt="Mermaid 图表" /></div>
    : error ? <details className="note-code"><summary>Mermaid 图表无法渲染，查看源码</summary><pre>{code}</pre></details>
      : <div className="note-rendering">正在渲染图表…</div>;
}

function CodeBox({ language, children }: { language: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  function copy() {
    const input = document.createElement('textarea');
    input.value = textOf(children);
    input.className = 'clipboard-helper';
    document.body.append(input);
    input.select();
    const success = document.execCommand('copy');
    input.remove();
    if (success) setCopied(true);
  }
  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1_500);
    return () => window.clearTimeout(id);
  }, [copied]);
  return <div className="note-code" data-lang={language || undefined}>
    <div className="note-code-tools">
      {language && <span className="note-code-lang">{language}</span>}
      <button type="button" onClick={copy} aria-label={copied ? '已复制' : '复制代码'} title={copied ? '已复制' : '复制代码'}>
        {copied ? <Check size="calc(var(--icon-xs) + 1px)" /> : <Copy size="calc(var(--icon-xs) + 1px)" />}
      </button>
    </div>
    <pre>{children}</pre>
  </div>;
}

function markdownComponents({ from, library, scheme, onLink }: Pick<ReaderProps, 'from' | 'library' | 'scheme' | 'onLink'>): Components {
  return {
    a({ href, children }) {
      return <a href={href} onClick={event => { event.preventDefault(); if (href) onLink(href); }}>{children}</a>;
    },
    img({ src, alt }) {
      return <LocalImage key={src} src={src} alt={alt} library={library} from={from} />;
    },
    table({ children, node: _node, ...props }) {
      return <div className="note-table"><table {...props}>{children}</table></div>;
    },
    code({ className, children, node: _node, ...props }) {
      if (className?.includes('language-math')) {
        const block = className.includes('math-display');
        return <span className={block ? 'math-block' : 'math-inline'}
          dangerouslySetInnerHTML={{ __html: katex.renderToString(textOf(children), { ...MATH_SCOPE, displayMode: block }) }} />;
      }
      return <code className={className} {...props}>{children}</code>;
    },
    pre({ children, node }) {
      const code = node?.children.find(child => child.type === 'element' && child.tagName === 'code');
      const language = code?.type === 'element'
        ? String(code.properties.className ?? '').match(/language-([\w+-]+)/)?.[1] ?? ''
        : '';
      if (language === 'mermaid') {
        const text = textOf(children);
        return <Mermaid key={text + scheme} code={text} scheme={scheme} />;
      }
      if (language === 'math') return <div className="note-math">{children}</div>;
      return <CodeBox language={language}>{children}</CodeBox>;
    },
  };
}

type ReaderProps = {
  from: string;
  text: string;
  scheme: Scheme;
  library: string;
  onLink: (href: string) => void;
  onHeadings: (headings: Heading[]) => void;
};

export function MarkdownReader({ from, text, scheme, library, onLink, onHeadings }: ReaderProps) {
  const ref = useRef<HTMLElement>(null);
  const { body, properties, tags } = useMemo(() => fields(text), [text]);
  const stats = useMemo(() => readingStats(body), [body]);
  const category = useMemo(() => {
    const parts = from.split('/').slice(0, -1);
    return parts.length ? parts.join(' / ') : '';
  }, [from]);
  const components = useMemo(() => markdownComponents({ from, library, scheme, onLink }), [from, library, scheme, onLink]);
  useEffect(() => {
    const used = new Set<string>();
    const headings = [...ref.current!.querySelectorAll<HTMLHeadingElement>('h1,h2,h3,h4,h5,h6')].map((element, index) => {
      const title = element.textContent?.trim() || '小节';
      const stem = title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-') || 'heading';
      const id = used.has(stem) ? stem + '-' + (index + 1) : stem;
      used.add(id);
      element.id = id;
      return { id, text: title, level: Number(element.tagName[1]) };
    });
    onHeadings(headings);
  }, [body, onHeadings]);
  return <article className="markdown-note" ref={ref}>
    {(category || stats.total > 0 || tags.length > 0) && <div className="note-meta-bar">
      {category && <span className="note-meta-category">{category}</span>}
      {stats.total > 0 && <span className="note-meta-stat"><Clock size="var(--icon-xs)" aria-hidden="true" />约 {stats.minutes} 分钟 · {stats.total} 字</span>}
      {tags.length > 0 && <div className="note-meta-tags">
        {tags.slice(0, 5).map(tag => <span key={tag} className="note-meta-tag">#{tag}</span>)}
      </div>}
    </div>}
    {properties.length > 0 && <details className="note-properties">
      <summary><Braces size="calc(var(--icon-xs) + 1px)" /> <span>笔记属性</span><span className="properties-count">{properties.length}</span></summary>
      <dl>{properties.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
    </details>}
    <Markdown skipHtml remarkPlugins={[remarkGfm, remarkMath, noteSyntax]}
      rehypePlugins={[[rehypeHighlight, { plainText: ['mermaid', 'math'] }]]}
      urlTransform={value => value.startsWith('notes-wiki:') || IMAGE.test(value) ? value : defaultUrlTransform(value)}
      components={components}>{body}</Markdown>
  </article>;
}

const SANDBOX_PREVIEW_URL = 'pi-ext://sandbox/preview.html';

export function HtmlReader({ text, from, library, scheme, themeKey, interactive = true }: Pick<ReaderProps, 'text' | 'from' | 'library' | 'scheme'> & { themeKey: string; interactive?: boolean }) {
  const [rendered, setRendered] = useState<{ html: string; seq: number; interactive: boolean } | null>(null);
  const [error, setError] = useState('');
  const frameRef = useRef<HTMLIFrameElement>(null);
  const seqRef = useRef(0);
  const renderInteractive = rendered ? rendered.interactive : interactive;
  const useSandboxFrame = renderInteractive && typeof window !== 'undefined' && window.location.protocol === 'pi-ext:';

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      const colors = previewColor(document.querySelector('.knowledge-app') ?? document.documentElement, scheme);
      void htmlPreview(text, from, library, colors, { interactive }).then(result => {
        if (!active) return;
        seqRef.current += 1;
        setRendered({ html: result.html, seq: seqRef.current, interactive });
        setError('');
      }).catch(reason => { if (active) setError(message(reason)); });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [text, from, library, scheme, themeKey, interactive]);

  useEffect(() => {
    if (!useSandboxFrame || !rendered) return;
    const postHtml = () => {
      frameRef.current?.contentWindow?.postMessage({ type: 'pi-sandbox:render', html: rendered.html }, '*');
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      if (event.data && typeof event.data === 'object' && event.data.type === 'pi-sandbox:ready') {
        postHtml();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [useSandboxFrame, rendered]);

  if (error) return <div className="error-strip" role="alert">{error}</div>;
  if (!rendered) return <div className="note-rendering">正在排版 HTML…</div>;

  if (useSandboxFrame) {
    return (
      <iframe
        key={`sandbox-${rendered.seq}`}
        ref={frameRef}
        className="html-note"
        title="HTML 交互预览"
        sandbox="allow-scripts allow-downloads"
        src={SANDBOX_PREVIEW_URL}
        referrerPolicy="no-referrer"
        onLoad={() => {
          frameRef.current?.contentWindow?.postMessage({ type: 'pi-sandbox:render', html: rendered.html }, '*');
        }}
      />
    );
  }

  return (
    <iframe
      key={`static-${rendered.seq}`}
      className="html-note"
      title={renderInteractive ? 'HTML 交互预览' : 'HTML 静态预览'}
      sandbox={renderInteractive ? 'allow-scripts allow-downloads' : ''}
      srcDoc={rendered.html}
      referrerPolicy="no-referrer"
    />
  );
}

export function AttachmentReader({ entry, library, open }: { entry: Entry; library: string; open: () => void }) {
  return (
    <Suspense fallback={<div className="note-rendering">正在加载预览引擎…</div>}>
      <DocumentViewer entry={entry} library={library} open={open} />
    </Suspense>
  );
}
