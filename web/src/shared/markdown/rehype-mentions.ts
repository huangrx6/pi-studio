import type { Element, ElementContent, Root, RootContent } from 'hast';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasProtectedParent(ancestors: Element[]): boolean {
  return ancestors.some(
    (node) => node.type === 'element' && (
      node.tagName === 'pre'
      || node.tagName === 'code'
      || node.tagName === 'a'
    ),
  );
}

function splitMentions(value: string, pattern: RegExp): ElementContent[] {
  if (!value.includes('@')) return [{ type: 'text', value }];
  const segments = value.split(pattern);
  if (segments.length <= 1) return [{ type: 'text', value }];
  const parts: ElementContent[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const part = segments[i];
    if (!part) continue;
    if (i % 2 === 1) {
      parts.push({
        type: 'element',
        tagName: 'span',
        properties: { className: ['tr-inline-mention'] },
        children: [{ type: 'text', value: part }],
      });
    } else {
      parts.push({ type: 'text', value: part });
    }
  }
  return parts;
}

function transform(node: Root | Element, ancestors: Element[], pattern: RegExp) {
  if (!Array.isArray(node.children)) return;
  const next: RootContent[] = [];
  for (const child of node.children) {
    if (child.type === 'text') {
      next.push(...(hasProtectedParent(ancestors) ? [child] : splitMentions(child.value, pattern)));
      continue;
    }
    if (child.type === 'element') {
      transform(child, [...ancestors, child], pattern);
    }
    next.push(child);
  }
  if (node.type === 'root') node.children = next;
  else node.children = next.filter((child) => child.type !== 'doctype');
}

/**
 * Rehype plugin: highlight known `@BotName` / `@all` / `@所有人` mentions in rendered Markdown prose.
 * Leaves code blocks, inline code, and links untouched.
 */
export function createRehypeMentions(names: readonly string[]) {
  const ordered = [...new Set([...names, 'all', '所有人'].map((n) => n.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  if (!ordered.length) {
    return () => () => {};
  }
  const alternatives = ordered.map((name) => {
    const escaped = escapeRegExp(name);
    return /[A-Za-z0-9_-]$/.test(name) ? `${escaped}(?![A-Za-z0-9_-])` : escaped;
  });
  const pattern = new RegExp(`(?<![\\w.-])(@(?:${alternatives.join('|')}))`, 'gi');
  return () => (tree: Root) => {
    tree.children = tree.children || [];
    transform(tree, [], pattern);
  };
}
