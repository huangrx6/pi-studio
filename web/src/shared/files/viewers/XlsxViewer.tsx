import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Search, WrapText, X } from 'lucide-react';
import WorkbookWorker from './xlsx.worker?worker';
import { MAX_DISPLAY_COLS, MAX_DISPLAY_ROWS, type SheetModel, type WorkbookResult } from './xlsx-model';
import type { FilePreviewResult } from '../../../types/file-preview-types';
import { LoadingState } from '../../ui/LoadingState';
import { ArchivePreview } from '../ArchivePreview';
import { dataUrlToArrayBuffer } from './viewer-bytes';
import '../../styles/file-viewers.css';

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

export function XlsxViewer({ file }: { file: FilePreviewResult }) {
  const [sheets, setSheets] = useState<SheetModel[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [wrapCells, setWrapCells] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSheets([]);
    if (!file.dataUrl) {
      setLoading(false);
      setError('缺少工作簿二进制内容');
      return;
    }
    setLoading(true);
    setError(null);
    setActiveIndex(0);
    setQuery('');

    // One worker per preview so closing the tab also cancels an expensive parse.
    let worker: Worker | undefined;
    const finish = (result: WorkbookResult) => {
      worker?.terminate();
      if ('error' in result) setError(result.error);
      else setSheets(result.sheets);
      setLoading(false);
    };
    try {
      const bytes = dataUrlToArrayBuffer(file.dataUrl);
      worker = new WorkbookWorker();
      worker.onmessage = ({ data }: MessageEvent<WorkbookResult>) => finish(data);
      worker.onerror = worker.onmessageerror = () => finish({ error: 'Excel 工作簿解析失败' });
      worker.postMessage(bytes, [bytes]);
    } catch (err) {
      finish({ error: err instanceof Error ? err.message : 'Excel 工作簿解析失败' });
    }
    return () => worker?.terminate();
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
