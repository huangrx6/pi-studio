import { fitCanvasText } from './board-canvas-layout.ts';
import type { CanvasElement, CanvasRect } from './board-v2.ts';

export type Block = Extract<CanvasElement, { kind: 'box' | 'zone' | 'text' | 'callout' }>;
export type Row = Block[];
export const cx = (r: CanvasRect) => r.x + r.w / 2;
export const cy = (r: CanvasRect) => r.y + r.h / 2;
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

// Infer rows before resizing anything. Equal-height peers can already overlap
// horizontally in old drawings, so their left/right edges aren't reliable.
export function rowsOf<T extends Block>(items: T[]): T[][] {
  const rows: T[][] = [];
  for (const item of [...items].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && Math.abs(cy(item) - cy(row[0])) < Math.min(item.h, row[0].h) * .55) row.push(item);
    else rows.push([item]);
  }
  return rows.map(row => row.sort((a, b) => cx(a) - cx(b)));
}

export function cardHeight(card: Block, width: number) {
  const lines = (text: string, w: number, size: number) => fitCanvasText(text, w, 4096, size).lines.length;
  if (card.kind === 'text') {
    const size = { sm: 18, md: 23, lg: 34 }[card.size || 'md'];
    return Math.ceil(lines(card.text, width, size) * size * 1.2) + 6;
  }
  if (card.kind === 'callout') return Math.max(52, lines(card.text, width - 38, 18) * 26 + 12);
  if (card.kind === 'zone') return 0;
  const inner = width * (card.shape === 'diamond' ? .64 : card.shape === 'pill' && !card.detail ? .8 : .88) - (card.icon ? 44 : 0);
  const title = card.emphasis ? 21 : 19;
  const titleH = lines(card.label, inner, title) * title * 1.2;
  const lip = card.shape === 'cylinder' ? 51 : 0;
  const ratio = card.shape === 'diamond' ? .55 : .82;
  if (!card.detail) return lip + Math.max(58, titleH / ratio + 16);
  // Box uses 82% of its height for copy, split 44:56 between title and detail.
  const detailH = lines(card.detail, inner, 16) * 19;
  return lip + Math.max(80, Math.ceil(Math.max(titleH / .44, detailH / .56) / ratio) + 12);
}
