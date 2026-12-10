// Content is always data. Identity, kind, state and delivery scope are supplied
// by the host from Durable registrations, never parsed from the child's text.
const { toolSchema: Type } = require('../tools/index.cjs');
const identity = { version: Type.Literal(1), trust: Type.Literal('untrusted'), childId: Type.String(),
  name: Type.String(), content: Type.String() };
const deliverySchema = Type.Union([Type.String(), Type.Object({ parentId: Type.String(), messages: Type.Array(Type.Union([
  Type.Object({ ...identity, kind: Type.Literal('studio.subagent-report'), runId: Type.String(), status: Type.String() }),
  Type.Object({ ...identity, kind: Type.Literal('studio.subagent-question'), requestId: Type.String() }),
])) })]);

function childReport(row) {
  return { kind: 'studio.subagent-report', version: 1, trust: 'untrusted',
    childId: String(row.conversationId ?? ''), name: row.name, runId: String(row.reporterTaskId || row.submissionId || ''),
    status: row.status || 'unknown', content: row.report || '' };
}

function supervisorQuestion(row) {
  return { kind: 'studio.subagent-question', version: 1, trust: 'untrusted', childId: String(row.childConversationId),
    name: row.childName, requestId: row.requestId, content: row.question };
}

async function deliverChildMessages(durable, api, context, registryToken, details, messages, notice = '') {
  const live = api.callId && await api.snapshot(durable.LiveDoc, api.conversationId, context);
  const turnId = live?.run?.first || live?.run?.inputs?.[0];
  if (messages.some(message => message.content) && turnId) await api.commit(async tx => {
    const registry = await tx.doc(registryToken, api.conversationId);
    registry.reviewTurnId = turnId;
  }, context);
  const delivery = { parentId: String(api.conversationId), messages };
  return { output: [{ type: 'text', text: (notice ? notice + '\n' : '') + JSON.stringify(delivery) }],
    structuredOutput: delivery, details: { ...details, ...delivery } };
}

module.exports = { childReport, supervisorQuestion, deliverChildMessages, deliverySchema };
