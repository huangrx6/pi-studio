/**
 * 消息与输入框里的「引用」解析。
 *
 * 两种来源：
 *  1. 技能命令：`/skill:deck-authoring ...`。
 *     Pi 在发送前会把它展开成 `<skill name="..." location="...">正文</skill>`，
 *     所以会话历史里读到的是展开后的块；气泡显示时再还原成一枚徽章 + 可折叠正文。
 *  2. 文件引用：`@src/App.tsx`，原样保留在文本里。
 *     只有「像路径」的 @token 才会变成徽章；`@file-viewer`、`@babel/core` 这类 npm 包名保持普通文本。
 *
 * 这里只做「文本 → 片段」的纯函数，不修改任何发送给模型的内容；
 * 输入框与消息气泡共用同一套解析，保证两处显示一致。
 */

import type { ComposerCapability } from '../../../types/chat-types';

/** Normalize placeholder spaces in drafts saved by the former overlay editor. */
export const REFERENCE_GAP = '\u2003';

/** 发送前把 em space 还原成普通空格，避免脏字符进入对话与模型输入。 */
export function normalizeComposerText(text: string): string {
  return text.includes(REFERENCE_GAP) ? text.replaceAll(REFERENCE_GAP, ' ') : text;
}

export type ReferenceKind = 'file' | 'agent' | ComposerCapability['type'];

/** 一条可展示的引用（技能或工作区文件）。 */
export type Reference = {
  kind: ReferenceKind;
  /** 原文 token，用于从输入框移除。 */
  token: string;
  /** 徽章上显示的短名称。 */
  label: string;
  profileId?: string;
  avatarId?: string;
  capabilityId?: string;
  /** 技能定义文件或文件路径，作为 title。 */
  location?: string;
  /** 技能正文（仅消息气泡里的展开块有）。 */
  body?: string;
};

export type TextSegment = { kind: 'text'; text: string } | { kind: 'reference'; reference: Reference };

// 展开后的技能块：Pi 写成 <skill name="x" location="...">正文</skill>。
const SKILL_BLOCK = /<skill\s+name="([^"]+)"(?:\s+location="([^"]*)")?\s*>([\s\S]*?)<\/skill>/g;
// 含空格、引号或 @ 的路径用 JSON 字符串包在 @ 后，避免路径在第一个空格处被截断。
// 标点一律算分隔符：`@README.md、@package.json` 里中文顿号属于正文，不是路径。
// 撇号也分开，避免把 `@react's` 整段当成路径。
const AT_REFERENCE_SOURCE = String.raw`@(?:"(?:\\.|[^"\\])*"|[^\s@'’‘，。、；：！？,;:!?()\[\]{}（）【】「」『』]+)`;
const AGENT_SOURCE = String.raw`[@#]\[agent:([a-f0-9-]{36})\|([a-z0-9-]+)\|([^\]\r\n|]+)\]`;
const AGENT_TOKEN = new RegExp('^' + AGENT_SOURCE + '$', 'u');
const CAPABILITY_SOURCE = String.raw`\$\[(skill|mcp-server|mcp|plugin):([^|\]\s]+)\|([^|\]\s]+)\]`;
const CAPABILITY_TOKEN = new RegExp('^' + CAPABILITY_SOURCE + '$', 'u');
const MENTION_SOURCE = `(?:${AGENT_SOURCE}|${CAPABILITY_SOURCE}|${AT_REFERENCE_SOURCE})`;
// 未展开的行内引用：`/skill:name` 或 `@path`；允许出现在文本中间（前面需是行首或非单词字符）。
const INLINE_REF = new RegExp(
  String.raw`(^|[^A-Za-z0-9_])(\/skill:[\w.-]+|${MENTION_SOURCE})`,
  'g',
);
// 发送时只提取真实路径并交给主进程读取文件上下文。前导边界与高亮一致：
// `看 @a、@b` 里的顿号后面同样是引用，而 email 里的 @ 前面是字母，不会被误判。
const INLINE_MENTION = new RegExp(String.raw`(?:^|[^A-Za-z0-9_])(${MENTION_SOURCE})`, 'g');

// npm 包名片段：小写、数字、点/下划线/连字符；用于识别 `@scope/name` 这类不是文件的写法。
const NPM_PACKAGE_SEGMENT = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

/** 无扩展名但常见的裸文件名（Dockerfile 等），仍按文件引用处理。 */
const BARE_FILENAMES = new Set([
  'dockerfile',
  'makefile',
  'gemfile',
  'procfile',
  'rakefile',
  'license',
  'licence',
  'changelog',
  'authors',
  'contributors',
  'copying',
  'notice',
  'readme',
  'todo',
  'cmakelists.txt',
]);

/** 文件路径的短标签：取最后一段（目录保留尾部斜杠的语义）。 */
function fileLabel(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  return trimmed.split(/[/\\]/).pop() || trimmed;
}

function atReferencePath(token: string): string {
  const source = token.slice(1);
  if (!source.startsWith('"')) return source;
  try {
    const parsed: unknown = JSON.parse(source);
    return typeof parsed === 'string' ? parsed : '';
  } catch {
    return source.slice(1, -1);
  }
}

/** 路径最后一段是否带「像扩展名」的后缀（`App.tsx`、`archive.tar.gz`）。 */
function hasFilenameExtension(name: string): boolean {
  const base = name.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 && dot < base.length - 1;
}

/**
 * 判断去掉 @ 后的内容是否像工作区文件/目录，而不是 npm 包名。
 *
 * `@file-viewer`、`@babel/core` 这类包名常出现在说明文字里，不应变成文件徽章。
 * 真正的文件引用通常带路径分隔符、扩展名、目录尾斜杠，或来自选择器的引号路径。
 */
export function isFileReferencePath(path: string): boolean {
  if (!path) return false;
  // 选择器给出的目录会保留尾部斜杠。
  if (/[/\\]$/u.test(path)) return true;
  // 隐藏文件/相对前缀：`.env`、`./src`、`../pkg`。
  if (path.startsWith('.') || path.startsWith('~/')) return true;
  if (path.startsWith('/') || /^[a-zA-Z]:[\\/]/u.test(path)) return true;

  const slash = /[/\\]/u.test(path);
  if (slash) {
    // 单段 scope/name、两侧都是包名形态且无扩展名 → 当作 scoped npm 包，不是文件。
    const parts = path.split(/[/\\]/u);
    if (
      parts.length === 2
      && NPM_PACKAGE_SEGMENT.test(parts[0])
      && NPM_PACKAGE_SEGMENT.test(parts[1])
      && !hasFilenameExtension(parts[1])
    ) {
      return false;
    }
    return true;
  }

  // 裸名：有扩展名（含 unknown.weird）或常见无扩展名文件。
  if (hasFilenameExtension(path)) return true;
  if (BARE_FILENAMES.has(path.toLowerCase())) return true;
  // Dockerfile 这类大小写混合的裸文件名。
  if (/[A-Z]/u.test(path) && !path.includes('@')) return true;
  return false;
}

/** `@…` token 是否应渲染/提取为文件引用（引号路径视为用户显式插入）。 */
function isAtFileToken(token: string): boolean {
  if (!token.startsWith('@')) return false;
  const source = token.slice(1);
  if (source.startsWith('"')) return Boolean(atReferencePath(token));
  return isFileReferencePath(source);
}

function decodeLabel(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

function inlineReference(token: string): Reference {
  const agent = AGENT_TOKEN.exec(token);
  if (agent) {
    return { kind: 'agent', token, profileId: agent[1], avatarId: agent[2], label: decodeLabel(agent[3]) };
  }
  const capability = CAPABILITY_TOKEN.exec(token);
  if (capability) return { kind: capability[1] as ComposerCapability['type'], token, capabilityId: decodeLabel(capability[2]), label: decodeLabel(capability[3]) };
  if (token.startsWith('/skill:')) {
    return { kind: 'skill', token, label: token.slice('/skill:'.length) };
  }
  const path = atReferencePath(token);
  return { kind: 'file', token, label: fileLabel(path), location: path };
}

/** 追加普通文本；与上一段文本合并，避免假阳性拆碎正文。 */
function pushText(out: TextSegment[], text: string): void {
  if (!text) return;
  const previous = out[out.length - 1];
  if (previous?.kind === 'text') previous.text += text;
  else out.push({ kind: 'text', text });
}

/** 把一段纯文本拆成「文本 + 行内引用」。 */
function pushInline(chunk: string, out: TextSegment[]): void {
  if (!chunk) return;
  let last = 0;
  for (const match of chunk.matchAll(INLINE_REF)) {
    const start = match.index + match[1].length;
    if (start > last) pushText(out, chunk.slice(last, start));
    const token = match[2];
    if (token.startsWith('/skill:') || AGENT_TOKEN.test(token) || CAPABILITY_TOKEN.test(token) || isAtFileToken(token)) {
      out.push({ kind: 'reference', reference: inlineReference(token) });
    } else {
      // npm 包名等假阳性：保持原文，不当成选中的文件。
      pushText(out, token);
    }
    last = start + token.length;
  }
  if (last < chunk.length) pushText(out, chunk.slice(last));
}

/**
 * 用于消息气泡：优先识别展开后的技能块，其余文本再识别 @ 文件与未展开技能。
 */
export function splitMessageText(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let index = 0;
  for (const match of text.matchAll(SKILL_BLOCK)) {
    pushInline(text.slice(index, match.index), segments);
    segments.push({
      kind: 'reference',
      reference: { kind: 'skill', token: match[0], label: match[1], location: match[2] || undefined, body: match[3].trim() },
    });
    index = match.index + match[0].length;
  }
  pushInline(text.slice(index), segments);
  return segments;
}

/**
 * 输入框的片段：普通文本或已识别的引用 token。
 *
 * token 带上解析后的 `reference`，渲染层才能按目标类型（目录、代码、图片…）
 * 选图标；`text` 始终是原文，标签显示与实际发送内容分开。
 */
export type ComposerSegment =
  | { kind: 'text'; text: string }
  | {
    kind: 'token';
    text: string;
    tokenKind: ReferenceKind | 'command';
    reference?: Reference;
  };

/** 把工作区路径格式化为输入框可识别、可安全包含空格的 @ 引用。 */
export function formatFileReference(path: string): string {
  return /[\s@#$"]/u.test(path) || !isFileReferencePath(path) ? `@${JSON.stringify(path)}` : `@${path}`;
}

export function formatAgentReference(profile: { id: string; name: string; avatarId: string }): string {
  const label = profile.name.replace(/[%[\]|]/gu, encodeURIComponent);
  return `#[agent:${profile.id}|${profile.avatarId}|${label}]`;
}

export function formatCapabilityReference(option: ComposerCapability): string {
  const label = option.type === 'mcp' ? option.server + '/' + option.name : option.name;
  return `$[${option.type}:${encodeURIComponent(option.id)}|${encodeURIComponent(label)}]`;
}

export function readableComposerReferences(text: string): string {
  if (!text.includes('[')) return text;
  return text.replace(INLINE_REF, (original, boundary: string, token: string) =>
    AGENT_TOKEN.test(token) || CAPABILITY_TOKEN.test(token) ? boundary + token[0] + inlineReference(token).label : original);
}

/** 从一段将要发送的文本中提取 @ 文件路径，供主进程注入文件上下文。 */
export function extractComposerMentions(text: string): string[] {
  return [...text.matchAll(INLINE_MENTION)].flatMap((match) => {
    const token = match[1];
    if (AGENT_TOKEN.test(token) || !isAtFileToken(token)) return [];
    const path = atReferencePath(token);
    return path ? [path] : [];
  });
}

/**
 * Complete an active query and keep its token separated from adjacent prose.
 * Reference completions put the caret after the separator, on the same line.
 */
export function insertComposerToken(
  text: string,
  start: number,
  end: number,
  token: string,
): { text: string; caret: number } {
  const safeStart = Math.max(0, Math.min(text.length, start));
  const safeEnd = Math.max(safeStart, Math.min(text.length, end));
  const before = text.slice(0, safeStart);
  const after = text.slice(safeEnd);
  const leading = safeStart > 0 && !/\s$/u.test(before) ? ' ' : '';
  const isReference = !token.startsWith('/');
  const hasInlineSpace = /^[^\S\r\n\u2028\u2029]/u.test(after);
  const separated = isReference ? hasInlineSpace : /^\s/u.test(after);
  const trailing = separated ? '' : ' ';
  const inserted = `${leading}${token}${trailing}`;
  return {
    text: `${before}${inserted}${after}`,
    caret: safeStart + inserted.length + (isReference && hasInlineSpace ? 1 : 0),
  };
}

/**
 * 输入框内联标签：识别技能、文件和已加载的命令，不改变发送内容。
 *
 * @param text 输入框文本
 * @param commandNames 已加载的命令名（不含前导斜杠），用于识别 /new 这类命令
 */
export function splitComposerText(text: string, commandNames: ReadonlySet<string>): ComposerSegment[] {
  const segments: ComposerSegment[] = [];
  const pattern = new RegExp(
    String.raw`(^|[^A-Za-z0-9_])(\/[A-Za-z][\w:.-]*|${MENTION_SOURCE})`,
    'g',
  );
  const pushComposerText = (value: string) => {
    if (!value) return;
    const previous = segments[segments.length - 1];
    if (previous?.kind === 'text') previous.text += value;
    else segments.push({ kind: 'text', text: value });
  };
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index + match[1].length;
    if (start > last) pushComposerText(text.slice(last, start));
    const token = match[2];
    const name = token.slice(1);
    if (AGENT_TOKEN.test(token) || CAPABILITY_TOKEN.test(token)) {
      const reference = inlineReference(token);
      segments.push({ kind: 'token', text: token, tokenKind: reference.kind, reference });
    } else if (token.startsWith('@') && isAtFileToken(token)) {
      segments.push({ kind: 'token', text: token, tokenKind: 'file', reference: inlineReference(token) });
    } else if (token.startsWith('@')) {
      pushComposerText(token);
    } else if (name.startsWith('skill:') || commandNames.has(name)) {
      segments.push({
        kind: 'token',
        text: token,
        tokenKind: name.startsWith('skill:') ? 'skill' : 'command',
        reference: name.startsWith('skill:') ? inlineReference(token) : undefined,
      });
    } else {
      // 未识别的斜杠（常见于 /Users/... 这类路径）保持普通文本。
      pushComposerText(token);
    }
    last = start + token.length;
  }
  if (last < text.length) pushComposerText(text.slice(last));
  return segments;
}
