const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/** 在主进程之外加载 preload，用假 electron 捕获暴露出来的 piApi。 */
function loadPreload() {
  const filename = path.join(__dirname, '../../electron/preload/index.cjs');
  const source = fs.readFileSync(filename, 'utf8');
  const handlers = new Map();
  let api;
  const ipcRenderer = {
    on: (channel, handler) => {
      const list = handlers.get(channel) ?? [];
      list.push(handler);
      handlers.set(channel, list);
    },
    invoke: async () => ({}),
    send: () => {},
  };
  vm.runInNewContext(source, {
    module: { exports: {} },
    exports: {},
    process,
    require: (name) => (name === 'electron'
      ? {
        contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
        ipcRenderer,
      }
      : require(name)),
  }, { filename });
  const emit = (channel, payload) => {
    for (const handler of handlers.get(channel) ?? []) handler({}, payload);
  };
  return { api, emit };
}

test('navigation events fired before workspaceReady are queued in order', () => {
  const { api, emit } = loadPreload();
  const opened = [];
  const settings = [];
  api.onOpenSession((payload) => opened.push(payload));
  api.onOpenSettings((payload) => settings.push(payload));

  // 启动屏淡出前连点两个会话，再点一次设置：三条都要送达，不能被后面的覆盖。
  emit('pi:open-session', { id: 'first' });
  emit('pi:open-settings', { page: 'models' });
  emit('pi:open-session', { id: 'second' });
  assert.deepEqual(opened, []);
  assert.deepEqual(settings, []);

  api.workspaceReady();

  assert.deepEqual(opened, [{ id: 'first' }, { id: 'second' }]);
  assert.deepEqual(settings, [{ page: 'models' }]);
});

test('navigation events after workspaceReady are delivered immediately', () => {
  const { api, emit } = loadPreload();
  const opened = [];
  api.onOpenSession((payload) => opened.push(payload));
  api.workspaceReady();
  emit('pi:open-session', { id: 'late' });
  assert.deepEqual(opened, [{ id: 'late' }]);
});

test('unsubscribed listeners do not receive queued events', () => {
  const { api, emit } = loadPreload();
  const opened = [];
  const off = api.onOpenSession((payload) => opened.push(payload));
  emit('pi:open-session', { id: 'dropped' });
  off();
  api.workspaceReady();
  assert.deepEqual(opened, []);
});
