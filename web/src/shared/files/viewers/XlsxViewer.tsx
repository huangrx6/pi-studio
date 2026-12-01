import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Search, WrapText, X } from 'lucide-react';
import ExcelJS from 'exceljs';
import type { FilePreviewResult } from '../../../types/file-preview-types';
import { LoadingState } from '../../ui/LoadingState';
import { ArchivePreview } from '../ArchivePreview';
import { dataUrlToArrayBuffer } from './viewer-bytes';
import '../../styles/file-viewers.css';

const MAX_DISPLAY_ROWS = 800;
const MAX_DISPLAY_COLS = 50;

type CellModel = {
  text: string;
  numeric: boolean;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  italic?: boolean;
  rowSpan?: number;
  colSpan?: number;
  hidden?: boolean;
};

type SheetModel = {
  name: string;
  totalRows: number;
  totalCols: number;
  colWidths: number[];
  rows: { rowNumber: number; cells: CellModel[] }[];
  clippedRows: boolean;
  clippedCols: boolean;
};

function columnLetter(index: number): string {
  let num = index + 1;
  let result = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    num = Math.floor((num - 1) / 26);
  }
  return result;
}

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

export function XlsxViewer({ file }: { file: FilePreviewResult }) {
  const [sheets, setSheets] = useState<SheetModel[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [wrapCells, setWrapCells] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file.dataUrl) {
      setLoading(false);
      setError('缺少工作簿二进制内容');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setActiveIndex(0);
    setQuery('');

    void (async () => {
      try {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(dataUrlToArrayBuffer(file.dataUrl!));
        if (cancelled) return;
        const parsed = workbook.worksheets.map(extractSheetModel);
        setSheets(parsed);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : 'Excel 工作簿解析失败');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [file.dataUrl]);

  const activeSheet = sheets[activeIndex] ?? sheets[0] ?? null;
  const trimmedQuery = query.trim().toLocaleLowerCase();

  const visibleRows = useMemo(() => {
    if (!activeSheet) return [];
    if (!trimmedQuery) return activeSheet.rows;
    return activeSheet.rows.filter((row) =>
      row.cells.some((cell) => !cell.hidden && cell.text.toLocaleLowerCase().includes(trimmedQuery)),
    );
  }, [activeSheet, trimmedQuery]);

  if (loading) {
    return <LoadingState variant="panel">正在解析 Excel 工作簿…</LoadingState>;
  }

  if (error) {
    if (file.archive) {
      return (
        <div className="fv-shell">
          <div className="file-preview-inline-note is-warning">
            <AlertTriangle size={14} />工作簿完整渲染失败（{error}），已回退为基础表格预览。
          </div>
          <ArchivePreview data={file.archive} />
        </div>
      );
    }
    return (
      <div className="file-preview-empty-inline">
        <AlertTriangle />
        <strong>无法内嵌渲染此电子表格</strong>
        <span>{error}</span>
      </div>
    );
  }

  if (!activeSheet) {
    return (
      <div className="file-preview-empty-inline">
        <strong>此工作簿没有可显示的工作表</strong>
      </div>
    );
  }

  const colCount = activeSheet.colWidths.length;

  return (
    <div className="fv-shell">
      <div className="fv-bar" role="toolbar" aria-label="电子表格预览控制">
        <div className="fv-bar-group">
          <div className="fv-bar-search">
            <Search aria-hidden="true" />
            <input
              type="text"
              value={query}
              placeholder="筛选当前工作表行…"
              aria-label="筛选当前工作表"
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                className="fv-bar-search-clear"
                aria-label="清空筛选"
                onClick={() => setQuery('')}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <span className="fv-bar-pill">
            {trimmedQuery ? `匹配 ${visibleRows.length} / ${activeSheet.rows.length} 行` : `${activeSheet.totalRows} 行 · ${activeSheet.totalCols} 列`}
          </span>
        </div>

        <div className="fv-bar-group">
          <button
            type="button"
            className="fv-bar-btn"
            aria-pressed={wrapCells}
            title="自动换行"
            onClick={() => setWrapCells((prev) => !prev)}
          >
            <WrapText />
            <span>自动换行</span>
          </button>
        </div>
      </div>

      <div className="fv-xlsx-scroll">
        {colCount > 0 && visibleRows.length > 0 ? (
          <table className={`fv-xlsx-table${wrapCells ? ' is-wrap' : ''}`} aria-label={`${activeSheet.name} 数据表`}>
            <thead>
              <tr>
                <th scope="col">#</th>
                {activeSheet.colWidths.map((width, index) => (
                  <th key={index} scope="col" style={{ minWidth: width }}>
                    {columnLetter(index)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.rowNumber}>
                  <th scope="row">{row.rowNumber}</th>
                  {row.cells.map((cell, colIndex) => {
                    if (cell.hidden) return null;
                    const classes = [
                      cell.align === 'center' ? 'is-center' : (cell.align === 'right' || (!cell.align && cell.numeric)) ? 'is-num' : '',
                      cell.bold ? 'is-bold' : '',
                      cell.italic ? 'is-italic' : '',
                    ].filter(Boolean).join(' ');
                    return (
                      <td
                        key={colIndex}
                        className={classes || undefined}
                        rowSpan={trimmedQuery ? undefined : cell.rowSpan}
                        colSpan={cell.colSpan}
                        title={cell.text || undefined}
                      >
                        {cell.text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="file-preview-empty-inline">
            <strong>{trimmedQuery ? '没有匹配该关键词的表格行' : '当前工作表为空'}</strong>
          </div>
        )}
      </div>

      {(activeSheet.clippedRows || activeSheet.clippedCols) && (
        <div className="fv-status-note">
          工作表较大，仅展示前 {MAX_DISPLAY_ROWS} 行 × {MAX_DISPLAY_COLS} 列；完整数据可使用系统应用打开。
        </div>
      )}

      {sheets.length > 1 && (
        <div className="fv-xlsx-sheets" role="tablist" aria-label="工作表切换">
          {sheets.map((sheet, index) => (
            <button
              key={`${index}:${sheet.name}`}
              type="button"
              role="tab"
              className="fv-xlsx-sheet-tab"
              aria-selected={index === activeIndex}
              onClick={() => { setActiveIndex(index); setQuery(''); }}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
