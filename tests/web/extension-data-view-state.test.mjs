import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptsExtensionDataViewSnapshot,
  EXTENSION_DATA_VIEW_RETRY_DELAYS_MS,
  extensionDataViewRequestKey,
  isClosedExtensionViewInvokeError,
  isTransientExtensionDataViewError,
  nextExtensionDataViewRetryDelay,
} from '../../web/src/features/extensions/extension-data-view-state.ts';

const snapshot = (revision, text = `revision ${revision}`) => ({
  sourceId: 'project:live/metrics',
  revision,
  updatedAt: revision,
  content: [{ kind: 'text', text }],
});

test('live data ownership keys distinguish source, workspace, session, and model', () => {
  const initial = extensionDataViewRequestKey('project:live/metrics', '/a', 'one', 'model:a');
  const variants = [
    extensionDataViewRequestKey('project:live/other', '/a', 'one', 'model:a'),
    extensionDataViewRequestKey('project:live/metrics', '/b', 'one', 'model:a'),
    extensionDataViewRequestKey('project:live/metrics', '/a', 'two', 'model:a'),
    extensionDataViewRequestKey('project:live/metrics', '/a', 'one', 'model:b'),
  ];
  assert.equal(new Set([initial, ...variants]).size, 5);
  assert.equal(
    extensionDataViewRequestKey('project:live/metrics', '/a', 'one', 'model:a'),
    initial,
  );
});

test('revisions are ordered only within the same live subscription', () => {
  const current = { subscriptionId: 'subscription-a', snapshot: snapshot(5) };
  assert.equal(
    acceptsExtensionDataViewSnapshot(current, 'subscription-a', snapshot(6)),
    true,
  );
  assert.equal(
    acceptsExtensionDataViewSnapshot(current, 'subscription-a', snapshot(5, 'same revision')),
    true,
  );
  assert.equal(
    acceptsExtensionDataViewSnapshot(current, 'subscription-a', snapshot(4)),
    false,
  );
});

test('a retry with a new subscription accepts its lower revision and replaces stale data', () => {
  const stale = { subscriptionId: 'subscription-a', snapshot: snapshot(12) };
  assert.equal(
    acceptsExtensionDataViewSnapshot(stale, 'subscription-b', snapshot(1, 'fresh after retry')),
    true,
  );
  assert.equal(
    acceptsExtensionDataViewSnapshot(null, 'subscription-b', snapshot(1)),
    true,
  );
});

test('transient reload and timeout errors schedule bounded retries while permanent permission errors do not', () => {
  assert.equal(isTransientExtensionDataViewError(new Error('实时数据源不存在或所属扩展不可用')), true);
  assert.equal(isTransientExtensionDataViewError(new Error('实时数据源当前不可用')), true);
  assert.equal(isTransientExtensionDataViewError('连接超时'), true);
  assert.equal(isTransientExtensionDataViewError(new Error('扩展未声明 ui.data 权限')), false);
  assert.equal(isTransientExtensionDataViewError(new Error('实时数据源 ID 不能为空')), false);

  const transient = new Error('实时数据源不存在或所属扩展不可用');
  assert.deepEqual(
    EXTENSION_DATA_VIEW_RETRY_DELAYS_MS.map((_, index) => nextExtensionDataViewRetryDelay(transient, index)),
    [...EXTENSION_DATA_VIEW_RETRY_DELAYS_MS],
  );
  assert.equal(
    nextExtensionDataViewRetryDelay(transient, EXTENSION_DATA_VIEW_RETRY_DELAYS_MS.length),
    null,
  );
  assert.equal(nextExtensionDataViewRetryDelay(new Error('扩展未声明 ui.data 权限'), 0), null);
});

test('closed extension view invoke errors are distinguished from permission errors', () => {
  assert.equal(
    isClosedExtensionViewInvokeError(Object.assign(new Error('插件视图连接已失效，正在重新连接'), { code: 'DATA_VIEW_CLOSED' })),
    true,
  );
  assert.equal(
    isClosedExtensionViewInvokeError(new Error("Error invoking remote method 'pi:extension-view-invoke': ExtensionDataViewError: 插件视图连接已失效，正在重新连接")),
    true,
  );
  assert.equal(
    isClosedExtensionViewInvokeError(new Error('实时数据视图已关闭')),
    true,
  );
  assert.equal(
    isClosedExtensionViewInvokeError(new Error('当前窗口无权调用这个插件视图')),
    false,
  );
  assert.equal(
    isClosedExtensionViewInvokeError(new Error('扩展未声明 ui.data 权限')),
    false,
  );
  assert.equal(isTransientExtensionDataViewError(new Error('插件视图连接已失效，正在重新连接')), true);
});
