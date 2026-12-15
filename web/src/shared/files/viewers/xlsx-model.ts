export const MAX_DISPLAY_ROWS = 800;
export const MAX_DISPLAY_COLS = 50;

export type CellModel = {
  text: string;
  numeric: boolean;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  italic?: boolean;
  rowSpan?: number;
  colSpan?: number;
  hidden?: boolean;
};

export type SheetModel = {
  name: string;
  totalRows: number;
  totalCols: number;
  colWidths: number[];
  rows: { rowNumber: number; cells: CellModel[] }[];
  clippedRows: boolean;
  clippedCols: boolean;
};

export type WorkbookResult = { sheets: SheetModel[] } | { error: string };
