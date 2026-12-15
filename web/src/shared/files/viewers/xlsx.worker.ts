import ExcelJS from 'exceljs';
import { MAX_DISPLAY_COLS, MAX_DISPLAY_ROWS, type SheetModel, type CellModel, type WorkbookResult } from './xlsx-model';

function parseCellRef(ref: string): { row: number; col: number } | null {
  const match = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!match) return null;
  let col = 0;
  for (const ch of match[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(match[2]), col };
}

function formatCellValue(value: ExcelJS.CellValue): { text: string; numeric: boolean } {
  if (value === null || value === undefined) return { text: '', numeric: false };
  if (typeof value === 'number') {
    return { text: Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6))), numeric: true };
  }
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE', numeric: false };
  if (typeof value === 'string') return { text: value, numeric: false };
  if (value instanceof Date) {
    const iso = value.toISOString();
    return { text: iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' '), numeric: false };
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return { text: value.richText.map((part) => part.text || '').join(''), numeric: false };
    }
    if ('result' in value && value.result !== undefined) {
      return formatCellValue(value.result as ExcelJS.CellValue);
    }
    if ('formula' in value && value.formula) {
      return { text: `=${value.formula}`, numeric: false };
    }
    if ('text' in value && typeof value.text === 'string') {
      return { text: value.text, numeric: false };
    }
    if ('error' in value && typeof value.error === 'string') {
      return { text: value.error, numeric: false };
    }
  }
  return { text: String(value), numeric: false };
}

function extractSheetModel(worksheet: ExcelJS.Worksheet): SheetModel {
  const totalRows = worksheet.actualRowCount || worksheet.rowCount || 0;
  const totalCols = worksheet.actualColumnCount || worksheet.columnCount || 0;
  const displayRows = Math.min(worksheet.rowCount || 0, MAX_DISPLAY_ROWS);
  const displayCols = Math.min(Math.max(worksheet.columnCount || 0, totalCols), MAX_DISPLAY_COLS);

  // Build merge map
  const mergeSpans = new Map<string, { rowSpan: number; colSpan: number }>();
  const hiddenCells = new Set<string>();
  const merges = (worksheet.model as { merges?: string[] } | undefined)?.merges ?? [];
  for (const range of merges) {
    const [startRef, endRef] = range.split(':');
    if (!startRef || !endRef) continue;
    const start = parseCellRef(startRef);
    const end = parseCellRef(endRef);
    if (!start || !end) continue;
    const rowSpan = Math.min(end.row, displayRows) - start.row + 1;
    const colSpan = Math.min(end.col, displayCols) - start.col + 1;
    if (rowSpan < 1 || colSpan < 1) continue;
    mergeSpans.set(`${start.row}:${start.col}`, { rowSpan, colSpan });
    for (let r = start.row; r <= Math.min(end.row, displayRows); r += 1) {
      for (let c = start.col; c <= Math.min(end.col, displayCols); c += 1) {
        if (r === start.row && c === start.col) continue;
        hiddenCells.add(`${r}:${c}`);
      }
    }
  }

  const colWidths = Array.from({ length: displayCols }, (_, index) => {
    const raw = worksheet.getColumn(index + 1)?.width;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return Math.min(340, Math.max(64, Math.round(raw * 8 + 18)));
    }
    return 112;
  });

  const rows: SheetModel['rows'] = [];
  for (let r = 1; r <= displayRows; r += 1) {
    const row = worksheet.getRow(r);
    const cells: CellModel[] = [];
    let rowHasContent = false;
    for (let c = 1; c <= displayCols; c += 1) {
      const key = `${r}:${c}`;
      if (hiddenCells.has(key)) {
        cells.push({ text: '', numeric: false, hidden: true });
        continue;
      }
      const cell = row.getCell(c);
      const formatted = formatCellValue(cell.value);
      if (formatted.text) rowHasContent = true;
      const span = mergeSpans.get(key);
      const horizontal = cell.alignment?.horizontal;
      const align = horizontal === 'center' || horizontal === 'right' || horizontal === 'left'
        ? horizontal
        : undefined;
      cells.push({
        text: formatted.text,
        numeric: formatted.numeric,
        align,
        bold: Boolean(cell.font?.bold),
        italic: Boolean(cell.font?.italic),
        ...(span && span.rowSpan > 1 ? { rowSpan: span.rowSpan } : {}),
        ...(span && span.colSpan > 1 ? { colSpan: span.colSpan } : {}),
      });
    }
    if (rowHasContent || r <= 12) {
      rows.push({ rowNumber: r, cells });
    }
  }

  return {
    name: worksheet.name || '工作表',
    totalRows,
    totalCols,
    colWidths,
    rows,
    clippedRows: (worksheet.rowCount || 0) > MAX_DISPLAY_ROWS,
    clippedCols: Math.max(worksheet.columnCount || 0, totalCols) > MAX_DISPLAY_COLS,
  };
}

self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(data);
    self.postMessage({ sheets: workbook.worksheets.map(extractSheetModel) } satisfies WorkbookResult);
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : 'Excel 工作簿解析失败' } satisfies WorkbookResult);
  }
};
