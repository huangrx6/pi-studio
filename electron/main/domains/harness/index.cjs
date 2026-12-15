const { defineLazyFacade } = require('../../core/domain-facade.cjs');
const manifests = require('./manifest.cjs');

function create({ durable }) {
  const { createStudioHarnessExtension } = require('./extension.cjs');
  return new Map([
    ['builtin:studio-harness', createStudioHarnessExtension(durable)],
  ]);
}

module.exports = defineLazyFacade({ create, manifests }, [
  [() => require('./extension.cjs'), [
    'CODING_RULES',
    'PREAMBLE',
    'TOOL_GUIDANCE',
    'addendumText',
    'agentInstructionFiles',
    'createStudioHarnessExtension',
    'cwdText',
    'globalInstructionFile',
    'projectContext',
    'projectInstructionFiles',
    'projectRoot',
    'renderSection',
    'repositoryDocs',
    'sectionOverride',
    'toolGuidance',
  ]],
  [() => require('./context-policy.cjs'), [
    'autoCompactOverrides',
    'DEFAULT_AUTO_COMPACT_PERCENT',
    'autoCompactReserveTokens',
    'normalizeAutoCompactPercent',
  ]],
]);
