'use strict';

const rolePortraits = Object.freeze(require('../../../assets/settings/agent-avatars.json'));
const defaultPortrait = Object.keys(rolePortraits)[0];

function portraitId(id, fallback = defaultPortrait) {
  return Object.hasOwn(rolePortraits, id) ? id : fallback;
}

module.exports = { rolePortraits, portraitId, defaultPortrait };
