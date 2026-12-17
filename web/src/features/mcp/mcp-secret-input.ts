/** Preserve unrelated lines (including masked KEY= entries) and literal text.
 * On a blank line offer a usable default. Never silently overwrite a value. */
export function insertMcpSecret(text: string, start: number, end: number, reference: string, stdio: boolean) {
  const lineStart = text.slice(0, start).lastIndexOf('\n') + 1;
  const newline = text.indexOf('\n', start);
  const lineEnd = newline < 0 ? text.length : newline;
  const line = text.slice(lineStart, lineEnd);
  const equals = line.indexOf('=');
  const name = reference.slice('{{secret:'.length, -2);
  const defaultKey = stdio ? name : 'Authorization';
  const bearer = stdio ? '' : 'Bearer ';
  let from = start;
  let to = end;
  let insertion = reference;
  if (equals > 0 && end <= lineEnd) {
    const valueStart = lineStart + equals + 1;
    const value = line.slice(equals + 1);
    const scheme = value.match(/^(?:Bearer|Basic|Token)[ \t]+/i)?.[0] ?? '';
    if (!value.trim() || /^\{\{secret:[A-Z][A-Z0-9_]*\}\}$/.test(value.slice(scheme.length))) {
      from = valueStart;
      to = lineEnd;
      const authorization = !stdio && /^authorization$/i.test(line.slice(0, equals).trim());
      insertion = (scheme || (!value.trim() && authorization ? 'Bearer ' : '')) + reference;
    } else if (start < valueStart || (start === end && !/\s$/.test(text.slice(valueStart, start)))) {
      return null;
    }
  } else {
    const key = line.trim() && equals < 0 ? line.trim() : defaultKey;
    if (text.split('\n').some(row => row.split('=', 1)[0].trim().toLowerCase() === key.toLowerCase() && row.includes('='))) {
      return null;
    }
    if (equals >= 0 || end > lineEnd) return null;
    from = lineStart;
    to = lineEnd;
    insertion = key + '=' + (/^authorization$/i.test(key) ? bearer : '') + reference;
  }
  return { text: text.slice(0, from) + insertion + text.slice(to), caret: from + insertion.length };
}
