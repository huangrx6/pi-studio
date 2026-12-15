/**
 * Public domain boundary for Appearance (`electron/main/domains/appearance`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./completion-sound.cjs'), [
    'playCompletionSound',
  ]],
  [() => require('./theme.cjs'), [
    'resolveWindowAppearance',
    'scopedTypography',
    'themeBackground',
  ]],
  [() => require('./background.cjs'), [
    'chooseBackgroundMedia',
    'removeBackgroundMedia',
  ]],
]);
