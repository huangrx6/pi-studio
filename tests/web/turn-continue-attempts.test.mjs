import assert from 'node:assert/strict';
import test from 'node:test';

const { partitionAssistantAttempts } = await import('../../web/src/features/conversation/transcript/turn-content.ts');

test('single trailing aborted message stays in activeMessages with identity preserved', () => {
  const messages = [
    {
      role: 'assistant',
      stopReason: 'aborted',
      sourceIndex: 10,
      content: [{ type: 'thinking', thinking: '正在思考…' }],
      timestamp: 100,
    },
  ];
  const result = partitionAssistantAttempts(messages);
  assert.equal(result.activeMessages, messages);
  assert.deepEqual(result.supersededAttempts, []);
});

test('superseded aborted and error drafts fold separately while preserving completed toolUse turns', () => {
  const toolRound = {
    role: 'assistant',
    stopReason: 'toolUse',
    sourceIndex: 11,
    content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } }],
    timestamp: 100,
  };
  const abortedDraft = {
    role: 'assistant',
    stopReason: 'aborted',
    sourceIndex: 12,
    content: [
      { type: 'thinking', thinking: '被中断的思考草稿' },
      { type: 'text', text: '被中断的正文草稿' },
    ],
    timestamp: 101,
  };
  const emptyErrorDraft = {
    role: 'assistant',
    stopReason: 'error',
    sourceIndex: 13,
    content: [{ type: 'thinking', thinking: '   ' }],
    timestamp: 102,
  };
  const finalAnswer = {
    role: 'assistant',
    stopReason: 'stop',
    sourceIndex: 14,
    content: [{ type: 'text', text: '最终成功回答' }],
    timestamp: 103,
  };

  const result = partitionAssistantAttempts([toolRound, abortedDraft, emptyErrorDraft, finalAnswer]);
  assert.deepEqual(result.activeMessages, [toolRound, finalAnswer]);
  assert.equal(result.supersededAttempts.length, 1);
  assert.deepEqual(result.supersededAttempts[0], {
    key: '12-1',
    stopReason: 'aborted',
    thinking: ['被中断的思考草稿'],
    text: '被中断的正文草稿',
    timestamp: 101,
  });
});
