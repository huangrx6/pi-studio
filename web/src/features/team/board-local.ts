import type { Nodes, RootContent } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { isAbsoluteFileToken, pathToken } from '../../shared/files/file-path-links.ts';

const markdown = unified().use(remarkParse).use(remarkGfm).freeze();

type Block = { id: string; depth: number } & (
  | { kind: 'heading' | 'paragraph' | 'quote'; text: string; marker?: string }
  | { kind: 'table'; columns: string[]; rows: string[][] }
);

// Use the same Markdown grammar as the transcript. Only project visible text
// and cells. Code, raw HTML and model control blocks never become clickable.
export function localDrawing({ source }: { source: string }) {
  const blocks: Block[] = [];
  const paths = new Set<string>();

  function considerFile(token: string) {
    const path = pathToken(token)?.replace(/^\.\//, '');
    if (!path || isAbsoluteFileToken(path) || /[\\%?#\x00-\x1f]/.test(path)
        || path.split('/').some(part => !part || part === '.' || part === '..')) return;
    paths.add(path);
  }

  function inline(node: Nodes): string {
    switch (node.type) {
      case 'break': return '\n';
      case 'image': case 'imageReference': return node.alt || '';
      case 'link': considerFile(node.url); return node.children.map(inline).join('');
      case 'inlineCode': considerFile(node.value); return node.value;
      case 'text':
        node.value.split(/[\s，。、；：！？（）「」【】()[\],;]+/u).forEach(considerFile);
        return node.value;
      default: return 'children' in node ? node.children.map(inline).join('') : '';
    }
  }

  function visit(node: RootContent, depth: number, quote = false, marker?: string) {
    const id = 'source-' + node.position?.start.offset;
    switch (node.type) {
      case 'list':
        node.children.forEach((item, index) => {
          const prefix = item.checked != null ? (item.checked ? '☑' : '☐')
            : node.ordered ? (node.start ?? 1) + index + '.' : '•';
          item.children.forEach((child, i) => visit(child, depth + 1, quote, i ? undefined : prefix));
        });
        break;
      case 'blockquote':
        node.children.forEach(child => visit(child, depth + 1, true));
        break;
      case 'heading':
      case 'paragraph': {
        const text = inline(node).trim();
        if (text) blocks.push({ kind: quote ? 'quote' : node.type, id, depth, marker, text });
        break;
      }
      case 'table': {
        const [columns, ...rows] = node.children.map(row => row.children.map(inline));
        blocks.push({ kind: 'table', id, depth, columns, rows });
        break;
      }
    }
  }

  try {
    const visible = source.replace(/<(think|thinking|analysis|skill)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '');
    if (visible.trim()) markdown.parse(visible).children.forEach(node => visit(node, 0));
  } catch {
    // An excessively nested document must not take down the entire canvas.
    return { blocks: [], paths: [] };
  }
  return { blocks, paths: [...paths] };
}

// Preserve the exact Markdown inside each section. Never split a code fence,
// a nested list or a document with references spanning multiple sections.
export function answerLayout(source: string) {
  if (source.length > 64000 || !/(?:^|\n)(?:#{1,4} |\*\*|[-*+] |\d+[.)] )/.test(source)
    || /<(?:think|thinking|analysis|skill)\b/i.test(source)) return;
  let blocks: RootContent[];
  try {
    blocks = markdown.parse(source).children;
  } catch {
    return;
  }
  if (blocks.some(b => b.type === 'definition' || b.type === 'footnoteDefinition')) return;
  const panels: { title: string; body: string }[] = [];
  const last = blocks.at(-1);
  const simpleTitle = (node?: Nodes) => {
    if (node && 'children' in node && node.children.length === 1 && node.children[0].type === 'text') {
      const label = node.children[0].value.trim().replace(/[：:]$/, '');
      return label.length <= 48 ? label : '';
    }
    return '';
  };
  if (last?.type === 'list' && blocks.length <= 2 && (blocks.length === 1 || blocks[0].type === 'paragraph')) {
    for (const item of last.children) {
      const p = item.children[0];
      if (item.checked != null || item.children.length !== 1 || p.type !== 'paragraph') return;
      const first = p.children[0];
      if (first?.type !== 'strong') return;
      const title = simpleTitle(first);
      const body = source.slice(first.position!.end.offset, p.position!.end.offset).replace(/^\s*[：:]?\s*/, '');
      if (!title || !body) return;
      panels.push({ title, body });
    }
    if (panels.length >= 2 && (last.ordered ? last.start === 1 : panels.length <= 8)) {
      return { panels, sequence: last.ordered === true, intro: source.slice(0, last.position!.start.offset).trim() };
    }
    return;
  }
  const headings = blocks.filter(b => b.type === 'heading');
  const depth = [1, 2, 3, 4].find(d => headings.filter(h => h.depth === d).length >= 2);
  const starts = blocks.filter(b => depth ? b.type === 'heading' && b.depth === depth
    : b.type === 'paragraph' && b.children.length === 1 && b.children[0].type === 'strong');
  if (starts.length < 2 || starts.length > 8) return;
  if (depth && headings.some(h => h.depth < depth && h.position!.start.offset! > starts[0].position!.start.offset!)) return;
  for (const [i, block] of starts.entries()) {
    const title = simpleTitle(block.type === 'paragraph' ? block.children[0] : block);
    const body = source.slice(block.position!.end.offset, starts[i + 1]?.position!.start.offset).trim();
    if (!title || !body) return;
    panels.push({ title, body });
  }
  return { panels, sequence: false, intro: source.slice(0, starts[0].position!.start.offset).trim() };
}
