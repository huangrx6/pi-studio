'use strict';

const { attachmentContext } = require('../domains/conversation/index.cjs');
const {
  discoverSkills,
  expandSkillCommand,
  skillReferenceId,
} = require('../domains/skills/index.cjs');
const { readableRoleMentions, resolveProfileMentions } = require('../domains/subagents/index.cjs');
const { fileReferenceContext } = require('../domains/workspace/index.cjs');
const {
  composerCapabilityCatalog,
  readableCapabilityReferences,
  resolveCapabilityReferences,
} = require('./composer-capabilities.cjs');

/**
 * 文件路径输出规范。模型经常写 `~/Downloads/a.xlsx` 或 `out/a.xlsx`；
 * 主进程已经能解析这些写法，这段提示只是降低出错与来回试错的概率。
 */
const PATH_OUTPUT_INSTRUCTIONS = [
  'Files in your answer: when you report or link a local file, use its full absolute path.',
  'Do not use ~, ./, or a bare relative path in a link; if you cannot confirm the absolute path, say so instead of guessing.',
  'Markdown links to local files are clickable in the app, e.g. [report.xlsx](/Users/me/out/report.xlsx).',
].join(' ');

/**
 * Link-opening policy is also injected as a Durable section from the browser
 * capability (studio-browser-open). Keep a short configure-time reminder so
 * every submit still carries the constraint even if sections change later.
 */
const BROWSER_WORKBENCH_INSTRUCTIONS = [
  'Opening links and browser automation: follow Studio browser settings (Settings → Browser) for all web and local links.',
  'Workbench means open inside Studio (browser_* tools for browsable pages; in-app preview for other local files).',
  'ALWAYS prioritize Studio built-in workbench browser tools (browser_open, browser_snapshot, browser_discover_fields, browser_extract, browser_extract_pages, browser_inspect, browser_click, browser_hover, browser_type, browser_press, browser_drag, browser_scroll, browser_select, browser_batch, browser_viewport, browser_console, browser_network, browser_screenshot) over external Chrome DevTools MCP. Work in the conversation’s browser workspace in the background. The user can open its live tab to watch or take over.',
  'Only use external browser MCP tools (such as Chrome DevTools MCP) as a secondary fallback when the workbench browser genuinely lacks a required capability.',
  'Do not use bash open/xdg-open/Playwright/system Chrome for ordinary previews when settings put that link class in the workbench.',
  'To use the system browser or default app, change open-target or external-block settings — chat wording alone does not override them.',
].join(' ');

function studioAgentInstructions() {
  const parts = [PATH_OUTPUT_INSTRUCTIONS];
  try {
    const { getBrowserPreferences } = require('../domains/browser/index.cjs');
    const preferences = getBrowserPreferences();
    if (preferences.linkOpenInstructAgent !== false) {
      parts.push(BROWSER_WORKBENCH_INSTRUCTIONS);
    }
  } catch {
    parts.push(BROWSER_WORKBENCH_INSTRUCTIONS);
  }
  return parts.join(' ');
}
const BUSY_POLICIES = new Set(['steer', 'followUp', 'reject']);

async function inputContent({ cwd, text, mentions, attachments, images }) {
  const blocks = [];
  const referenceBlocks = await fileReferenceContext(cwd, mentions);
  const attachedBlocks = await attachmentContext(attachments);
  const connected = [...referenceBlocks, ...attachedBlocks];
  const referenceText = connected
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('\n\n');
  const referenceImages = connected.filter((block) => block?.type === 'image');
  const prefix = String(text || '').trim();
  const body = [prefix, referenceText].filter(Boolean).join('\n\n');
  if (body) blocks.push({ type: 'text', text: body });
  blocks.push(...referenceImages);
  for (const image of Array.isArray(images) ? images : []) {
    if (image?.type === 'image' && image.data && image.mimeType) {
      blocks.push({ type: 'image', data: image.data, mimeType: image.mimeType });
    }
  }
  if (blocks.length === 0) blocks.push({ type: 'text', text: '(empty message)' });
  return blocks;
}

function busyPolicy(value) {
  return BUSY_POLICIES.has(value) ? value : 'followUp';
}

function readableReferences(text) {
  return readableRoleMentions(readableCapabilityReferences(text));
}

function submissionReferences(text, cwd, selection, role) {
  const roles = resolveProfileMentions(text, selection.tools.some(tool => tool.name === 'subagent'));
  const capabilities = resolveCapabilityReferences(roles.display, () => {
    const ids = role?.rolePrompt.skills;
    const skills = ids ? discoverSkills(cwd).skills.filter(skill => ids.includes(skillReferenceId(skill))) : undefined;
    return composerCapabilityCatalog(cwd, selection, { skills });
  });
  const readable = readableReferences(capabilities.display);
  return {
    displayText: capabilities.display, readable,
    prompt: [expandSkillCommand(readable, cwd, role?.rolePrompt.skills), capabilities.context, roles.routing].filter(Boolean).join('\n\n'),
  };
}

module.exports = {
  busyPolicy,
  inputContent,
  readableReferences,
  studioAgentInstructions,
  submissionReferences,
};
