/**
 * 长任务续跑守卫必须能看见续跑轮次。
 *
 * 续跑提示在转写区里被隐藏，`entryToMessages` 会把它投影成空数组；守卫如果只看
 * 投影后的消息，就永远统计不到续跑次数，`maxContinuations` / `maxStalledContinuations`
 * 两道刹车都会失效。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-lt-guard-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { isLongTaskContinuationEntry } = require('../../electron/main/runtime/conversations.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('a hidden continuation prompt is detected on the raw entry', () => {
  // 真实形状：续跑提示只存在于 entry.model，投影后为 0 条消息。
  const continuation = {
    kind: 'pi.user',
    model: [{ role: 'user', content: '[studio-long-task-continuation] 继续推进目标' }],
  };
  assert.equal(isLongTaskContinuationEntry(continuation), true);

  assert.equal(
    isLongTaskContinuationEntry({ kind: 'pi.user', model: [{ role: 'user', content: '普通用户消息' }] }),
    false,
  );
  assert.equal(isLongTaskContinuationEntry({ kind: 'pi.assistant', model: [] }), false);
  assert.equal(isLongTaskContinuationEntry({ kind: 'pi.user' }), false);
  assert.equal(isLongTaskContinuationEntry(undefined), false);
});
