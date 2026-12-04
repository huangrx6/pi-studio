const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const test = require('node:test');

test('desktop stream coalesces previews per subscriber and preserves event boundaries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entry = require.resolve('../../electron/main/domains/conversation/ipc-sessions.cjs');
  const handlers = new Map();
  const subscribers = new Map();
  const received = [];
  let delayedSubscription;
  const windows = [1, 2, 3].map(id => Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    send(channel, event) {
      if (channel === 'pi:conversation-event') received.push([id, event.type, event.revision]);
    },
  }));
  const electron = {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    webContents: { getAllWebContents: () => windows },
  };
  const conversations = {
    async subscribeConversation(_id, owner, emit) {
      const delay = delayedSubscription;
      delayedSubscription = undefined;
      if (delay) await delay;
      subscribers.set(owner, emit);
      return {};
    },
    async stopConversationWatch(_id, owner) { subscribers.delete(owner); },
  };
  const load = Module._load;
  const stub = t.mock.method(Module, '_load', function(request, parent, isMain) {
    if (parent?.filename === entry) {
      if (request === 'electron') return electron;
      if (request === '../../runtime/conversations.cjs') return conversations;
    }
    return load.call(this, request, parent, isMain);
  });
  const { registerConversationIpc } = require(entry);
  stub.mock.restore();
  registerConversationIpc();

  const id = 'conversation';
  const subscribe = handlers.get('pi:conversation-subscribe');
  await Promise.all([
    subscribe({ sender: windows[0] }, id),
    subscribe({ sender: windows[1] }, id),
  ]);

  function publish(type, revision) {
    for (const emit of subscribers.values()) emit({ type, revision, conversationId: id });
  }
  publish('assistant.updated', 1);
  publish('assistant.updated', 2);
  publish('assistant.updated', 3);
  assert.deepEqual(received, [[1, 'assistant.updated', 1], [2, 'assistant.updated', 1]]);
  publish('assistant.completed', 4);
  t.mock.timers.tick(33);
  assert.deepEqual(received.slice(2), [
    [1, 'assistant.updated', 3], [1, 'assistant.completed', 4],
    [2, 'assistant.updated', 3], [2, 'assistant.completed', 4],
  ]);

  publish('assistant.updated', 5);
  publish('assistant.updated', 6);
  await handlers.get('pi:conversation-unsubscribe')({ sender: windows[0] }, id);
  t.mock.timers.tick(33);
  assert.deepEqual(received.slice(6), [
    [1, 'assistant.updated', 5], [2, 'assistant.updated', 5], [2, 'assistant.updated', 6],
  ]);
  publish('assistant.updated', 7);
  publish('transcript.appended', 8);
  publish('assistant.updated', 9);
  publish('assistant.updated', 10);
  windows[1].emit('destroyed');
  t.mock.timers.tick(33);
  assert.deepEqual(received.slice(9), [
    [2, 'assistant.updated', 7], [2, 'transcript.appended', 8], [2, 'assistant.updated', 9],
  ]);
  assert.equal(subscribers.size, 0);

  let finishDelayed;
  delayedSubscription = new Promise(resolve => { finishDelayed = resolve; });
  const sender = windows[0];
  const earlier = subscribe({ sender }, id);
  const unsubscribe = handlers.get('pi:conversation-unsubscribe')({ sender }, id);
  await subscribe({ sender }, id);
  finishDelayed();
  await Promise.all([earlier, unsubscribe]);
  publish('assistant.updated', 11);
  assert.deepEqual(received.slice(12), [[1, 'assistant.updated', 11]]);
  assert.equal(subscribers.size, 1);
  await handlers.get('pi:conversation-unsubscribe')({ sender }, id);
});
