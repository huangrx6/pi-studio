const { randomInt } = require('node:crypto');

const { rolePortraits: avatarCatalog, portraitId } = require('../../core/role-portraits.cjs');
const avatarIds = Object.keys(avatarCatalog);

function conversationAvatar(conversationId) {
  return avatarIds[Number(conversationId) % avatarIds.length];
}

function assignAvatar(agents, conversationId, chooseIndex = randomInt) {
  const counts = new Map(avatarIds.map(id => [id, 0]));
  for (const agent of Object.values(agents)) {
    const id = portraitId(agent.avatarId, conversationAvatar(agent.conversationId));
    if (agent.conversationId === conversationId) return id;
    if (counts.has(id)) counts.set(id, counts.get(id) + 1);
  }
  const minimum = Math.min(...counts.values());
  const choices = avatarIds.filter(id => counts.get(id) === minimum);
  return choices[chooseIndex(choices.length)];
}

module.exports = { assignAvatar, avatarCatalog, conversationAvatar };
