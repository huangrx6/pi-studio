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
