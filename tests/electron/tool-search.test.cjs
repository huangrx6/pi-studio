const assert = require('node:assert/strict');
const test = require('node:test');

const { wrapToolSearchExtension } = require('../../electron/main/domains/tools/index.cjs');

test('tool_search reports already-loaded plugin tools instead of saying no matching tools found', async () => {
  const { createToolSearchExtension } = await import('@earendil-works/pi-durable/tool-search');
  const wrapped = wrapToolSearchExtension(createToolSearchExtension());
  const toolSearch = wrapped.tools.find((tool) => tool.name === 'tool_search');
  assert.ok(toolSearch);

  const offered = [
    toolSearch,
    {
      name: 'excalidraw_draw',
      description: '画图默认首选：自动打开当前会话工具面板画布并实时逐笔绘制。',
      parameters: { type: 'object', properties: {} },
    },
    {
      name: 'excalidraw_read',
      description: '查看当前会话的画板清单、活动画板版本、节点及其连线。',
      parameters: { type: 'object', properties: {} },
    },
  ];
  const deferred = [
    {
      name: 'mcp__docs__search',
      description: 'Search product documentation.',
      parameters: { type: 'object', properties: {} },
    },
  ];
  const api = {
    async agent() {
      return { tools: offered, deferred };
    },
  };

  // Exact plugin tool name lookup: must tell the model it is already callable right now.
  const exact = await toolSearch.execute({ query: 'excalidraw_draw' }, api, {});
  assert.equal(exact.control, undefined);
  assert.deepEqual(exact.details.loaded, []);
  assert.deepEqual(exact.details.alreadyAvailable, ['excalidraw_draw', 'excalidraw_read']);
  assert.match(exact.output[0].text, /ALREADY loaded and directly callable right now/);
  assert.match(exact.output[0].text, /excalidraw_draw/);

  // Chinese intent query matching an already-loaded tool's description.
  const chinese = await toolSearch.execute({ query: '画图 画布' }, api, {});
  assert.equal(chinese.control, undefined);
  assert.deepEqual(chinese.details.alreadyAvailable, ['excalidraw_draw']);
  assert.match(chinese.output[0].text, /excalidraw_draw/);

  // Deferred MCP tool lookup continues to load via control.addTools.
  const mcp = await toolSearch.execute({ query: 'documentation search' }, api, {});
  assert.deepEqual(mcp.control, { addTools: ['mcp__docs__search'] });
  assert.deepEqual(mcp.details.loaded, ['mcp__docs__search']);
  assert.match(mcp.output[0].text, /Loaded 1 tool/);

  // Non-existent tool reports clearly that neither deferred nor loaded tools matched.
  const missing = await toolSearch.execute({ query: 'totally_nonexistent_xyz' }, api, {});
  assert.equal(missing.control, undefined);
  assert.deepEqual(missing.details.loaded, []);
  assert.deepEqual(missing.details.alreadyAvailable, []);
  assert.match(missing.output[0].text, /No matching deferred or currently loaded tools found/);
});
