import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  estimateMessageChars,
  extractSystemPromptSections,
  isToolOnlyContextMessage,
  messageToolCallNames,
} from '../../web/src/shared/ui/request-trace-sections.ts';

test('extractSystemPromptSections groups multiple blocks and concatenated XML tags with readable titles', () => {
  const sections = extractSystemPromptSections([
    {
      index: 0,
      role: 'system',
      content: [
        { type: 'text', text: 'You are Pi Studio, an expert coding agent.' },
        { type: 'text', text: '<mcp_servers>\n- mcp__context7\n</mcp_servers>\n\n<studio-browser-open>\nBrowser rules\n</studio-browser-open>' },
        { type: 'text', text: 'Engineering rules:\n- Read before edit.' },
        { type: 'text', text: '## 一、语言偏好\n默认使用简体中文回答。' },
      ],
    },
    {
      index: 1,
      role: 'user',
      content: [{ type: 'text', text: 'ignored non-system message' }],
    },
  ]);

  assert.equal(sections.length, 5);
  assert.deepEqual(
    sections.map((s) => [s.category, s.title]),
    [
      ['身份', '编码身份与核心原则'],
      ['MCP', 'MCP 服务目录'],
      ['工具', '浏览器工具规范'],
      ['规则', '工程编码规则'],
      ['附加指令', '一、语言偏好'],
    ],
  );
  assert.ok(sections.every((s) => s.chars > 0 && s.preview.length > 0));
});

test('context helpers separate dialogue vs tool-only turns and summarize tool calls', () => {
  const userMsg = { index: 1, role: 'user', content: [{ type: 'text', text: '请帮我查一下架构' }] };
  const assistantToolMsg = {
    index: 2,
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: '先搜索文件' },
      { type: 'toolCall', id: 'tc1', name: 'grep', arguments: { pattern: 'foo' } },
      { type: 'toolCall', id: 'tc2', name: 'read', arguments: { path: 'a.ts' } },
      { type: 'toolCall', id: 'tc3', name: 'read', arguments: { path: 'b.ts' } },
    ],
  };
  const toolResMsg = { index: 3, role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: 'ok' }] };
  const assistantReplyMsg = {
    index: 4,
    role: 'assistant',
    content: [{ type: 'text', text: '已查明根因。' }],
  };

  assert.equal(isToolOnlyContextMessage(userMsg), false);
  assert.equal(isToolOnlyContextMessage(assistantToolMsg), true);
  assert.equal(isToolOnlyContextMessage(toolResMsg), true);
  assert.equal(isToolOnlyContextMessage(assistantReplyMsg), false);
  assert.deepEqual(messageToolCallNames(assistantToolMsg), ['grep', 'read']);
  assert.ok(estimateMessageChars(assistantToolMsg) > 20);
});
