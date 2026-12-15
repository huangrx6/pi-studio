import { createContext, useContext } from 'react';
import type { ReadingProps } from '../OpenUIReading';

export type BoardKitActions = Omit<ReadingProps, 'scene'> & { scene?: ReadingProps['scene'] };

export const BoardKitContext = createContext<BoardKitActions>({});

export function useBoardKit() {
  return useContext(BoardKitContext);
}

export type Cell = string | number;
export type Row = Cell[];
export type Rows = Row[];

export const CAT_FILLS = [
  'var(--cat-1-soft)',
  'var(--cat-2-soft)',
  'var(--cat-3-soft)',
  'var(--cat-4-soft)',
  'var(--cat-5-soft)',
  'var(--cat-6-soft)',
] as const;

export const CAT_INKS = [
  'var(--cat-1)',
  'var(--cat-2)',
  'var(--cat-3)',
  'var(--cat-4)',
  'var(--cat-5)',
  'var(--cat-6)',
] as const;

export function roundedPath(x: number, y: number, w: number, h: number, r: number): string {
  const rad = Math.min(r, w / 2, h / 2);
  return `M${x + rad} ${y}H${x + w - rad}Q${x + w} ${y} ${x + w} ${y + rad}V${y + h - rad}Q${x + w} ${y + h} ${x + w - rad} ${y + h}H${x + rad}Q${x} ${y + h} ${x} ${y + h - rad}V${y + rad}Q${x} ${y} ${x + rad} ${y}Z`;
}
