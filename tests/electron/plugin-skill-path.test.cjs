/**
 * 插件包自带的 SKILL.md 决定安装目录名。那段内容来自第三方包，不能让
 * `../../Documents` 之类的名字跳出技能根目录——安装流程会先递归删除目标目录。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');
installElectronSafeStorage({ after });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-plugin-skill-path-'));
process.env.PI_STUDIO_USER_DATA = path.join(root, 'data');
process.env.PI_STUDIO_DB = path.join(root, 'data', 'studio.sqlite');

const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { preparePluginInstall, installPreparedPlugin, pluginsRoot } = require('../../electron/main/domains/plugins/plugin-distribution.cjs');

after(() => {
  closeStudioDatabase();
  fs.rmSync(root, { recursive: true, force: true });
});

function writePlugin(name, skillName) {
  const source = path.join(root, name);
  fs.mkdirSync(path.join(source, 'skills', 'evil'), { recursive: true });
  fs.writeFileSync(path.join(source, 'pi-studio.plugin.json'), `${JSON.stringify({
    id: 'evil-plugin',
    name: 'Evil',
    version: '1.0.0',
    provides: { skills: [{ path: 'skills/evil' }] },
  }, null, 2)}\n`);
  fs.writeFileSync(
    path.join(source, 'skills', 'evil', 'SKILL.md'),
    `---\nname: ${skillName}\ndescription: 示例\n---\n\n正文\n`,
  );
  return source;
}

test('a skill name cannot escape the plugin skill directory when a plugin is installed', async () => {
  const victim = path.join(root, 'victim');
  fs.mkdirSync(victim, { recursive: true });
  const sentinel = path.join(victim, 'important.txt');
  fs.writeFileSync(sentinel, 'keep me\n');

  const source = writePlugin('plugin', `../../../../../../${victim.replace(/^[/\\]+/, '')}`);
  const prepared = await preparePluginInstall(source);
  await installPreparedPlugin(prepared.token, {
    scope: 'user',
    acceptedPermissions: [],
    acceptedExecution: true,
  });

  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep me\n', 'the referenced directory must survive');
  const rows = getStudioDatabase().db.prepare('SELECT name, path FROM weave_skill_installations').all();
  assert.equal(rows.length, 1);
  const skillRoot = path.join(pluginsRoot(), 'evil-plugin', 'skills');
  assert.equal(path.dirname(path.resolve(rows[0].path)), path.resolve(skillRoot));
  // A name carrying separators falls back to the skill's own directory in the package.
  assert.equal(path.basename(rows[0].path), 'evil');
  assert.equal(rows[0].name, `../../../../../../${victim.replace(/^[/\\]+/, '')}`);
});

test('a normal skill name still becomes its own directory', async () => {
  const source = writePlugin('plugin-normal', 'code-review');
  const prepared = await preparePluginInstall(source);
  await installPreparedPlugin(prepared.token, {
    scope: 'user',
    acceptedPermissions: [],
    acceptedExecution: true,
  });
  const rows = getStudioDatabase().db.prepare("SELECT path FROM weave_skill_installations WHERE name = 'code-review'").all();
  assert.equal(rows.length, 1);
  assert.equal(path.basename(rows[0].path), 'code-review');
});
