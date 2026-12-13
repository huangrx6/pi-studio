import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_NAVIGATION_STATE,
  NAVIGATION_STORAGE_KEY,
  parseSavedNavigation,
  readCachedNavigation,
  resolveTeamRouteForWorkspaces,
  writeCachedNavigation,
} from '../../web/src/shell/layout/navigation-persistence.ts';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
  };
}

test('readCachedNavigation returns defaults on empty or corrupt storage', () => {
  assert.deepEqual(readCachedNavigation(memoryStorage()), DEFAULT_NAVIGATION_STATE);
  assert.deepEqual(
    readCachedNavigation(memoryStorage({ [NAVIGATION_STORAGE_KEY]: '{not-json' })),
    DEFAULT_NAVIGATION_STATE,
  );
  assert.deepEqual(
    readCachedNavigation(memoryStorage({
      [NAVIGATION_STORAGE_KEY]: JSON.stringify({
        section: 'unknown',
        teamRoute: { view: 'invalid' },
        pluginSection: 'nope',
        plansView: 'nope',
        hostsView: 'nope',
        mobileView: 'nope',
      }),
    })),
    DEFAULT_NAVIGATION_STATE,
  );
});

test('writeCachedNavigation and readCachedNavigation roundtrip every v2.0 section and thread route', () => {
  const storage = memoryStorage();
  const saved = writeCachedNavigation({
    section: 'team',
    teamRoute: { view: 'thread', cwd: '/repo/alpha', threadId: 'th-42', tab: 'diff' },
    pluginSection: 'skills',
    plansView: 'runs',
    hostsView: 'tunnels',
    mobileView: 'devices',
  }, storage);
  assert.equal(saved, true);

  assert.deepEqual(readCachedNavigation(storage), {
    section: 'team',
    teamRoute: { view: 'thread', cwd: '/repo/alpha', threadId: 'th-42', tab: 'diff' },
    pluginSection: 'skills',
    plansView: 'runs',
    hostsView: 'tunnels',
    mobileView: 'devices',
  });
});

test('parseSavedNavigation migrates legacy v1 routes and validates v2.0 thread routes', () => {
  assert.deepEqual(parseSavedNavigation({
    section: 'team',
    teamRoute: { view: 'board', cwd: '/repo/a' },
  }), {
    section: 'team',
    teamRoute: { view: 'inbox', cwd: '/repo/a' },
  });

  assert.deepEqual(parseSavedNavigation({
    section: 'team',
    teamRoute: { view: 'workspace', cwd: '/repo/a', roomId: 'room-1' },
  }), {
    section: 'team',
    teamRoute: { view: 'inbox', cwd: '/repo/a' },
  });

  assert.deepEqual(parseSavedNavigation({
    section: 'team',
    teamRoute: { view: 'templates' },
  }), {
    section: 'team',
    teamRoute: { view: 'members', subview: 'templates' },
  });

  assert.deepEqual(parseSavedNavigation({
    section: 'team',
    teamRoute: { view: 'thread', cwd: '/repo/a', threadId: 'th-9', tab: 'terminal' },
  }), {
    section: 'team',
    teamRoute: { view: 'thread', cwd: '/repo/a', threadId: 'th-9', tab: 'terminal' },
  });

  // Incomplete thread route is rejected cleanly.
  assert.deepEqual(parseSavedNavigation({
    section: 'team',
    teamRoute: { view: 'thread', cwd: '/repo/a' },
  }), {
    section: 'team',
  });
});

test('resolveTeamRouteForWorkspaces keeps valid threads and falls back deleted workspaces to inbox', () => {
  const workspaces = [
    { cwd: '/repo/a' },
    { cwd: '/repo/b' },
  ];

  assert.deepEqual(
    resolveTeamRouteForWorkspaces({ view: 'thread', cwd: '/repo/a', threadId: 'th-2' }, workspaces),
    { view: 'thread', cwd: '/repo/a', threadId: 'th-2' },
  );

  assert.deepEqual(
    resolveTeamRouteForWorkspaces({ view: 'new', cwd: '/repo/b' }, workspaces),
    { view: 'new', cwd: '/repo/b' },
  );

  // Deleted workspace falls back safely to inbox.
  assert.deepEqual(
    resolveTeamRouteForWorkspaces({ view: 'thread', cwd: '/repo/deleted', threadId: 'th-1' }, workspaces),
    { view: 'inbox' },
  );
  assert.deepEqual(
    resolveTeamRouteForWorkspaces({ view: 'members', subview: 'templates' }, workspaces),
    { view: 'members', subview: 'templates' },
  );
});
