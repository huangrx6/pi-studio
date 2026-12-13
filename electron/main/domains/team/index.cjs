'use strict';

const manifests = require('./manifest.cjs');
const { createStudioTeamExtension } = require('./extension.cjs');

function create({ durable }) {
  return new Map([
    ['builtin:studio-team', createStudioTeamExtension(durable)],
  ]);
}

module.exports = {
  ...require('./team-store.cjs'),
  ...require('./team-thread-store.cjs'),
  ...require('./team-worktree.cjs'),
  ...require('./team-thread-terminal.cjs'),
  ...require('./team-thread-orchestrator.cjs'),
  ...require('./review-annotations.cjs'),
  ...require('./engines/index.cjs'),
  create,
  createStudioTeamExtension,
  manifests,
};
