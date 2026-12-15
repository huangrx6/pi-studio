'use strict';

// Local fallback only describes the reply workflow. It cannot infer a safe outcome
// or a recommendation from the order or wording of model-provided choices.
function buildDecisionMicroDiagrams(input = {}) {
  const question = typeof input?.question === 'string' ? input.question.slice(0, 160) : '';
  const options = Array.isArray(input?.options) ? input.options.filter(o => typeof o === 'string' && o.trim()).slice(0, 7) : [];
  return {
    question,
    generatedAt: Date.now(),
    fallback: true,
    diagrams: options.map(option => ({
      option,
      recommended: false,
      tagline: '发送回复后恢复执行',
      nodes: [
        { id: 'reply', kind: 'box', label: option === '由智能体决定并继续' ? '委托选择' : '发送回复' },
        { id: 'resume', kind: 'box', label: '继续执行' },
      ],
      edges: [{ from: 'reply', to: 'resume', label: '然后' }],
    })),
  };
}

module.exports = { buildDecisionMicroDiagrams };
