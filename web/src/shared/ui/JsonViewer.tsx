import { memo, useMemo } from 'react';
import JsonView from '@uiw/react-json-view';
import '../styles/json-viewer.css';

const MAX_AUTO_PARSE_CHARS = 200_000;

/**
 * 若文本是合法的 JSON 对象或数组且体积在安全阈值内，返回解析结果；否则返回 null。
 */
export function tryParseJsonStructured(text: string | undefined | null): object | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed.length < 2 || trimmed.length > MAX_AUTO_PARSE_CHARS) return null;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === 'object') {
      return parsed;
    }
  } catch {
    // 非合法 JSON 文本回退为普通代码块展示。
  }
  return null;
}

function normalizeJsonValue(value: unknown): object | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return tryParseJsonStructured(value);
  if (typeof value === 'object') return value as object;
  return null;
}

export type JsonViewerProps = {
  /** 要展示的 JSON 对象、数组或合法 JSON 字符串。 */
  value: unknown;
  /** 折叠层级：数字表示超过该深度自动折叠，false 表示全部展开。默认 3。 */
  collapsed?: boolean | number;
  /** 嵌入到已有边框容器内时传 true，省略外框。 */
  embedded?: boolean;
  /** 限制最大高度，超出时内部滚动。 */
  maxHeight?: number | string;
  /** 可选自定义类名。 */
  className?: string;
  /** 是否开启节点级复制按钮，默认 true。 */
  enableClipboard?: boolean;
  /** 长字符串自动省略的字符数，0 表示不省略，默认 120。 */
  shortenTextAfterLength?: number;
};

function JsonViewerComponent({
  value,
  collapsed = 3,
  embedded = false,
  maxHeight,
  className,
  enableClipboard = true,
  shortenTextAfterLength = 120,
}: JsonViewerProps) {
  const parsed = useMemo(() => normalizeJsonValue(value), [value]);
  const fallbackText = useMemo(() => {
    if (parsed !== null) return '';
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      return String(value);
    }
  }, [parsed, value]);

  const classes = [
    'pi-json-viewer',
    embedded ? 'is-embedded' : '',
    className || '',
  ].filter(Boolean).join(' ');

  const style = maxHeight !== undefined
    ? { maxHeight: typeof maxHeight === 'number' ? `${maxHeight}px` : maxHeight }
    : undefined;

  if (parsed === null) {
    return (
      <div className={classes} style={style}>
        <pre className="pi-json-fallback">{fallbackText}</pre>
      </div>
    );
  }

  return (
    <div className={classes} style={style}>
      <JsonView
        value={parsed}
        collapsed={collapsed}
        displayDataTypes={false}
        displayObjectSize={true}
        enableClipboard={enableClipboard}
        indentWidth={14}
        shortenTextAfterLength={shortenTextAfterLength}
        highlightUpdates={false}
      />
    </div>
  );
}

export const JsonViewer = memo(JsonViewerComponent);
