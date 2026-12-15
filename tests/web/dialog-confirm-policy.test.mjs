import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDiscardConfirmCopy,
  buildSaveConfirmCopy,
  shouldConfirmSettingsSave,
} from '../../web/src/shared/settings/dialog-confirm-policy.ts';

test('shouldConfirmSettingsSave does not infer a second confirmation from localized action labels', () => {
  assert.equal(shouldConfirmSettingsSave('编辑计划', '保存更改'), false);
  assert.equal(shouldConfirmSettingsSave('新建计划', '创建计划'), false);
  assert.equal(shouldConfirmSettingsSave('添加远程主机', '保存并测试连接'), false);
  assert.equal(shouldConfirmSettingsSave('编辑端口映射', '保存并开启', { title: '立即开启映射？' }), true);
  assert.equal(shouldConfirmSettingsSave('添加插件源', '添加'), false);
  assert.equal(shouldConfirmSettingsSave('重命名会话', '保存'), false);
});

test('shouldConfirmSettingsSave automatically skips dialogs that are already confirmations or pickers', () => {
  assert.equal(shouldConfirmSettingsSave('中止本次合并？', '保存'), false);
  assert.equal(shouldConfirmSettingsSave('移除工作树？', '移入回收站'), false);
  assert.equal(shouldConfirmSettingsSave('同步预览', '确认推送'), false);
  assert.equal(shouldConfirmSettingsSave('浏览计划模板', '使用模板'), false);
  assert.equal(shouldConfirmSettingsSave('安装预览', '安装扩展'), false);
  assert.equal(shouldConfirmSettingsSave('首次连接指纹确认', '信任并继续'), false);
});

test('shouldConfirmSettingsSave respects explicit overrides and builds localized copy', () => {
  assert.equal(shouldConfirmSettingsSave('编辑计划', '保存更改', false), false);
  assert.equal(shouldConfirmSettingsSave('浏览模板', '使用模板', true), true);

  const saveCopy = buildSaveConfirmCopy('编辑计划', '保存更改');
  assert.equal(saveCopy.title, '确认保存更改？');
  assert.match(saveCopy.description, /编辑计划/);
  assert.equal(saveCopy.confirmLabel, '确认保存更改');

  const discardCopy = buildDiscardConfirmCopy('编辑远程主机');
  assert.equal(discardCopy.title, '放弃对「编辑远程主机」的修改？');
  assert.equal(discardCopy.confirmLabel, '放弃修改');
  assert.equal(discardCopy.cancelLabel, '继续编辑');
});
