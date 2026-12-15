/**
 * Code-aware LaTeX math protection and decoding for MarkdownRenderer.
 *
 * Runs on raw Markdown text before remark-parse so underscores (`_`), backslashes
 * (`\frac`, `\{`, `\\`), and table pipes (`|`) inside math expressions are never
 * corrupted by CommonMark/GFM parsing, while fenced code blocks, inline code
 * spans, escaped `\$`, and currency amounts (`$100`, `$10 and $20`, `$10-$20`)
 * remain completely untouched.
 */

const INLINE_MATH_PREFIX = '\uE000MATH:';
const DISPLAY_MATH_PREFIX = '\uE001MATH:';
const NEWLINE_SENTINEL = '\uE002';
const PIPE_SENTINEL = '\uE003';

const QUICK_MATH_HINT = /\$|\\\(|\\\[/;

export type DecodedMathToken = {
  tex: string;
  display: boolean;
};

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function wrapMathSentinel(tex: string, display: boolean): string {
  const encoded = (display ? DISPLAY_MATH_PREFIX : INLINE_MATH_PREFIX)
    + tex
      .replace(/\r\n?/g, '\n')
      .replace(/\n/g, NEWLINE_SENTINEL)
      .replace(/\|/g, PIPE_SENTINEL);
  // Pick a backtick delimiter strictly longer than any backtick run in the formula.
  let maxTicks = 0;
  let run = 0;
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '`') {
      run++;
      if (run > maxTicks) maxTicks = run;
    } else {
      run = 0;
    }
  }
  const fence = '`'.repeat(maxTicks + 1);
  const needsPad = encoded.endsWith('`') || encoded.endsWith(' ');
  return needsPad ? `${fence} ${encoded} ${fence}` : `${fence}${encoded}${fence}`;
}

export function decodeMathCodeToken(text: string): DecodedMathToken | null {
  let display = false;
  let raw = '';
  if (text.startsWith(DISPLAY_MATH_PREFIX)) {
    display = true;
    raw = text.slice(DISPLAY_MATH_PREFIX.length);
  } else if (text.startsWith(INLINE_MATH_PREFIX)) {
    display = false;
    raw = text.slice(INLINE_MATH_PREFIX.length);
  } else {
    return null;
  }
  const tex = raw
    .replaceAll(NEWLINE_SENTINEL, '\n')
    .replaceAll(PIPE_SENTINEL, '|')
    .trim();
  return tex ? { tex, display } : null;
}

export function hasMarkdownMath(source: string): boolean {
  return QUICK_MATH_HINT.test(source);
}

/**
 * Scan Markdown source in a single pass and replace valid LaTeX math segments
 * (`$$...$$`, `$...$`, `\[...\]`, `\(...\)`) outside code blocks/spans with
 * protected code-span sentinels decoded by MarkdownRenderer's `code` component.
 */
export function protectMarkdownMath(source: string): string {
  if (!source || !QUICK_MATH_HINT.test(source)) return source;

  const len = source.length;
  let out = '';
  let i = 0;
  let atLineStart = true;
  let fenceChar = '';
  let fenceLen = 0;

  while (i < len) {
    // 1. Inside a fenced code block: copy lines verbatim until matching closing fence.
    if (fenceChar) {
      const lineEnd = source.indexOf('\n', i);
      const end = lineEnd < 0 ? len : lineEnd + 1;
      const line = source.slice(i, end);
      out += line;
      const trimmed = line.replace(/\r?\n$/, '');
      const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(trimmed);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      i = end;
      atLineStart = true;
      continue;
    }

    // 2. Check opening fenced code block at line start (allowing optional blockquote prefix).
    if (atLineStart) {
      const fenceMatch = /^(?:[ \t]{0,3}>[ \t]?)*[ \t]{0,3}(`{3,}|~{3,})/.exec(source.slice(i));
      if (fenceMatch) {
        const lineEnd = source.indexOf('\n', i);
        const end = lineEnd < 0 ? len : lineEnd + 1;
        out += source.slice(i, end);
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        i = end;
        atLineStart = true;
        continue;
      }
    }

    const ch = source[i];
    if (ch === '\n') {
      out += ch;
      i++;
      atLineStart = true;
      continue;
    }

    // 3. Inline code span (`...`): copy verbatim so `$HOME` / `$$` stay literal.
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < len && source[i + tickLen] === '`') tickLen++;
      let j = i + tickLen;
      let closedAt = -1;
      while (j < len) {
        if (source[j] === '`') {
          let closeLen = 1;
          while (j + closeLen < len && source[j + closeLen] === '`') closeLen++;
          if (closeLen === tickLen) {
            closedAt = j + closeLen;
            break;
          }
          j += closeLen;
          continue;
        }
        j++;
      }
      if (closedAt > 0) {
        out += source.slice(i, closedAt);
        atLineStart = false;
        i = closedAt;
      } else {
        out += source.slice(i, i + tickLen);
        atLineStart = false;
        i += tickLen;
      }
      continue;
    }

    // 4. Backslash escapes: `\\`, `\$`, `\[...\]`, `\(...\)`.
    if (ch === '\\' && i + 1 < len) {
      const next = source[i + 1];
      if (next === '\\' || next === '$') {
        out += ch + next;
        i += 2;
        atLineStart = false;
        continue;
      }
      if (next === '[') {
        let j = i + 2;
        let closeIdx = -1;
        while (j + 1 < len) {
          if (source[j] === '\\' && source[j + 1] === ']') {
            // Count preceding backslashes to ensure `\]` isn't escaped as `\\]`.
            let bs = 0;
            for (let k = j - 1; k >= i + 2 && source[k] === '\\'; k--) bs++;
            if (bs % 2 === 0) {
              closeIdx = j;
              break;
            }
          }
          j++;
        }
        if (closeIdx > i + 2) {
          const inner = source.slice(i + 2, closeIdx).trim();
          if (inner) {
            out += wrapMathSentinel(inner, true);
            i = closeIdx + 2;
            atLineStart = false;
            continue;
          }
        }
      }
      if (next === '(') {
        let j = i + 2;
        let closeIdx = -1;
        while (j + 1 < len) {
          if (source[j] === '\n' && source[j + 1] === '\n') break;
          if (source[j] === '\\' && source[j + 1] === ')') {
            let bs = 0;
            for (let k = j - 1; k >= i + 2 && source[k] === '\\'; k--) bs++;
            if (bs % 2 === 0) {
              closeIdx = j;
              break;
            }
          }
          j++;
        }
        if (closeIdx > i + 2) {
          const inner = source.slice(i + 2, closeIdx).trim();
          if (inner) {
            out += wrapMathSentinel(inner, false);
            i = closeIdx + 2;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    // 5. Display math `$$...$$` (single-line or multi-line).
    if (ch === '$' && source[i + 1] === '$') {
      let j = i + 2;
      let closeIdx = -1;
      while (j + 1 < len) {
        if (source[j] === '\\' && source[j + 1] === '$') {
          j += 2;
          continue;
        }
        if (source[j] === '$' && source[j + 1] === '$') {
          closeIdx = j;
          break;
        }
        j++;
      }
      if (closeIdx > i + 2) {
        const inner = source.slice(i + 2, closeIdx).trim();
        if (inner) {
          out += wrapMathSentinel(inner, true);
          i = closeIdx + 2;
          atLineStart = false;
          continue;
        }
      }
      out += '$$';
      i += 2;
      atLineStart = false;
      continue;
    }

    // 6. Inline math `$...$` with strict Pandoc/GFM boundary rules (currency-safe).
    if (ch === '$') {
      const prev = i > 0 ? source[i - 1] : undefined;
      const next = source[i + 1];
      if (!isDigit(prev) && next !== undefined && !isWhitespace(next) && next !== '$') {
        let j = i + 1;
        let closeIdx = -1;
        while (j < len) {
          const cj = source[j];
          if (cj === '\n' || cj === '\r' || cj === '`') break;
          if (cj === '\\' && j + 1 < len) {
            j += 2;
            continue;
          }
          if (cj === '$') {
            if (source[j + 1] === '$') break;
            if (!isWhitespace(source[j - 1]) && !isDigit(source[j + 1])) {
              closeIdx = j;
              break;
            }
          }
          j++;
        }
        if (closeIdx > i + 1) {
          const inner = source.slice(i + 1, closeIdx);
          if (inner.trim()) {
            out += wrapMathSentinel(inner, false);
            i = closeIdx + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    out += ch;
    atLineStart = false;
    i++;
  }

  return out;
}
