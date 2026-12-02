'use strict';

/**
 * 程序员语音听写前后处理流水线：
 *  1. Pre-ASR：组装仓库名与个人/仓库词表上下文提示（严控长度）
 *  2. 静音幻觉过滤：拦截 Whisper 空音频典型幻觉句
 *  3. 语气词清理：精确移除中英语气填充词，不误伤正常词
 *  4. 词表纠错：误听映射替换（最长优先）+ 英文术语大小写规范
 */

const fs = require('node:fs');
const path = require('node:path');

const HALLUCINATION_PATTERNS = [
  /^(?:谢谢观看|感谢观看|谢谢收看|请不吝点赞[，,\s]*订阅[，,\s]*转发|字幕由.+提供|优优独播剧场|请订阅我们的频道)[。！!.\s]*$/iu,
  /^(?:thank you for watching|thanks for watching|please subscribe|subtitles by .+|amara\.org|you)[.!\s]*$/iu,
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAsciiWord(value) {
  return /^[A-Za-z0-9._:/-]+$/u.test(value);
}

/** 轻量读取当前工作区目录名与 Git remote 仓库名（纯文件读取，不启子进程）。 */
function extractRepoHints(workspacePath) {
  const clean = typeof workspacePath === 'string' ? workspacePath.trim() : '';
  if (!clean) return [];
  const hints = [];
  const seen = new Set();
  const push = (name) => {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed || trimmed.length > 80) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    hints.push(trimmed);
  };

  push(path.basename(clean));

  try {
    let gitDir = path.join(clean, '.git');
    const stat = fs.statSync(gitDir, { throwIfNoEntry: false });
    if (stat?.isFile()) {
      const pointer = fs.readFileSync(gitDir, 'utf8').trim();
      const match = /^gitdir:\s*(.+)$/im.exec(pointer);
      if (match) gitDir = path.resolve(clean, match[1].trim());
    }
    const configPath = path.join(gitDir, 'config');
    if (fs.existsSync(configPath)) {
      const config = fs.readFileSync(configPath, 'utf8');
      const urlMatch = /^\s*url\s*=\s*(.+)$/m.exec(config);
      if (urlMatch) {
        const repoSegment = urlMatch[1].trim().replace(/\.git$/i, '').split(/[/:]/).pop();
        push(repoSegment);
      }
    }
  } catch {
    // 仓库提示属于尽力而为，读取失败静默忽略。
  }

  return hints;
}

/** 为 Whisper / 云端 STT 生成上下文提示，严格限制字符上限避免退化。 */
function buildAsrPrompt({ vocabulary = [], repoHints = [], useRepoNameHint = true, maxChars = 420 } = {}) {
  const terms = [];
  const seen = new Set();
  const add = (value) => {
    const clean = typeof value === 'string' ? value.trim() : '';
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(clean);
  };

  if (useRepoNameHint) {
    for (const hint of repoHints) add(hint);
  }
  for (const entry of vocabulary) {
    if (entry && entry.enabled !== false) add(entry.term);
  }
  if (terms.length === 0) return '';

  const prefix = 'Terms: ';
  let result = prefix;
  for (const term of terms) {
    const next = result === prefix ? `${prefix}${term}` : `${result}, ${term}`;
    if (next.length > maxChars) break;
    result = next;
  }
  return result === prefix ? '' : result;
}

function isLikelyHallucination(text, activeSpeechMs = Infinity) {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean) return true;
  if (activeSpeechMs < 180) return true;
  if (activeSpeechMs < 1500 && HALLUCINATION_PATTERNS.some((pattern) => pattern.test(clean))) {
    return true;
  }
  return false;
}

function removeFillerWords(text) {
  if (typeof text !== 'string' || !text.trim()) return '';
  let next = text;

  // 中文独立语气词：句首或标点/空白后的“嗯/呃/啊”（不误伤“啊哈”“嗯哼”）
  next = next.replace(/(^|[，,。！？!?；;\s])(?:嗯+|呃+|额+|啊+)(?![哈哼])(?=[，,。！？!?；;\s]|$)/gu, '$1');
  // 英文独立填充词：严格使用词边界
  next = next.replace(/(^|[\s,;:.!?])(?:u+m+|u+h+|e+r+m?)(?=[\s,;:.!?]|$)/giu, '$1');

  // 清理移除后残留的多余标点与连续空格
  next = next
    .replace(/^[，,、；;\s]+/u, '')
    .replace(/([，,。！？!?；;])\s*[，,、]+/gu, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return next;
}

function applyVocabulary(text, vocabulary = []) {
  if (typeof text !== 'string' || !text) return { text: '', replacements: 0 };
  const active = vocabulary.filter((entry) => entry && entry.enabled !== false && typeof entry.term === 'string' && entry.term.trim());
  if (active.length === 0) return { text, replacements: 0 };

  let next = text;
  let replacements = 0;

  // 1. 误听映射：按误听词长度降序编译为单遍联合正则，O(N) 一次扫描且避免前次替换结果被后续规则二次误改
  const misheardPairs = [];
  const seenSource = new Set();
  for (const entry of active) {
    const target = entry.term.trim();
    for (const wrong of Array.isArray(entry.misheard) ? entry.misheard : []) {
      const source = typeof wrong === 'string' ? wrong.trim() : '';
      if (!source || source.toLowerCase() === target.toLowerCase()) continue;
      const key = source.toLowerCase();
      if (seenSource.has(key)) continue;
      seenSource.add(key);
      misheardPairs.push({ source, target, key });
    }
  }
  if (misheardPairs.length > 0) {
    misheardPairs.sort((a, b) => b.source.length - a.source.length);
    const lookup = new Map(misheardPairs.map((pair) => [pair.key, pair.target]));
    const branches = misheardPairs.map(({ source }) => {
      const escaped = escapeRegExp(source);
      return isAsciiWord(source)
        ? `(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`
        : escaped;
    });
    const combinedRegex = new RegExp(branches.join('|'), 'giu');
    next = next.replace(combinedRegex, (matched) => {
      const replacement = lookup.get(matched.toLowerCase());
      if (!replacement) return matched;
      replacements += 1;
      return replacement;
    });
  }

  // 2. 规范 ASCII 代码术语大小写（如 pi durable -> Pi Durable, useeffect -> useEffect），同样单遍匹配
  const canonicalAscii = [];
  const seenCanonical = new Set();
  for (const entry of active) {
    const term = entry.term.trim();
    if (!/[A-Za-z]/.test(term)) continue;
    const key = term.toLowerCase();
    if (seenCanonical.has(key)) continue;
    seenCanonical.add(key);
    canonicalAscii.push({ term, key });
  }
  if (canonicalAscii.length > 0) {
    canonicalAscii.sort((a, b) => b.term.length - a.term.length);
    const canonicalLookup = new Map(canonicalAscii.map((item) => [item.key, item.term]));
    const canonicalRegex = new RegExp(
      canonicalAscii.map(({ term }) => `(?<![A-Za-z0-9_])${escapeRegExp(term)}(?![A-Za-z0-9_])`).join('|'),
      'giu',
    );
    next = next.replace(canonicalRegex, (matched) => {
      const target = canonicalLookup.get(matched.toLowerCase());
      if (!target || matched === target) return matched;
      replacements += 1;
      return target;
    });
  }

  return { text: next, replacements };
}

function postProcessTranscript({
  rawText = '',
  activeSpeechMs = Infinity,
  removeFillers = true,
  vocabulary = [],
} = {}) {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (isLikelyHallucination(trimmed, activeSpeechMs)) {
    return {
      text: '',
      rawText: trimmed,
      filteredHallucination: true,
      replacements: 0,
    };
  }
  let working = trimmed;
  if (removeFillers) {
    working = removeFillerWords(working);
  }
  const vocabResult = applyVocabulary(working, vocabulary);
  return {
    text: vocabResult.text.trim(),
    rawText: trimmed,
    filteredHallucination: false,
    replacements: vocabResult.replacements,
  };
}

module.exports = {
  applyVocabulary,
  buildAsrPrompt,
  extractRepoHints,
  isLikelyHallucination,
  postProcessTranscript,
  removeFillerWords,
};
