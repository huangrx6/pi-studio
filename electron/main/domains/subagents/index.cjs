const { defineLazyFacade } = require('../../core/domain-facade.cjs');
const manifests = require('./manifest.cjs');

function create({ durable, piAi, chordContext }) {
  const { createSubagentExtension } = require('./extension.cjs');
  const { parentExtension, channel } = createSubagentExtension(
    durable,
    piAi,
    chordContext,
  );
  return new Map([
    ['builtin:studio-subagents', parentExtension],
    ['builtin:studio-subagent-channel', channel],
  ]);
}

module.exports = defineLazyFacade({ create, manifests }, [
  [() => require('./avatars.cjs'), [
    'assignAvatar',
    'avatarCatalog',
    'conversationAvatar',
  ]],
  [() => require('./profiles.cjs'), [
    'collectProfileMentions',
    'findSubagentProfile',
    'listSubagentProfiles',
    'removeSubagentProfile',
    'importSubagentProfile',
    'readableRoleMentions',
    'requestedProfile',
    'resolveProfileMentions',
    'roleHarness',
    'roleResources',
    'saveSubagentProfile',
  ]],
  [() => require('./execution-role.cjs'), [
    'executionRole',
    'executionThinking',
    'setExecutionRole',
  ]],
  [() => require('./model-governance.cjs'), [
    'bindProviderOwner',
    'indexExistingChildren',
    'createGovernedModels',
    'createRequestPool',
  ]],
  [() => require('./protocol.cjs'), [
    'stopParentWork',
    'createReporter',
    'queueSupervisorReply',
    'createProtocol',
    'emptyChildContext',
    'emptyRegistry',
  ]],
  [() => require('./settings.cjs'), [
    'durableSubagentsInstalled',
    'hasAvailableSubagentExtension',
    'projectOverrides',
    'saveSubagentSettings',
    'subagentBudgetSnapshot',
    'subagentSettings',
  ]],
  [() => require('./transcripts.cjs'), [
    'deleteSubagentChild',
    'listSubagentChildren',
    'openChildConversation',
    'replySubagentSupervisor',
    'resolveSubagentStatus',
    'subagentTranscript',
  ]],
  [() => require('./usage.cjs'), [
    'subagentUsage',
    'requestEstimate',
    'reserveRequest',
    'settleRequest',
  ]],
  [() => require('./worktrees.cjs'), [
    'DEFAULT_PENDING_LIMIT',
    'acquireManagedWorktree',
    'externalWorktreeStorageRoots',
    'applyManagedWorktree',
    'bindManagedWorktree',
    'cleanupManagedWorktrees',
    'completeManagedWorktree',
    'createManagedWorktree',
    'discardManagedWorktree',
    'discardManagedWorktreesForConversations',
    'inspectManagedWorktree',
    'isGitRepository',
    'listManagedWorktrees',
    'managedRoot',
    'markManagedWorktreeFailed',
    'reactivateManagedWorktree',
    'reconcileManagedWorktreesForChildren',
    'repositoryInfo',
  ]],
  [() => require('./subagent-config.cjs'), [
    'THINKING_LEVELS',
    'normalizeConfig',
    'SUBAGENT_TOOL_NAMES',
  ]],
  [() => require('./extension.cjs'), [
    'createSubagentExtension',
  ]],
]);
