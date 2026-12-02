import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ExternalLink, FileSpreadsheet, FileText, FileType2, Image as ImageIcon,
  Presentation, Search, WrapText, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import { message, request, type AttachmentData, type Entry } from './bridge';

const MAX_DISPLAY_ROWS = 800;
const MAX_DISPLAY_COLS = 50;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const raw = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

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

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= MAX_DISPLAY_ROWS) break;
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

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
  rows: { rowNumber: number; cells: CellModel[] }[];
  clippedRows: boolean;
  clippedCols: boolean;
};

function parseCellRef(ref: string): { row: number; col: number } | null {
  const match = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!match) return null;
  let col = 0;
  for (const ch of match[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(match[2]), col };
}

function formatExcelValue(value: unknown): { text: string; numeric: boolean } {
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
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return { text: obj.richText.map((p: { text?: string }) => p.text || '').join(''), numeric: false };
    }
    if (obj.result !== undefined) return formatExcelValue(obj.result);
    if (typeof obj.formula === 'string') return { text: `=${obj.formula}`, numeric: false };
    if (typeof obj.text === 'string') return { text: obj.text, numeric: false };
    if (typeof obj.error === 'string') return { text: obj.error, numeric: false };
  }
  return { text: String(value), numeric: false };
}

function PdfDocumentView({ dataUrl }: { dataUrl: string }) {
  const [scale, setScale] = useState(1.2);
  const [pages, setPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: { destroy: () => Promise<void> } | null = null;
    setLoading(true);
    setErr('');

    async function render() {
      const [{ GlobalWorkerOptions, getDocument }, workerMod] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      ]);
      GlobalWorkerOptions.workerSrc = workerMod.default;
      const base = (sub: string) => {
        try { return new URL(`./pdfjs/${sub}/`, window.location.href).href; }
        catch { return `./pdfjs/${sub}/`; }
      };
      const bytes = dataUrlToUint8Array(dataUrl);
      const task = getDocument({
        data: bytes,
        cMapUrl: base('cmaps'),
        cMapPacked: true,
        standardFontDataUrl: base('standard_fonts'),
      });
      loadingTask = task;
      const doc = await task.promise;
      if (cancelled) { await task.destroy(); return; }
      setPages(doc.numPages);
      setLoading(false);

      const host = containerRef.current;
      if (!host) return;
      host.innerHTML = '';
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const maxPages = Math.min(doc.numPages, 80);

      for (let num = 1; num <= maxPages; num += 1) {
        if (cancelled) return;
        const page = await doc.getPage(num);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const wrap = document.createElement('div');
        wrap.className = 'notes-pdf-page';
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const ctx = canvas.getContext('2d');
        wrap.appendChild(canvas);
        const badge = document.createElement('span');
        badge.className = 'notes-pdf-page-num';
        badge.textContent = `${num} / ${doc.numPages}`;
        wrap.appendChild(badge);
        host.appendChild(wrap);
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          await page.render({ canvasContext: ctx, viewport, canvas }).promise;
        }
      }
    }

    void render().catch((cause) => {
      if (!cancelled) {
        setErr(message(cause));
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
      void loadingTask?.destroy().catch(() => {});
    };
  }, [dataUrl, scale]);

  return (
    <div className="doc-viewer-body">
      <div className="doc-subbar">
        <span>{pages > 0 ? `共 ${pages} 页${pages > 80 ? '（预览前 80 页）' : ''}` : 'PDF 文档'}</span>
        <div className="doc-zoom">
          <button type="button" onClick={() => setScale(s => Math.max(0.6, +(s - 0.2).toFixed(2)))} aria-label="缩小"><ZoomOut size={14} /></button>
          <span>{Math.round(scale * 100)}%</span>
          <button type="button" onClick={() => setScale(s => Math.min(2.6, +(s + 0.2).toFixed(2)))} aria-label="放大"><ZoomIn size={14} /></button>
          <button type="button" onClick={() => setScale(1.2)}>重置</button>
        </div>
      </div>
      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>PDF 解析失败：{err}</span></div>}
      {loading && <div className="note-rendering">正在渲染 PDF 页面…</div>}
      <div className="notes-pdf-scroll" ref={containerRef} />
    </div>
  );
}

function SpreadsheetDocumentView({ attachment }: { attachment: AttachmentData }) {
  const [sheets, setSheets] = useState<SheetModel[]>([]);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState('');
  const [wrap, setWrap] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr('');
    setActive(0);

    async function load() {
      if (attachment.ext === '.csv' && typeof attachment.text === 'string') {
        const rawRows = parseCsvRows(attachment.text);
        const totalCols = rawRows.reduce((m, r) => Math.max(m, r.length), 0);
        const cols = Math.min(totalCols, MAX_DISPLAY_COLS);
        const rows = rawRows.map((cells, idx) => ({
          rowNumber: idx + 1,
          cells: Array.from({ length: cols }, (_, c) => {
            const text = cells[c] ?? '';
            const numeric = text !== '' && !Number.isNaN(Number(text));
            return { text, numeric, bold: idx === 0 };
          }),
        }));
        if (!cancelled) {
          setSheets([{
            name: attachment.name.replace(/\.csv$/i, ''),
            totalRows: rawRows.length,
            totalCols,
            rows,
            clippedRows: rawRows.length >= MAX_DISPLAY_ROWS,
            clippedCols: totalCols > MAX_DISPLAY_COLS,
          }]);
          setLoading(false);
        }
        return;
      }

      if (attachment.ext === '.xls') {
        if (!cancelled) {
          setErr('旧版二进制 .xls 格式暂不支持内置解析，请点击右上角「用系统应用打开」查看，或另存为 .xlsx。');
          setLoading(false);
        }
        return;
      }

      const ExcelMod = await import('exceljs');
      const ExcelJS = ExcelMod.default ?? ExcelMod;
      const workbook = new ExcelJS.Workbook();
      const bytes = dataUrlToUint8Array(attachment.dataUrl || '');
      await workbook.xlsx.load(bytes.buffer as ArrayBuffer);
      const parsed: SheetModel[] = workbook.worksheets.map((ws) => {
        const totalRows = ws.actualRowCount || ws.rowCount || 0;
        const totalCols = ws.actualColumnCount || ws.columnCount || 0;
        const displayRows = Math.min(ws.rowCount || 0, MAX_DISPLAY_ROWS);
        const displayCols = Math.min(Math.max(ws.columnCount || 0, totalCols), MAX_DISPLAY_COLS);
        const mergeMaster = new Map<string, { rowSpan: number; colSpan: number }>();
        const mergeCovered = new Set<string>();
        const merges = (ws.model as { merges?: string[] })?.merges || [];
        for (const range of merges) {
          const [sRef, eRef] = range.split(':');
          if (!sRef || !eRef) continue;
          const s = parseCellRef(sRef);
          const e = parseCellRef(eRef);
          if (!s || !e) continue;
          mergeMaster.set(`${s.row}:${s.col}`, { rowSpan: e.row - s.row + 1, colSpan: e.col - s.col + 1 });
          for (let r = s.row; r <= e.row; r += 1) {
            for (let c = s.col; c <= e.col; c += 1) {
              if (r !== s.row || c !== s.col) mergeCovered.add(`${r}:${c}`);
            }
          }
        }
        const rows: { rowNumber: number; cells: CellModel[] }[] = [];
        for (let r = 1; r <= displayRows; r += 1) {
          const row = ws.getRow(r);
          const cells: CellModel[] = [];
          for (let c = 1; c <= displayCols; c += 1) {
            const key = `${r}:${c}`;
            if (mergeCovered.has(key)) { cells.push({ text: '', numeric: false, hidden: true }); continue; }
            const cell = row.getCell(c);
            const { text, numeric } = formatExcelValue(cell.value);
            const align = cell.alignment?.horizontal === 'center' || cell.alignment?.horizontal === 'right' || cell.alignment?.horizontal === 'left'
              ? cell.alignment.horizontal : undefined;
            const span = mergeMaster.get(key);
            cells.push({
              text, numeric, align,
              bold: Boolean(cell.font?.bold),
              italic: Boolean(cell.font?.italic),
              rowSpan: span?.rowSpan,
              colSpan: span?.colSpan,
            });
          }
          rows.push({ rowNumber: r, cells });
        }
        return {
          name: ws.name || 'Sheet',
          totalRows,
          totalCols,
          rows,
          clippedRows: (ws.rowCount || 0) > MAX_DISPLAY_ROWS,
          clippedCols: totalCols > MAX_DISPLAY_COLS,
        };
      });
      if (!cancelled) {
        setSheets(parsed);
        setLoading(false);
      }
    }

    void load().catch((cause) => {
      if (!cancelled) {
        setErr(message(cause));
        setLoading(false);
      }
    });
    return () => { cancelled = true; };
  }, [attachment]);

  const current = sheets[active];
  const filteredRows = useMemo(() => {
    if (!current) return [];
    const needle = query.trim().toLowerCase();
    if (!needle) return current.rows;
    return current.rows.filter(r => r.cells.some(c => c.text.toLowerCase().includes(needle)));
  }, [current, query]);

  return (
    <div className="doc-viewer-body">
      <div className="doc-subbar">
        <div className="doc-sheet-tabs" role="tablist">
          {sheets.map((sheet, idx) => (
            <button key={sheet.name + idx} type="button" role="tab" aria-selected={idx === active}
              className={idx === active ? 'is-active' : ''} onClick={() => setActive(idx)}>
              {sheet.name}
            </button>
          ))}
        </div>
        <div className="doc-sheet-controls">
          <label className="doc-sheet-search">
            <Search size={13} aria-hidden="true" />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="筛选行…" />
            {query && <button type="button" aria-label="清除" onClick={() => setQuery('')}><X size={12} /></button>}
          </label>
          <button type="button" className={wrap ? 'is-active' : ''} onClick={() => setWrap(v => !v)} title="自动换行">
            <WrapText size={14} />
          </button>
          {current && <span className="doc-sheet-meta">{current.totalRows} 行 × {current.totalCols} 列</span>}
        </div>
      </div>
      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>{err}</span></div>}
      {loading && <div className="note-rendering">正在解析表格数据…</div>}
      {current && !loading && !err && (
        <div className={`notes-sheet-scroll${wrap ? ' is-wrap' : ''}`}>
          <table className="notes-sheet-table">
            <thead>
              <tr>
                <th className="row-num">#</th>
                {Array.from({ length: Math.min(current.totalCols, MAX_DISPLAY_COLS) }, (_, idx) => (
                  <th key={idx}>{columnLetter(idx)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRows.map(row => (
                <tr key={row.rowNumber}>
                  <td className="row-num">{row.rowNumber}</td>
                  {row.cells.map((cell, idx) => cell.hidden ? null : (
                    <td
                      key={idx}
                      rowSpan={cell.rowSpan}
                      colSpan={cell.colSpan}
                      className={[
                        cell.numeric ? 'is-num' : '',
                        cell.bold ? 'is-bold' : '',
                        cell.italic ? 'is-italic' : '',
                      ].filter(Boolean).join(' ')}
                      style={cell.align ? { textAlign: cell.align } : undefined}
                    >
                      {cell.text}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {(current.clippedRows || current.clippedCols) && (
            <div className="doc-clip-note">为保持流畅，当前表格仅预览前 {MAX_DISPLAY_ROWS} 行 × {MAX_DISPLAY_COLS} 列；完整内容请用系统应用打开。</div>
          )}
        </div>
      )}
    </div>
  );
}

function DocxDocumentView({ dataUrl }: { dataUrl: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr('');
    async function render() {
      const { renderAsync } = await import('docx-preview');
      if (cancelled || !hostRef.current) return;
      hostRef.current.innerHTML = '';
      const bytes = dataUrlToUint8Array(dataUrl);
      await renderAsync(bytes.buffer as ArrayBuffer, hostRef.current, undefined, {
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        breakPages: true,
      });
      if (!cancelled) setLoading(false);
    }
    void render().catch((cause) => {
      if (!cancelled) { setErr(message(cause)); setLoading(false); }
    });
    return () => { cancelled = true; };
  }, [dataUrl]);

  return (
    <div className="doc-viewer-body">
      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>Word 解析失败：{err}</span></div>}
      {loading && <div className="note-rendering">正在渲染 Word 文档…</div>}
      <div className="notes-docx-scroll"><div className="notes-docx-host" ref={hostRef} /></div>
    </div>
  );
}

function PptxDocumentView({ dataUrl }: { dataUrl: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr('');
    async function render() {
      const { init } = await import('pptx-preview');
      if (cancelled || !hostRef.current) return;
      hostRef.current.innerHTML = '';
      const previewer = init(hostRef.current, { width: 920, height: 520 });
      const bytes = dataUrlToUint8Array(dataUrl);
      await previewer.preview(bytes.buffer as ArrayBuffer);
      if (!cancelled) setLoading(false);
    }
    void render().catch((cause) => {
      if (!cancelled) { setErr(message(cause)); setLoading(false); }
    });
    return () => { cancelled = true; };
  }, [dataUrl]);

  return (
    <div className="doc-viewer-body">
      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>PPTX 解析失败：{err}</span></div>}
      {loading && <div className="note-rendering">正在渲染演示文稿…</div>}
      <div className="notes-pptx-scroll"><div className="notes-pptx-host" ref={hostRef} /></div>
    </div>
  );
}

function ImageDocumentView({ dataUrl, name }: { dataUrl: string; name: string }) {
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  return (
    <div className="doc-viewer-body">
      <div className="doc-subbar">
        <span>图片预览</span>
        <div className="doc-zoom">
          <button type="button" onClick={() => setZoom(z => Math.max(0.25, +((z === 'fit' ? 1 : z) - 0.25).toFixed(2)))} aria-label="缩小"><ZoomOut size={14} /></button>
          <span>{zoom === 'fit' ? '适应' : `${Math.round(zoom * 100)}%`}</span>
          <button type="button" onClick={() => setZoom(z => Math.min(3, +((z === 'fit' ? 1 : z) + 0.25).toFixed(2)))} aria-label="放大"><ZoomIn size={14} /></button>
          <button type="button" onClick={() => setZoom('fit')}>适应</button>
        </div>
      </div>
      <div className="notes-image-scroll">
        <img
          src={dataUrl}
          alt={name}
          className={zoom === 'fit' ? 'is-fit' : ''}
          style={zoom === 'fit' ? undefined : { width: `${zoom * 100}%`, maxWidth: 'none' }}
        />
      </div>
    </div>
  );
}

const KIND_META: Record<AttachmentData['kind'], { label: string; icon: typeof FileText }> = {
  pdf: { label: 'PDF', icon: FileText },
  spreadsheet: { label: '表格', icon: FileSpreadsheet },
  docx: { label: 'Word', icon: FileType2 },
  pptx: { label: 'PPT', icon: Presentation },
  image: { label: '图片', icon: ImageIcon },
};

export default function DocumentViewer({ entry, library, open }: { entry: Entry; library: string; open: () => void }) {
  const [attachment, setAttachment] = useState<AttachmentData | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErr('');
    setAttachment(null);
    void request<AttachmentData>('readAttachment', { path: entry.path, library })
      .then((res) => { if (active) { setAttachment(res); setLoading(false); } })
      .catch((cause) => { if (active) { setErr(message(cause)); setLoading(false); } });
    return () => { active = false; };
  }, [entry.path, library]);

  const meta = KIND_META[(attachment?.kind ?? (entry.kind as AttachmentData['kind']))] ?? KIND_META.pdf;
  const Icon = meta.icon;

  return (
    <div className="doc-viewer">
      <div className="doc-viewer-bar">
        <span className="doc-viewer-kind"><Icon size={14} aria-hidden="true" />{meta.label}</span>
        <strong className="doc-viewer-name" title={entry.path}>{entry.name}</strong>
        {attachment && <span className="doc-viewer-size">{formatBytes(attachment.size)}</span>}
        <button type="button" className="doc-viewer-open" onClick={open}>
          <ExternalLink size={13} aria-hidden="true" />用系统应用打开
        </button>
      </div>

      {loading && <div className="note-rendering">正在加载文件…</div>}
      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>{err}</span></div>}
      {attachment?.tooLarge && (
        <div className="note-attachment">
          <span>文件体积 {formatBytes(attachment.size)}，超出知识库内置预览上限（{formatBytes(attachment.limitBytes || 10 * 1024 * 1024)}）。</span>
          <button className="secondary" type="button" onClick={open}>用系统应用打开</button>
        </div>
      )}

      {attachment && !attachment.tooLarge && !loading && !err && (
        <>
          {attachment.kind === 'pdf' && attachment.dataUrl && <PdfDocumentView dataUrl={attachment.dataUrl} />}
          {attachment.kind === 'spreadsheet' && <SpreadsheetDocumentView attachment={attachment} />}
          {attachment.kind === 'docx' && attachment.dataUrl && <DocxDocumentView dataUrl={attachment.dataUrl} />}
          {attachment.kind === 'pptx' && attachment.dataUrl && <PptxDocumentView dataUrl={attachment.dataUrl} />}
          {attachment.kind === 'image' && attachment.dataUrl && <ImageDocumentView dataUrl={attachment.dataUrl} name={attachment.name} />}
        </>
      )}
    </div>
  );
}
