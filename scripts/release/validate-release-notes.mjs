#!/usr/bin/env node
/**
 * Validate Pi Studio release notes format and emit GitHub Release metadata.
 *
 * Usage:
 *   node scripts/release/validate-release-notes.mjs v0.0.21 [--write-body path] [--github-output path]
 *   node scripts/release/validate-release-notes.mjs --all
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NOTES_DIR = path.join(ROOT, '.github/release-notes');

export const ALLOWED_SECTIONS = [
  '## ✨ 新增功能',
  '## 🎨 体验与性能改进',
  '## 🐛 问题修复',
  '## ⚠️ 变更与升级提示',
  '## 📦 下载与平台说明',
];

const CHANGE_SECTIONS = new Set([
  '## ✨ 新增功能',
  '## 🎨 体验与性能改进',
  '## 🐛 问题修复',
  '## ⚠️ 变更与升级提示',
]);

const TAG_RE = /^v\d+\.\d+\.\d+$/;

export function parseAndValidateReleaseNote(tag, rawContent) {
  if (!TAG_RE.test(tag)) {
    throw new Error(`Invalid release tag "${tag}": expected semantic tag like v0.0.21`);
  }
  const normalized = rawContent.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    throw new Error(`${tag}: release notes file is empty`);
  }

  const lines = normalized.split('\n');
  const h1 = lines[0];
  const h1Match = h1.match(/^# (v\d+\.\d+\.\d+) · (.+)$/);
  if (!h1Match) {
    throw new Error(
      `${tag}: first line must match "# ${tag} · <简短主题>", got "${h1}"`,
    );
  }
  if (h1Match[1] !== tag) {
    throw new Error(`${tag}: heading tag "${h1Match[1]}" does not match "${tag}"`);
  }
  const theme = h1Match[2].trim();
  if (!theme || theme.length > 48) {
    throw new Error(`${tag}: theme "${theme}" must be 1..48 characters`);
  }

  const bodyLines = lines.slice(1);
  while (bodyLines.length > 0 && bodyLines[0].trim() === '') {
    bodyLines.shift();
  }
  if (!bodyLines.length || !bodyLines[0].startsWith('> ')) {
    throw new Error(`${tag}: expected a blockquote summary line "> ..." immediately after the H1 heading`);
  }
  const summary = bodyLines[0].slice(2).trim();
  if (!summary) {
    throw new Error(`${tag}: blockquote summary line cannot be empty`);
  }

  let currentSection = null;
  let lastOrder = -1;
  const seenSections = new Set();
  const sectionBullets = new Map();

  for (let i = 1; i < bodyLines.length; i += 1) {
    const line = bodyLines[i];
    if (line.startsWith('# ')) {
      throw new Error(`${tag}: unexpected extra H1 heading at line ${i + 2}: "${line}"`);
    }
    if (line.startsWith('## ')) {
      const order = ALLOWED_SECTIONS.indexOf(line.trim());
      if (order === -1) {
        throw new Error(
          `${tag}: unrecognized section "${line.trim()}". Allowed: ${ALLOWED_SECTIONS.join(', ')}`,
        );
      }
      if (seenSections.has(line.trim())) {
        throw new Error(`${tag}: duplicate section "${line.trim()}"`);
      }
      if (order < lastOrder) {
        throw new Error(`${tag}: section "${line.trim()}" is out of canonical order`);
      }
      lastOrder = order;
      currentSection = line.trim();
      seenSections.add(currentSection);
      sectionBullets.set(currentSection, 0);
      continue;
    }
    if (line.startsWith('- ')) {
      if (!currentSection) {
        throw new Error(`${tag}: bullet item appears before any "## " section heading`);
      }
      sectionBullets.set(currentSection, (sectionBullets.get(currentSection) || 0) + 1);
    }
  }

  const hasChangeSection = [...seenSections].some((section) => CHANGE_SECTIONS.has(section));
  if (!hasChangeSection) {
    throw new Error(`${tag}: must include at least one categorized change section`);
  }

  for (const [section, count] of sectionBullets.entries()) {
    if (count === 0) {
      throw new Error(`${tag}: section "${section}" must contain at least one "- " bullet item`);
    }
  }

  return {
    tag,
    theme,
    releaseName: `${tag} · ${theme}`,
    summary,
    body: `${bodyLines.join('\n').trim()}\n`,
  };
}

export function validateReleaseNoteFile(tag, notesDir = NOTES_DIR) {
  const filePath = path.join(notesDir, `${tag}.md`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing release notes file: ${path.relative(ROOT, filePath)}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return {
    filePath,
    ...parseAndValidateReleaseNote(tag, raw),
  };
}

export function listReleaseNoteTags(notesDir = NOTES_DIR) {
  if (!fs.existsSync(notesDir)) return [];
  return fs
    .readdirSync(notesDir)
    .filter((name) => /^v\d+\.\d+\.\d+\.md$/.test(name))
    .map((name) => name.slice(0, -3))
    .sort((a, b) => {
      const pa = a.slice(1).split('.').map(Number);
      const pb = b.slice(1).split('.').map(Number);
      for (let i = 0; i < 3; i += 1) {
        if (pa[i] !== pb[i]) return pa[i] - pb[i];
      }
      return 0;
    });
}

function writeGitHubOutput(outputPath, pairs) {
  const lines = Object.entries(pairs).map(([key, value]) => `${key}=${value}`);
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

function main(argv) {
  let validateAll = false;
  let tag = '';
  let writeBodyPath = '';
  let githubOutputPath = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') {
      validateAll = true;
    } else if (arg === '--write-body') {
      writeBodyPath = argv[++i] || '';
    } else if (arg === '--github-output') {
      githubOutputPath = argv[++i] || '';
    } else if (!arg.startsWith('-') && !tag) {
      tag = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (validateAll) {
    const tags = listReleaseNoteTags();
    if (tags.length === 0) {
      throw new Error('No release note files found in .github/release-notes/');
    }
    for (const item of tags) {
      validateReleaseNoteFile(item);
    }
    console.log(`Validated ${tags.length} release note files (${tags[0]} .. ${tags.at(-1)}).`);
    return;
  }

  if (!tag) {
    throw new Error('Usage: validate-release-notes.mjs <vX.Y.Z> [--write-body path] [--github-output path] | --all');
  }

  const parsed = validateReleaseNoteFile(tag);
  if (writeBodyPath) {
    fs.mkdirSync(path.dirname(writeBodyPath), { recursive: true });
    fs.writeFileSync(writeBodyPath, parsed.body, 'utf8');
  }
  if (githubOutputPath) {
    writeGitHubOutput(githubOutputPath, {
      release_name: parsed.releaseName,
      body_path: writeBodyPath || parsed.filePath,
    });
  }
  console.log(`Validated ${parsed.releaseName}`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
