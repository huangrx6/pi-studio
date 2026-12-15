/**
 * Public domain boundary for Conversation (`electron/main/domains/conversation`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./conversation-title.cjs'), [
    'generateConversationTitleAsync',
    'temporaryTitle',
  ]],
  [() => require('./attachments.cjs'), [
    'attachmentContext',
    'attachmentSize',
    'resolveAttachmentFile',
  ]],
  [() => require('./turn-diff.cjs'), [
    'beginTurn',
    'discardTurn',
    'endTurn',
    'saveTurnDiff',
    'readTurnDiffAbsoluteFile',
    'readTurnDiffFile',
    'readTurnFilePreview',
    'resolveTurnDiffAbsoluteFile',
    'undoTurnDiff',
  ]],
  [() => require('./ipc-sessions.cjs'), [
    'interruptConversation',
    'closeExtensionDataViews',
    'closeReloadableExtensionDataViews',
  ]],
  [() => require('./conversation-assets.cjs'), [
    'bindConversationUploads',
  ]],
  [() => require('./conversation-asset-archive.cjs'), [
    'startAssetArchive',
    'waitForAssetArchive',
  ]],
  [() => require('./conversation-file-cleanup.cjs'), [
    'flushConversationFileCleanup',
    'queueConversationFileCleanup',
  ]],
]);
