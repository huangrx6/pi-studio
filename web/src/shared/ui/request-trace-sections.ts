import type { RequestTraceContentBlock, RequestTraceMessage } from '../../types/chat-types';

export type SystemPromptSection = {
  id: string;
  title: string;
  category: string;
  text: string;
  preview: string;
  chars: number;
  truncated?: boolean;
};

const KNOWN_XML_SECTIONS: Record<string, { title: string; category: string }> = {
  mcp_servers: { title: 'MCP 服务目录', category: 'MCP' },
  'studio-browser-open': { title: '浏览器工具规范', category: '工具' },
  browser: { title: '浏览器工具规范', category: '工具' },
  available_skills: { title: '技能目录', category: '技能' },
  skills: { title: '技能目录', category: '技能' },
  subagents: { title: '子智能体定义', category: '协作' },
  project_instructions: { title: '项目指令', category: '项目' },
  user_rules: { title: '用户规则', category: '规则' },
  workspace: { title: '工作区上下文', category: '环境' },
  harness_instructions: { title: '附加指令', category: '附加指令' },
};

function compactPreview(text: string, max = 140): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function classifySystemBlock(text: string, fallbackIndex: number): { title: string; category: string } {
  const trimmed = text.trim();
  const xmlMatch = /^<([a-zA-Z][\w:-]{1,48})(?:\s[^>]*)?>/.exec(trimmed);
  if (xmlMatch) {
    const rawTag = xmlMatch[1];
    const key = rawTag.toLowerCase();
    if (KNOWN_XML_SECTIONS[key]) return KNOWN_XML_SECTIONS[key];
    return { title: `<${rawTag}>`, category: '扩展段落' };
  }

  if (/^You are Pi Studio\b/i.test(trimmed) || /^You are\b/i.test(trimmed)) {
    return { title: '编码身份与核心原则', category: '身份' };
  }
  if (/^(?:Tools offered in this request|No coding tools are offered)/i.test(trimmed)) {
    return { title: '可用工具清单与策略', category: '工具' };
  }
  if (/^Engineering rules:/i.test(trimmed)) {
    return { title: '工程编码规则', category: '规则' };
  }
  if (/^Repository documentation\b/i.test(trimmed)) {
    return { title: '仓库文档索引', category: '项目' };
  }
  if (/^(?:Project instructions|Workspace instructions|AGENTS\.md|CLAUDE\.md)/i.test(trimmed)) {
    return { title: '项目指令与约定', category: '项目' };
  }
  if (/^Primary workspace:/i.test(trimmed)) {
    return { title: '当前工作区路径', category: '环境' };
  }
  if (/^【[^】]{2,32}】/.test(trimmed)) {
    const heading = trimmed.slice(1, trimmed.indexOf('】')).trim();
    return { title: heading, category: '附加指令' };
  }

  const mdHeading = /^#{1,4}\s+(.+?)\s*$/m.exec(trimmed.slice(0, 240));
  if (mdHeading) {
    const label = mdHeading[1].replace(/[*`#]/g, '').trim().slice(0, 42);
    if (label) return { title: label, category: '附加指令' };
  }

  const firstLine = trimmed.split('\n', 1)[0].trim().slice(0, 36);
  return {
    title: firstLine || `系统段落 #${fallbackIndex + 1}`,
    category: '系统段落',
  };
}

/**
 * Splits a single large text chunk when multiple top-level XML blocks
 * (e.g. `<mcp_servers>...</mcp_servers>\n\n<studio-browser-open>...</studio-browser-open>`)
 * were concatenated together into one string.
 */
function splitConcatenatedXmlSections(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const pieces: string[] = [];
  const blockRe = /(?:^|\n)(<([a-zA-Z][\w:-]{1,48})(?:\s[^>]*)?>[\s\S]*?<\/\2>)(?=\s*(?:\n|$))/g;
  let cursor = 0;
  let matchedAny = false;
  for (const match of trimmed.matchAll(blockRe)) {
    const fullIndex = match.index ?? 0;
    const blockText = match[1];
    const blockStart = trimmed.indexOf(blockText, fullIndex);
    if (blockStart > cursor) {
      const before = trimmed.slice(cursor, blockStart).trim();
      if (before) pieces.push(before);
    }
    pieces.push(blockText.trim());
    cursor = blockStart + blockText.length;
    matchedAny = true;
  }
  if (!matchedAny) return [trimmed];
  if (cursor < trimmed.length) {
    const tail = trimmed.slice(cursor).trim();
    if (tail) pieces.push(tail);
  }
  return pieces.length > 0 ? pieces : [trimmed];
}

export function extractSystemPromptSections(messages: readonly RequestTraceMessage[]): SystemPromptSection[] {
  const sections: SystemPromptSection[] = [];
  let seq = 0;

  for (const message of messages) {
    if (message.role !== 'system') continue;
    for (const block of message.content) {
      const text = block.type === 'text'
        ? block.text
        : block.type === 'thinking'
          ? block.thinking
          : 'value' in block
            ? JSON.stringify(block.value, null, 2)
            : '';
      if (!text || !text.trim()) continue;
      for (const part of splitConcatenatedXmlSections(text)) {
        const { title, category } = classifySystemBlock(part, seq);
        sections.push({
          id: `sys-${message.index}-${seq}`,
          title,
          category,
          text: part,
          preview: compactPreview(part),
          chars: part.length,
          truncated: message.truncated,
        });
        seq += 1;
      }
    }
  }
  return sections;
}

export function messageToolCallNames(message: RequestTraceMessage): string[] {
  const names: string[] = [];
  for (const block of message.content) {
    if (block.type === 'toolCall' && block.name && !names.includes(block.name)) {
      names.push(block.name);
    }
  }
  return names;
}

export function isToolOnlyContextMessage(message: RequestTraceMessage): boolean {
  if (message.role === 'toolResult' || message.role === 'tool') return true;
  if (message.role !== 'assistant') return false;
  const hasToolCall = message.content.some((b) => b.type === 'toolCall');
  const hasVisibleText = message.content.some((b) => b.type === 'text' && b.text.trim().length > 0);
  return hasToolCall && !hasVisibleText;
}

export function estimateMessageChars(message: RequestTraceMessage): number {
  let total = 0;
  for (const block of message.content) {
    total += estimateBlockChars(block);
  }
  return total;
}

function estimateBlockChars(block: RequestTraceContentBlock): number {
  if (block.type === 'text') return block.text.length;
  if (block.type === 'thinking') return block.thinking.length;
  if (block.type === 'toolCall') {
    try { return JSON.stringify(block.arguments).length + block.name.length; }
    catch { return block.name.length; }
  }
  if ('value' in block) {
    try { return JSON.stringify(block.value).length; }
    catch { return 0; }
  }
  return 0;
}
