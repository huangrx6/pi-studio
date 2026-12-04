export function teamTranscriptText(content: unknown, textOnly = false): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const rec = part as { type?: string; text?: string; thinking?: string; redacted?: boolean; name?: string; output?: string };
          if (rec.type === 'text' && rec.text) return rec.text;
          if (textOnly) return '';
          if (rec.type === 'thinking' && !rec.redacted && rec.thinking) return `[思考] ${rec.thinking}`;
          if (rec.type === 'toolCall' && rec.name) return [`[工具] ${rec.name}`, typeof rec.output === 'string' ? rec.output : ''].filter(Boolean).join('\n');
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}
