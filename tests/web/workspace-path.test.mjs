import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactWorkspaceParent, shortenHomePath } from '../../web/src/shared/lib/workspace-path.ts';

test('shortenHomePath collapses macOS, Linux, and Windows user home directories to ~', () => {
  assert.equal(
    shortenHomePath('/Users/huangrx6/Documents/workspace/project-personal/pi-studio'),
    '~/Documents/workspace/project-personal/pi-studio',
  );
  assert.equal(shortenHomePath('/home/alice/code/app/'), '~/code/app');
  assert.equal(shortenHomePath('C:\\Users\\Bob\\Projects\\demo'), '~/Projects/demo');
  assert.equal(shortenHomePath('/opt/srv/app'), '/opt/srv/app');
});

test('compactWorkspaceParent shows concise parent directory without repeating project name', () => {
  assert.equal(
    compactWorkspaceParent('/Users/huangrx6/Documents/workspace/project-personal/pi-studio', 'pi-studio'),
    'project-personal',
  );
  assert.equal(
    compactWorkspaceParent('/Users/huangrx6/Documents/workspace/project-company/人人一个智能体', '人人一个智能体'),
    'project-company',
  );
  assert.equal(
    compactWorkspaceParent('/Users/huangrx6/pi-studio', 'pi-studio'),
    '~',
  );
});

test('compactWorkspaceParent expands extra segments when sibling workspaces collide on name and parent', () => {
  const siblings = [
    { cwd: '/Users/alice/work/client-a/web/app', name: 'app' },
    { cwd: '/Users/alice/work/client-b/web/app', name: 'app' },
    { cwd: '/Users/alice/personal/pi-studio', name: 'pi-studio' },
  ];
  assert.equal(compactWorkspaceParent(siblings[0].cwd, siblings[0].name, siblings), 'client-a/web');
  assert.equal(compactWorkspaceParent(siblings[1].cwd, siblings[1].name, siblings), 'client-b/web');
  assert.equal(compactWorkspaceParent(siblings[2].cwd, siblings[2].name, siblings), 'personal');
});
