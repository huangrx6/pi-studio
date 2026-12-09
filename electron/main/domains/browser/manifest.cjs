const { builtinToolContributions } = require('../tools/builtin-tool-contributions.cjs');

module.exports = Object.freeze([
  {
    id: 'studio-browser-tools',
    tier: 'system',
    name: 'Studio 浏览器',
    version: '1.3.0',
    description: '在工作台内嵌浏览器中打开、阅读并受控操作网页。',
    runtimeName: 'studio-browser-tools',
    runtimeNames: ['studio-browser-tools'],
    permissions: ['agent.tools'],
    requires: ['builtin:studio-permissions'],
    contributes: {
      tools: builtinToolContributions([
        'browser_tabs', 'browser_open', 'browser_navigate', 'browser_snapshot', 'browser_discover_fields', 'browser_extract', 'browser_extract_pages', 'browser_screenshot', 'browser_inspect',
        'browser_click', 'browser_hover', 'browser_type', 'browser_press', 'browser_drag',
        'browser_scroll', 'browser_wait', 'browser_select', 'browser_batch', 'browser_viewport', 'browser_ask_user',
        'browser_console', 'browser_network',
        'browser_dialog', 'browser_download', 'browser_highlight', 'browser_evaluate', 'browser_cdp', 'browser_external',
      ]),
    },
  },
]);
