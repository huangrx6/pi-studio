import type { localDrawing } from './board-local.ts';
import type { BoardCanvasScene, CanvasElement } from './board-v2.ts';

type Blocks = ReturnType<typeof localDrawing>['blocks'];
const compact = (text: string, limit: number) => {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
};

// A local outline while we wait for the first drawing directive, or for
// text-only turns. Never issue a model request or persist this as a render.
export function outlineScene(blocks: Blocks): BoardCanvasScene | undefined {
  const topics: { id: string; label: string; detail?: string }[] = [];
  const hasHeadings = blocks.some(b => b.kind === 'heading');
  for (const block of blocks) {
    const text = block.kind === 'table' ? block.columns.join(' · ') : block.text;
    if (!text.trim()) continue;
    if (hasHeadings && block.kind !== 'heading') {
      const last = topics.at(-1);
      if (last && !last.detail) last.detail = compact(text, 46);
      continue;
    }
    const [lead, ...rest] = text.split(/[：。！？\n]|:\s+/);
    const label = compact(lead || text, 24);
    const detail = compact(rest.join(' '), 46);
    if (label && !topics.some(t => t.label === label)) topics.push({ id: block.id, label, detail });
  }
  if (!topics.length) return;
  // Preserve document order. No inferred edges or dependencies.
  const count = Math.min(12, topics.length);
  const cols = count > 1 ? 2 : 1;
  const rows = Math.ceil(count / cols);
  const height = Math.max(320, rows * 158 + 30);
  const top = (height - rows * 158 + 26) / 2;
  const elements: CanvasElement[] = topics.slice(0, count).map(({ id, label, detail }, i) => {
    const alone = count % 2 && i === count - 1;
    return {
      kind: 'box', id, label, detail, shape: 'rounded', tone: i % 2 ? 'teal' : 'accent',
      icon: 'layers', x: alone ? .13 : .024 + (i % 2) * .488,
      y: (top + Math.floor(i / cols) * 158) / height, w: alone ? .74 : .464, h: 132 / height,
    };
  });
  return { version: 2, kind: 'canvas', alt: '回答提纲', canvasSize: [960, height], elements };
}
