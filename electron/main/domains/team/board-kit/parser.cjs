'use strict';

// Unified single-pass Lexer + Recursive-Descent Parser + strict data validator
// for Weave Board Visual Kit.
//
// All quote styles ("...", '...', “...”, ‘...’, `...`), comments (//, /* */),
// escapes, LaTeX backslashes, fullwidth delimiters, named arguments, inline
// Board blocks, and 1-based original line numbers are handled by ONE consistent
// tokenizer + parser — zero divergent regex preprocessing passes.
const { jsonToOpenUI } = require('@openuidev/lang-core');
const {
  MAX_BYTES,
  text,
  title,
  library,
  parser,
  names,
} = require('./catalog.cjs');
const { isExactJsNumber, scalarToStr, normalizeCallArgs, normalizeBlockProps } = require('./normalizer.cjs');

const validId = value => /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(value) && !Object.hasOwn(Object.prototype, value);

const SAFE_COMPONENT_ALIASES = Object.freeze({
  Callout: 'Note',
  Alert: 'Note',
  Tip: 'Note',
  Summary: 'Note',
  Flowchart: 'Flow',
  Diagram: 'Flow',
  Graph: 'Flow',
  Equation: 'Formula',
  Math: 'Formula',
  CodeBlock: 'Code',
  Snippet: 'Code',
  ProsCons: 'ProCon',
  Tradeoff: 'ProCon',
  Comparison: 'Compare',
  KPI: 'Metrics',
  Metric: 'Metrics',
  Stats: 'Metrics',
  Hero: 'HeroBanner',
  Banner: 'HeroBanner',
  Card: 'Cards',
  Todo: 'Checklist',
  Architecture: 'Layers',
  Stack: 'Layers',
});

function resolveComponentName(rawName) {
  if (names.has(rawName)) return rawName;
  const alias = Object.hasOwn(SAFE_COMPONENT_ALIASES, rawName) ? SAFE_COMPONENT_ALIASES[rawName] : null;
  return alias && names.has(alias) ? alias : rawName;
}

function validateBlockData(name, p) {
  if (name === 'Table') {
    const badIdx = p.rows.findIndex(row => row.length !== p.columns.length);
    if (badIdx >= 0) {
      return {
        ok: false,
        field: `rows[${badIdx}]`,
        expectedColumns: p.columns.length,
        actualColumns: p.rows[badIdx].length,
      };
    }
    return { ok: true };
  }
  if (name === 'Chart') {
    if (new Set(p.labels).size !== p.labels.length) {
      return { ok: false, field: 'labels', detail: 'duplicate_labels' };
    }
    if (p.kind === 'radar' && p.labels.length < 3) {
      return { ok: false, field: 'labels', detail: 'radar_min_labels' };
    }
    const seenSeries = new Set();
    for (let i = 0; i < p.series.length; i++) {
      const row = p.series[i];
      if (row.length !== p.labels.length + 1) {
        return {
          ok: false,
          field: `series[${i}]`,
          expectedColumns: p.labels.length + 1,
          actualColumns: row.length,
        };
      }
      if (!title.safeParse(row[0]).success || Object.hasOwn(Object.prototype, row[0])) {
        return { ok: false, field: `series[${i}][0]`, detail: 'invalid_series_name' };
      }
      if (seenSeries.has(row[0])) {
        return { ok: false, field: `series[${i}][0]`, detail: 'duplicate_series_name' };
      }
      seenSeries.add(row[0]);
      for (let j = 1; j < row.length; j++) {
        if (typeof row[j] !== 'number' || !Number.isFinite(row[j])) {
          return { ok: false, field: `series[${i}][${j}]`, detail: 'non_numeric_value' };
        }
      }
    }
    if (p.kind === 'pie') {
      if (p.series.length !== 1 || !p.series[0].slice(1).every(n => n >= 0) || !p.series[0].slice(1).some(n => n > 0)) {
        return { ok: false, field: 'series', detail: 'invalid_pie_series' };
      }
    }
    return { ok: true };
  }
  if (name === 'Flow') {
    const badIdx = p.edges.findIndex(([from, , to]) => !String(from).trim() || !String(to).trim());
    if (badIdx >= 0) return { ok: false, field: `edges[${badIdx}]`, detail: 'empty_endpoint' };
    return { ok: true };
  }
  if (name === 'Sequence') {
    const badIdx = p.messages.findIndex(([from, , to]) => !String(from).trim() || !String(to).trim());
    if (badIdx >= 0) return { ok: false, field: `messages[${badIdx}]`, detail: 'empty_participant' };
    return { ok: true };
  }
  if (name === 'Venn') {
    if (p.sets.length > 3) {
      return { ok: false, field: 'sets', detail: 'venn_max_3_sets' };
    }
    return { ok: true };
  }
  if (name === 'Findings') {
    const badIdx = p.items.findIndex(row => row[3] && !(typeof row[3] === 'string' && row[3].trim() === row[3]
      && !/(?:^[/\\~]|[:\0-\x1f]|(?:^|[/\\])\.\.(?:[/\\]|$))/.test(row[3])));
    if (badIdx >= 0) return { ok: false, field: `items[${badIdx}][3]`, detail: 'unsafe_path' };
    return { ok: true };
  }
  return { ok: true };
}

function stripTrailingNulls(values, name) {
  const out = values.slice();
  while (out.length && out[out.length - 1] === null) out.pop();
  return out.map(v => {
    if (!Array.isArray(v)) return v;
    return v.map(row => {
      if (!Array.isArray(row)) return row;
      const trimmed = row.slice();
      if (name !== 'Table') while (trimmed.length && trimmed[trimmed.length - 1] === null) trimmed.pop();
      return trimmed.map(item => (item === null ? '' : item));
    });
  });
}

/**
 * Decode a raw string interior captured by the unified lexer into a JS string.
 * Applied uniformly across ALL quote styles ("...", '...', “...”, ‘...’, `...`).
 * - Backtick strings are raw verbatim text (no backslash escape eating).
 * - Inside Formula(), single-backslash LaTeX commands (\frac, \theta, \text, \right,
 *   \beta, \neq, \cos, \cdot, \sqrt, \|, etc.) are preserved verbatim instead of
 *   turning \f/\t/\r/\b/\n into ASCII control characters.
 * - Any unrecognized backslash escape (\c, \s, \|, etc.) is preserved verbatim.
 */
function decodeStringLiteral(raw, quoteKind, { isFormula = false } = {}) {
  if (quoteKind === 'backtick') {
    return raw.replace(/\r\n?/g, '\n');
  }
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\r') {
      if (raw[i + 1] === '\n') i++;
      out += '\n';
      continue;
    }
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) {
      out += '\\';
      continue;
    }
    if (next === '\\') { out += '\\'; i++; continue; }
    if (next === '"') { out += '"'; i++; continue; }
    if (next === "'") { out += "'"; i++; continue; }
    if (next === '/') { out += '/'; i++; continue; }
    if (next === 'u' && /^[0-9a-fA-F]{4}/.test(raw.slice(i + 2, i + 6))) {
      out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16));
      i += 5;
      continue;
    }
    if (next === 'n' || next === 'r' || next === 't' || next === 'b' || next === 'f') {
      const after = raw[i + 2] || '';
      if (isFormula && /[a-zA-Z]/.test(after)) {
        // Preserve LaTeX commands such as \frac, \theta, \text, \times, \right, \beta, \neq.
        out += '\\' + next;
        i++;
        continue;
      }
      const mapped = next === 'n' ? '\n' : next === 'r' ? '\r' : next === 't' ? '\t' : next === 'b' ? '\b' : '\f';
      out += mapped;
      i++;
      continue;
    }
    // Non-JSON escape (e.g. \cos, \cdot, \sqrt, \|, \alpha): preserve verbatim.
    out += '\\' + next;
    i++;
  }
  return out;
}

// A fullwidth comma can also be part of an unescaped quotation in running prose.
const STRING_END = /^[ \t]*(?:[,\]\);:）】；]|\/\/|\/\*|$|\r|\n|，[ \t]*(?:["'“”‘’\x60\[【\d-]|[a-zA-Z]\w*[ \t]*[:=]|(?:true|false|null)\b))/;

/**
 * Single continuous lexer over the entire source. Never resets string state on
 * newlines, so multi-line strings (e.g. Python `N = tokens // 2`) are immune to
 * comment stripping and parenthesis scanning.
 *
 * When `strict` is true (always attempted first), string delimiters follow exact
 * pairing: ASCII `"..."` only closes on unescaped ASCII `"`, so inner Chinese
 * curly quotes like `这是“,”的示例。` or `使用“//”注释` are preserved verbatim.
 * Tolerant heuristic recovery (`strict: false`) only runs if strict parsing fails.
 */
function tokenize(source, final, { strict = true } = {}) {
  const tokens = [];
  const len = source.length;
  let pos = 0;
  let line = 1;
  let lineStart = true;
  let wrapper;
  let depth = 0;
  let lastComplete = 0;

  const readString = (quoteKind) => {
    const startLine = line;
    const isAscii = quoteKind === 'ascii_double' || quoteKind === 'ascii_single';
    const single = quoteKind.endsWith('_single');
    const ascii = single ? "'" : '"';
    const open = single ? '‘' : '“';
    const close = single ? '’' : '”';
    let nested = 0;
    pos++; // consume opening delimiter
    let raw = '';
    while (pos < len) {
      const ch = source[pos];
      if (ch === '\n') {
        raw += ch;
        line++;
        pos++;
        continue;
      }
      if (quoteKind === 'backtick') {
        if (ch === '$' && source[pos + 1] === '{') {
          return { error: 'template_interpolation', line };
        }
        if (ch === '`') {
          pos++;
          return { token: { type: 'STRING', raw, quoteKind, line: startLine } };
        }
        raw += ch;
        pos++;
        continue;
      }
      if (ch === '\\' && pos + 1 < len) {
        const next = source[pos + 1];
        if (next === '\n') {
          line++;
        }
        raw += ch + next;
        pos += 2;
        continue;
      }
      if (strict) {
        if (isAscii) {
          if (ch === ascii) {
            pos++;
            return { token: { type: 'STRING', raw, quoteKind, line: startLine } };
          }
        } else {
          if (ch === open) {
            nested++;
          } else if (ch === close) {
            if (nested > 0) {
              nested--;
            } else {
              pos++;
              return { token: { type: 'STRING', raw, quoteKind, line: startLine } };
            }
          }
        }
      } else {
        // Tolerant fallback (only reached when strict parsing failed):
        // For ASCII-quoted strings, never let inner curly quotes terminate the string
        // if an ASCII closing quote exists later on the same line.
        if (ch === close && nested) {
          nested--;
        } else if (isAscii) {
          if (ch === ascii && STRING_END.test(source.slice(pos + 1))) {
            pos++;
            return { token: { type: 'STRING', raw, quoteKind, line: startLine } };
          }
          if (ch === open) {
            nested++;
          } else if (ch === close && !nested && STRING_END.test(source.slice(pos + 1))) {
            const lineEnd = source.indexOf('\n', pos + 1);
            const restOfLine = source.slice(pos + 1, lineEnd < 0 ? len : lineEnd);
            if (!restOfLine.includes(ascii)) {
              pos++;
              return { token: { type: 'STRING', raw, quoteKind, line: startLine } };
            }
          }
        } else if ((ch === ascii || ch === open || ch === close) && STRING_END.test(source.slice(pos + 1))) {
          pos++;
          return { token: { type: 'STRING', raw, quoteKind, line: startLine } };
        } else if (ch === open) {
          nested++;
        }
      }
      raw += ch;
      pos++;
    }
    return { error: 'unclosed_string', line: startLine };
  };

  while (pos < len) {
    const ch = source[pos];
    if (ch === ' ' || ch === '\t' || ch === '\r') { pos++; continue; }
    if (ch === '\n') { line++; pos++; lineStart = true; continue; }

    // Recognize Markdown wrappers only between tokens. Fences in multi-line
    // code literals are consumed by readString and retain their line numbers.
    if (lineStart && (ch === '\x60' || ch === '~')) {
      const fence = /^(\x60{3,}|~{3,})[ \t]*([\w-]*)[ \t]*(?=\r?\n|$)/.exec(source.slice(pos));
      if (fence) {
        if (wrapper && fence[1].startsWith(wrapper) && !fence[2]) break;
        if (!wrapper && !tokens.some(t => t.type === 'EQ')) {
          wrapper = fence[1];
          tokens.length = 0;
          depth = lastComplete = 0;
        }
        pos += fence[0].length;
        continue;
      }
    }
    lineStart = false;

    // Line comment (strictly outside strings)
    if (ch === '/' && source[pos + 1] === '/') {
      pos += 2;
      while (pos < len && source[pos] !== '\n') pos++;
      continue;
    }
    // Block comment (strictly outside strings)
    if (ch === '/' && source[pos + 1] === '*') {
      pos += 2;
      while (pos < len && !(source[pos] === '*' && source[pos + 1] === '/')) {
        if (source[pos] === '\n') line++;
        pos++;
      }
      if (pos < len) pos += 2;
      continue;
    }

    // An apostrophe in an introductory word is not a string delimiter.
    if ((ch === "'" || ch === '’') && /[a-zA-Z]/.test(source[pos - 1] || '') && /[a-zA-Z]/.test(source[pos + 1] || '')) {
      pos++;
      continue;
    }
    const quoteKind = ch === '"' ? 'ascii_double' : ch === "'" ? 'ascii_single'
      : ch === '“' || ch === '”' ? 'curly_double' : ch === '‘' || ch === '’' ? 'curly_single'
        : ch === '\x60' ? 'backtick' : null;
    if (quoteKind) {
      const res = readString(quoteKind);
      if (!final && res.error === 'unclosed_string') break;
      if (res.error) return res;
      tokens.push(res.token);
      continue;
    }

    // Structural punctuation (ASCII + CJK fullwidth equivalents outside strings)
    if (ch === '(' || ch === '（') {
      tokens.push({ type: 'LPAREN', line });
      depth++;
      pos++;
      continue;
    }
    if (ch === ')' || ch === '）') {
      tokens.push({ type: 'RPAREN', line });
      if (depth > 0 && --depth === 0) lastComplete = tokens.length;
      pos++;
      continue;
    }
    if (ch === '[' || ch === '\u3010') { tokens.push({ type: 'LBRACKET', line }); pos++; continue; }
    if (ch === ']' || ch === '\u3011') { tokens.push({ type: 'RBRACKET', line }); pos++; continue; }
    if (ch === ',' || ch === '\uff0c') { tokens.push({ type: 'COMMA', line }); pos++; continue; }
    if (ch === '=' || ch === '\uff1d') { tokens.push({ type: 'EQ', line }); pos++; continue; }
    if (ch === ':') { tokens.push({ type: 'COLON', line }); pos++; continue; }
    if (ch === ';' || ch === '\uff1b') { tokens.push({ type: 'SEMI', line }); pos++; continue; }

    // Numbers: optional leading '-' or '+' followed by digits.
    // Preserve raw lexeme + exactness flag so unsafe integers (e.g. 9007199254740993)
    // and non-zero underflows (e.g. 1e-400 -> 0) are never silently mutated.
    if ((ch >= '0' && ch <= '9') || ((ch === '-' || ch === '+') && source[pos + 1] >= '0' && source[pos + 1] <= '9')) {
      const numMatch = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(pos));
      if (numMatch) {
        const rawNum = numMatch[0];
        const value = Number(rawNum);
        if (!Number.isFinite(value)) return { error: 'invalid_number', line };
        tokens.push({ type: 'NUMBER', value, raw: rawNum, exact: isExactJsNumber(rawNum, value), line });
        pos += rawNum.length;
        continue;
      }
    }

    // Identifiers / keywords
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      const idMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(pos));
      tokens.push({ type: 'IDENT', value: idMatch[0], line });
      pos += idMatch[0].length;
      continue;
    }

    // Unexpected char (e.g. $, @, {, CJK prose outside strings)
    tokens.push({ type: 'UNKNOWN', value: ch, line });
    pos++;
  }

  // The lexer already knows which parentheses belong to strings or comments.
  // Publish through the last closed call, even when a chunk ends mid-line.
  if (!final) tokens.length = lastComplete;
  return { tokens };
}

function parseTokens(source, final, strict) {
  const rawLines = String(source || '').split(/\r?\n/);
  const previewForLine = lineNumber => (
    lineNumber >= 1 && lineNumber <= rawLines.length
      ? rawLines[lineNumber - 1].trim().slice(0, 180)
      : ''
  );
  const fail = (subreason, lineNumber, extra = {}) => ({
    program: null,
    locations: null,
    subreason,
    diagnostic: {
      subreason,
      ...(lineNumber && lineNumber >= 1 ? { lineNumber } : {}),
      ...(lineNumber ? { linePreview: previewForLine(lineNumber) } : {}),
      ...extra,
    },
  });

  const lexed = tokenize(source, final, { strict });
  if (lexed.error) return fail(lexed.error, lexed.line);
  const { tokens } = lexed;
  if (!tokens.length) return fail('empty');

  let cur = 0;
  const peek = (offset = 0) => tokens[cur + offset];
  const consume = () => tokens[cur++];

  const isDeclKeyword = tok => tok && tok.type === 'IDENT' && (tok.value === 'const' || tok.value === 'let' || tok.value === 'var');
  const isStatementStart = (index = cur) => {
    let j = index;
    if (isDeclKeyword(tokens[j])) j++;
    return tokens[j]?.type === 'IDENT'
      && tokens[j + 1]?.type === 'EQ'
      && tokens[j + 2]?.type === 'IDENT'
      && tokens[j + 3]?.type === 'LPAREN';
  };

  // Skip harmless leading prose before the first statement (only if no '=' appears in the skipped preamble).
  let firstStmt = -1;
  for (let i = 0; i < tokens.length; i++) {
    if (isStatementStart(i)) { firstStmt = i; break; }
  }
  if (firstStmt < 0) return fail('no_root', tokens[0]?.line);
  for (let i = 0; i < firstStmt; i++) {
    if (tokens[i].type === 'EQ') return fail('stmt_format', tokens[i].line);
  }
  cur = firstStmt;

  const seen = new Set();
  const statements = [];
  const inlined = [];
  // Reserve explicit references and aliases, even those declared after the Board.
  const reservedIds = new Set(tokens.filter(t => t.type === 'IDENT').map(t => t.value));
  let inlineIndex = 0;
  const locations = new Map();

  const parseLiteral = (compName, depth, { isFormulaLatex = false, propName = '' } = {}) => {
    const tok = peek();
    if (!tok) return { error: 'unexpected_eof', line: tokens.at(-1)?.line };
    if (tok.type === 'STRING') {
      consume();
      return { value: decodeStringLiteral(tok.raw, tok.quoteKind, { isFormula: isFormulaLatex }) };
    }
    if (tok.type === 'NUMBER') {
      consume();
      if (tok.exact) {
        return { value: tok.value };
      }
      // Never silently round unsafe integers or underflow non-zero values to 0.
      // Chart numeric series must reject precision loss explicitly; display components
      // preserve the exact original literal string verbatim.
      if (compName === 'Chart' && propName === 'series') {
        return { error: 'number_precision:' + compName, line: tok.line, field: propName };
      }
      return { value: tok.raw };
    }
    if (tok.type === 'IDENT') {
      if (tok.value === 'null') { consume(); return { value: null }; }
      if (tok.value === 'true') { consume(); return { value: true }; }
      if (tok.value === 'false') { consume(); return { value: false }; }
      return { error: 'token_chars:' + compName, line: tok.line };
    }
    if (tok.type === 'LBRACKET') {
      if (depth >= 2) return { error: 'nesting:' + compName, line: tok.line };
      consume();
      const arr = [];
      while (peek() && peek().type !== 'RBRACKET') {
        const item = parseLiteral(compName, depth + 1, { isFormulaLatex: false, propName });
        if (item.error) {
          if (item.field) item.field = propName + '[' + arr.length + ']' + item.field.slice(propName.length);
          return item;
        }
        arr.push(item.value);
        if (peek()?.type === 'COMMA') {
          consume();
        } else if (peek()?.type !== 'RBRACKET') {
          return { error: 'token_chars:' + compName, line: peek()?.line || tok.line };
        }
      }
      if (peek()?.type !== 'RBRACKET') return { error: 'unclosed_bracket:' + compName, line: tok.line };
      consume();
      return { value: arr };
    }
    return { error: 'token_chars:' + compName, line: tok.line };
  };

  const parseComponentArgs = (compName, callLine) => {
    const propNames = Object.keys(names.get(compName).props.shape);
    const propSet = new Set(propNames);
    const parsedArgs = [];
    const filledProps = new Set();
    let posCursor = 0;
    let hasNamed = false;

    while (peek() && peek().type !== 'RPAREN') {
      let key = null;
      if (
        peek().type === 'IDENT'
        && propSet.has(peek().value)
        && (peek(1)?.type === 'EQ' || peek(1)?.type === 'COLON')
      ) {
        key = consume().value;
        consume(); // '=' or ':'
        hasNamed = true;
      }
      let argPropName = key;
      if (!argPropName) {
        while (posCursor < propNames.length && filledProps.has(propNames[posCursor])) posCursor++;
        argPropName = propNames[posCursor] || '';
        posCursor++;
      }
      if (argPropName) filledProps.add(argPropName);
      const lit = parseLiteral(compName, 0, {
        isFormulaLatex: compName === 'Formula' && argPropName === 'latex',
        propName: argPropName,
      });
      if (lit.error) return lit;
      parsedArgs.push({ key, value: lit.value });
      if (peek()?.type === 'COMMA') {
        consume();
      } else if (peek()?.type !== 'RPAREN') {
        return { error: 'token_chars:' + compName, line: peek()?.line || callLine };
      }
    }
    if (peek()?.type !== 'RPAREN') return { error: 'unclosed_call:' + compName, line: callLine };
    consume();

    let positional;
    if (!hasNamed) {
      positional = parsedArgs.map(a => a.value);
    } else {
      const ordered = new Array(propNames.length).fill(undefined);
      let cursor = 0;
      for (const item of parsedArgs) {
        if (item.key) {
          const idx = propNames.indexOf(item.key);
          if (idx < 0 || ordered[idx] !== undefined) return { error: 'arity:' + compName, line: callLine };
          ordered[idx] = item.value;
        } else {
          while (cursor < ordered.length && ordered[cursor] !== undefined) cursor++;
          if (cursor >= ordered.length) return { error: 'arity:' + compName, line: callLine };
          ordered[cursor++] = item.value;
        }
      }
      while (ordered.length && ordered[ordered.length - 1] === undefined) ordered.pop();
      positional = ordered.map(v => (v === undefined ? null : v));
    }

    const normalized = normalizeCallArgs(compName, stripTrailingNulls(positional, compName));
    if (normalized.length > propNames.length) {
      return { error: 'arity:' + compName, line: callLine };
    }
    return { values: normalized };
  };

  const parseBoardItemsArray = (openLine) => {
    const refs = [];
    while (peek() && peek().type !== 'RBRACKET') {
      const tok = peek();
      // Inline block call: either `Comp(...)` or `alias = Comp(...)`
      let inlineCompRaw = null;
      let refId;
      if (tok.type === 'IDENT' && peek(1)?.type === 'EQ' && peek(2)?.type === 'IDENT' && peek(3)?.type === 'LPAREN') {
        refId = consume().value;
        consume(); // '='
        inlineCompRaw = consume().value;
        consume(); // '('
      } else if (tok.type === 'IDENT' && peek(1)?.type === 'LPAREN') {
        inlineCompRaw = consume().value;
        consume(); // '('
        inlineIndex = Math.max(inlineIndex, inlined.length);
        do { refId = 'inlineBlock' + inlineIndex++; } while (reservedIds.has(refId));
      }

      if (inlineCompRaw) {
        const resolved = resolveComponentName(inlineCompRaw);
        if (!names.has(resolved)) return { error: 'unknown_component:' + inlineCompRaw, line: tok.line, componentId: refId };
        const parsedCall = parseComponentArgs(resolved, tok.line);
        if (parsedCall.error) return { ...parsedCall, componentId: refId };
        inlined.push({ id: refId, name: resolved, values: parsedCall.values, line: tok.line });
        refs.push(refId);
      } else if (tok.type === 'IDENT') {
        consume();
        refs.push(tok.value);
      } else {
        return { error: 'board_refs', line: tok.line };
      }

      if (peek()?.type === 'COMMA') {
        consume();
      } else if (peek()?.type !== 'RBRACKET') {
        return { error: 'board_refs', line: peek()?.line || openLine };
      }
    }
    if (peek()?.type !== 'RBRACKET') return { error: 'board_refs', line: openLine };
    consume();
    return { refs };
  };

  const parseBoardCall = (callLine) => {
    const propNames = ['title', 'summary', 'items'];
    const propSet = new Set(propNames);
    const args = [];
    let hasNamed = false;

    while (peek() && peek().type !== 'RPAREN') {
      let key = null;
      if (
        peek().type === 'IDENT'
        && propSet.has(peek().value)
        && (peek(1)?.type === 'EQ' || peek(1)?.type === 'COLON')
      ) {
        key = consume().value;
        consume();
        hasNamed = true;
      }
      const tok = peek();
      if (!tok) return { error: 'board_args', line: callLine };
      if (tok.type === 'STRING') {
        consume();
        args.push({ key, kind: 'string', value: decodeStringLiteral(tok.raw, tok.quoteKind) });
      } else if (tok.type === 'LBRACKET') {
        consume();
        const arr = parseBoardItemsArray(tok.line);
        if (arr.error) return arr;
        args.push({ key, kind: 'refs', value: arr.refs });
      } else {
        return { error: 'board_args', line: tok.line };
      }
      if (peek()?.type === 'COMMA') {
        consume();
      } else if (peek()?.type !== 'RPAREN') {
        return { error: 'board_args', line: peek()?.line || callLine };
      }
    }
    if (peek()?.type !== 'RPAREN') return { error: 'board_args', line: callLine };
    consume();

    let titleVal;
    let summaryVal;
    let refsVal;
    if (hasNamed) {
      const byKey = {};
      for (const a of args) {
        if (!a.key || Object.hasOwn(byKey, a.key)) return { error: 'board_args', line: callLine };
        byKey[a.key] = a;
      }
      if (byKey.title?.kind !== 'string' || byKey.items?.kind !== 'refs') return { error: 'board_args', line: callLine };
      if (byKey.summary && byKey.summary.kind !== 'string') return { error: 'board_args', line: callLine };
      titleVal = byKey.title.value;
      summaryVal = byKey.summary ? byKey.summary.value : titleVal;
      refsVal = byKey.items.value;
    } else if (args.length === 3 && args[0].kind === 'string' && args[1].kind === 'string' && args[2].kind === 'refs') {
      titleVal = args[0].value;
      summaryVal = args[1].value;
      refsVal = args[2].value;
    } else if (args.length === 2 && args[0].kind === 'string' && args[1].kind === 'refs') {
      // Tolerate 2-arg Board("title", [a, b]) with arbitrary spacing/newlines.
      titleVal = args[0].value;
      summaryVal = titleVal;
      refsVal = args[1].value;
    } else {
      return { error: 'board_args', line: callLine };
    }

    if (
      refsVal.includes('root')
      || !refsVal.every(validId)
      || new Set(refsVal).size !== refsVal.length
    ) {
      return { error: 'board_refs', line: callLine };
    }
    return { titleVal, summaryVal, refsVal };
  };

  let lastStmtLine = 0;
  while (cur < tokens.length) {
    if (!isStatementStart(cur)) {
      // Allow trailing explanatory prose ONLY on subsequent lines after at least one statement,
      // and never if the remainder contains an assignment '=' or function call '('.
      const rest = tokens.slice(cur);
      const isTrailingProse = statements.length > 0
        && rest[0].line > lastStmtLine
        && !rest.some(t => t.type === 'EQ' || t.type === 'LPAREN');
      if (isTrailingProse) break;
      return fail('stmt_format', peek()?.line);
    }

    if (isDeclKeyword(peek())) consume();
    const idTok = consume();
    const id = idTok.value;
    consume(); // '='
    const nameTok = consume();
    const rawName = nameTok.value;
    consume(); // '('

    if (!validId(id) || seen.has(id)) {
      return fail('invalid_id', idTok.line);
    }

    if (id === 'root') {
      if (rawName !== 'Board') return fail('root_not_board', nameTok.line, { componentId: id });
      const boardRes = parseBoardCall(nameTok.line);
      if (boardRes.error) return fail(boardRes.error, boardRes.line, { componentId: boardRes.componentId || id, ...(boardRes.field ? { field: boardRes.field } : {}) });
      seen.add(id);
      locations.set(id, { lineNumber: idTok.line, linePreview: previewForLine(idTok.line) });
      statements.push(
        `root = Board(${JSON.stringify(boardRes.titleVal)}, ${JSON.stringify(boardRes.summaryVal)}, [${boardRes.refsVal.join(', ')}])`,
      );
    } else {
      const resolved = resolveComponentName(rawName);
      if (!names.has(resolved)) return fail('unknown_component:' + rawName, nameTok.line, { componentId: id });
      const callRes = parseComponentArgs(resolved, nameTok.line);
      if (callRes.error) return fail(callRes.error, callRes.line, { componentId: id, ...(callRes.field ? { field: callRes.field } : {}) });
      seen.add(id);
      locations.set(id, { lineNumber: idTok.line, linePreview: previewForLine(idTok.line) });
      statements.push(`${id} = ${resolved}(${callRes.values.map(v => JSON.stringify(v)).join(', ')})`);
    }

    if (peek()?.type === 'SEMI') consume();
    lastStmtLine = tokens[cur - 1]?.line || idTok.line;
  }

  for (const block of inlined) {
    if (seen.has(block.id)) return fail('invalid_id', block.line);
    seen.add(block.id);
    locations.set(block.id, { lineNumber: block.line, linePreview: previewForLine(block.line) });
    statements.push(`${block.id} = ${block.name}(${block.values.map(v => JSON.stringify(v)).join(', ')})`);
  }

  if (!seen.has('root')) return fail('no_root');
  return { program: statements.join('\n'), locations, subreason: '', diagnostic: null };
}

function readProgramDetailed(source, final) {
  // Always attempt strict parsing first so valid strings with inner Chinese quotes
  // or punctuation are never corrupted by heuristic recovery.
  const strictRes = parseTokens(source, final, true);
  if (strictRes.program) return strictRes;
  const tolerantRes = parseTokens(source, final, false);
  if (tolerantRes.program) return tolerantRes;
  return strictRes;
}

function parseOpenUIWithReason(source, { final = true } = {}) {
  if (typeof source !== 'string' || (Buffer.byteLength(source) > MAX_BYTES && !/\broot\s*=/.test(source))) {
    return { scene: null, itemCount: 0, reason: 'size', diagnostic: { subreason: 'size' } };
  }
  try {
    const read = readProgramDetailed(source, final);
    if (!read.program) {
      return {
        scene: null,
        itemCount: 0,
        reason: read.subreason ? 'syntax:' + read.subreason : 'syntax',
        diagnostic: read.diagnostic,
      };
    }
    const { root, meta, queryStatements, mutationStatements } = parser.parse(read.program);
    if (root?.typeName !== 'Board' || meta.errors.length || meta.orphaned.length ||
        queryStatements.length || mutationStatements.length || (final && (meta.incomplete || meta.unresolved.length))) {
      const reason = meta?.unresolved?.length ? 'unresolved'
        : meta?.orphaned?.length ? 'orphaned'
          : 'structure';
      const firstId = meta?.orphaned?.[0] || meta?.unresolved?.[0] || 'root';
      const loc = read.locations?.get(firstId);
      return {
        scene: null,
        itemCount: 0,
        reason,
        diagnostic: {
          subreason: reason,
          ...(firstId ? { componentId: firstId } : {}),
          ...(loc?.lineNumber ? { lineNumber: loc.lineNumber } : {}),
          ...(loc?.linePreview ? { linePreview: loc.linePreview } : {}),
          errors: meta?.errors?.slice(0, 3),
          orphaned: meta?.orphaned?.slice(0, 3),
          unresolved: meta?.unresolved?.slice(0, 3),
        },
      };
    }
    const rootLoc = read.locations?.get('root');
    const heading = title.safeParse(scalarToStr(root.props.title));
    const rawSummary = scalarToStr(root.props.summary);
    const summary = text.safeParse(rawSummary || (heading.success ? heading.data : ''));
    if (!heading.success || !summary.success || !Array.isArray(root.props.items)) {
      return {
        scene: null,
        itemCount: 0,
        reason: 'board_header',
        diagnostic: {
          subreason: 'board_header',
          componentId: 'root',
          field: !heading.success ? 'title' : !summary.success ? 'summary' : 'items',
          ...(rootLoc?.lineNumber ? { lineNumber: rootLoc.lineNumber } : {}),
          ...(rootLoc?.linePreview ? { linePreview: rootLoc.linePreview } : {}),
        },
      };
    }
    if (final && root.props.items.length === 0) {
      return {
        scene: null,
        itemCount: 0,
        reason: 'empty_board',
        diagnostic: {
          subreason: 'empty_board',
          componentId: 'root',
          field: 'items',
          ...(rootLoc?.lineNumber ? { lineNumber: rootLoc.lineNumber } : {}),
          ...(rootLoc?.linePreview ? { linePreview: rootLoc.linePreview } : {}),
        },
      };
    }
    for (const item of root.props.items) {
      const componentId = item?.statementId || item?.componentId || '';
      const loc = componentId ? read.locations?.get(componentId) : null;
      const definition = names.get(item?.typeName);
      if (!definition) {
        return {
          scene: null,
          itemCount: 0,
          reason: 'unknown_block',
          diagnostic: {
            subreason: 'unknown_block',
            ...(componentId ? { componentId } : {}),
            ...(loc?.lineNumber ? { lineNumber: loc.lineNumber } : {}),
            ...(loc?.linePreview ? { linePreview: loc.linePreview } : {}),
          },
        };
      }
      const props = normalizeBlockProps(item.typeName, item.props);
      const result = definition.props.safeParse(props);
      if (!result.success) {
        const issues = result.error.issues.slice(0, 3).map(iss => ({ path: iss.path.join('.'), message: iss.message }));
        return {
          scene: null,
          itemCount: 0,
          reason: 'schema:' + item.typeName,
          diagnostic: {
            subreason: 'schema:' + item.typeName,
            ...(componentId ? { componentId } : {}),
            ...(loc?.lineNumber ? { lineNumber: loc.lineNumber } : {}),
            ...(loc?.linePreview ? { linePreview: loc.linePreview } : {}),
            ...(issues[0]?.path ? { field: issues[0].path } : {}),
            issues,
          },
        };
      }
      const check = validateBlockData(item.typeName, result.data);
      if (!check.ok) {
        return {
          scene: null,
          itemCount: 0,
          reason: 'data:' + item.typeName,
          diagnostic: {
            subreason: 'data:' + item.typeName,
            ...(componentId ? { componentId } : {}),
            ...(loc?.lineNumber ? { lineNumber: loc.lineNumber } : {}),
            ...(loc?.linePreview ? { linePreview: loc.linePreview } : {}),
            ...(check.field ? { field: check.field } : {}),
            ...(check.expectedColumns !== undefined ? { expectedColumns: check.expectedColumns } : {}),
            ...(check.actualColumns !== undefined ? { actualColumns: check.actualColumns } : {}),
            ...(check.detail ? { detail: check.detail } : {}),
          },
        };
      }
      item.props = result.data;
    }
    root.props.title = heading.data;
    root.props.summary = summary.data;
    const response = jsonToOpenUI(root, library);
    return {
      scene: { version: 1, kind: 'openui', alt: heading.data, response },
      itemCount: root.props.items.length,
      reason: '',
      diagnostic: null,
    };
  } catch (err) {
    return {
      scene: null,
      itemCount: 0,
      reason: 'parse_error',
      diagnostic: { subreason: 'parse_error', message: err instanceof Error ? err.message : String(err) },
    };
  }
}

function parseOpenUI(source, options) {
  return parseOpenUIWithReason(source, options).scene;
}

module.exports = {
  validateBlockData,
  parseOpenUI,
  parseOpenUIWithReason,
};
