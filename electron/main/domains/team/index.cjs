const manifests = require('./manifest.cjs');
const { createStudioTeamExtension } = require('./extension.cjs');

function create({ durable }) {
  return new Map([
    ['builtin:studio-team', createStudioTeamExtension(durable)],
  ]);
}

module.exports = {
  ...require('./team-project.cjs'),
  ...require('./team-store.cjs'),
  ...require('./team-worktree.cjs'),
  ...require('./team-orchestrator.cjs'),
  ...require('./team-terminal-wall.cjs'),
  ...require('./review-annotations.cjs'),
  ...require('./team-mailbox.cjs'),
  ...require('./team-attention.cjs'),
  ...require('./team-fanout.cjs'),
  ...require('./engines/index.cjs'),
  create,
  createStudioTeamExtension,
  manifests,
};
