/**
 * Public domain boundary for Conversation (`electron/main/domains/conversation`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./conversation-title.cjs'), [
    'generateConversationTitleAsync',
  ]],
  [() => require('./attachments.cjs'), [
    'resolveAttachmentFile',
  ]],
  [() => require('./turn-diff.cjs'), [
    'readTurnDiffAbsoluteFile',
    'readTurnDiffFile',
    'readTurnFilePreview',
    'resolveTurnDiffAbsoluteFile',
    'undoTurnDiff',
  ]],
]);
