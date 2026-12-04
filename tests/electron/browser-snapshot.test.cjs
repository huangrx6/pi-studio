const assert = require('node:assert/strict');
const test = require('node:test');

const { trimSnapshot } = require('../../electron/main/domains/browser/service/snapshot.cjs');

test('trimSnapshot keeps small payloads intact', () => {
  const snapshot = trimSnapshot({
    url: 'https://example.com',
    title: 'Example',
    refs: { e1: { role: 'button', name: 'OK' } },
    tree: [{ ref: 'e1', role: 'button', name: 'OK' }],
    omittedCount: 0,
  }, 12_000);
  assert.equal(snapshot.truncated, false);
  assert.equal(snapshot.url, 'https://example.com');
  assert.equal(snapshot.refs.e1.name, 'OK');
  assert.ok(snapshot.charCount > 0);
});

test('trimSnapshot compacts oversized trees', () => {
  const refs = {};
  const tree = [];
  for (let i = 1; i <= 120; i += 1) {
    const ref = `e${i}`;
    refs[ref] = { role: 'link', name: `Item ${i} ${'x'.repeat(80)}`, value: 'y'.repeat(80) };
    tree.push({ ref, role: 'link', name: refs[ref].name, children: [{ ref: `${ref}c`, role: 'text', name: 'child' }] });
  }
  const snapshot = trimSnapshot({ url: 'https://example.com/long', title: 'Long', refs, tree, omittedCount: 10 }, 4_000);
  assert.equal(snapshot.truncated, true);
  assert.ok(snapshot.charCount <= 4_000);
  assert.ok(Object.keys(snapshot.refs).length <= 80);
  assert.ok(Array.isArray(snapshot.warnings));
  assert.ok(snapshot.warnings.some((item) => /truncat|compact/i.test(item)));
});

const {
  buildSnapshotScript,
  clearTabOutline,
  computeTabOutlineDelta,
  diffSnapshotOutlines,
  formatSnapshotOutline,
} = require('../../electron/main/domains/browser/service/snapshot.cjs');

test('buildSnapshotScript compiles valid JS across all modes and options', () => {
  const domLite = buildSnapshotScript({ mode: 'dom_lite', maxNodes: 50 });
  assert.doesNotThrow(() => new Function(domLite), 'dom_lite script must be valid JS');
  assert.match(domLite, /data-pi-ref/);
  assert.match(domLite, /iframe:cross-origin omitted/);
  assert.match(domLite, /shadowRoot/);

  const a11y = buildSnapshotScript({ mode: 'a11y', maxNodes: 50, viewportOnly: true, selector: 'main' });
  assert.doesNotThrow(() => new Function(a11y), 'a11y viewportOnly script must be valid JS');
  assert.match(a11y, /mode === 'a11y'/);
  assert.match(a11y, /a11yInteresting|tabIndex/);
  assert.match(a11y, /viewportOnly = true/);

  const textMode = buildSnapshotScript({ mode: 'text', maxChars: 6000, viewportOnly: true, selector: 'article' });
  assert.doesNotThrow(() => new Function(textMode), 'text mode script must be valid JS');
  assert.match(textMode, /mode: 'text'/);
  assert.match(textMode, /formatTable/);

  const nonStamping = buildSnapshotScript({ mode: 'dom_lite', stampRefs: false });
  assert.doesNotThrow(() => new Function(nonStamping), 'non-stamping script must be valid JS');
  assert.match(nonStamping, /stampRefs = false/);
  assert.match(nonStamping, /el\.tagName === 'OPTION' && el\.selected/);
  assert.match(nonStamping, /aria-hidden/);
  assert.match(nonStamping, /aria-labelledby/);
  assert.match(nonStamping, /isClickablePointerLeaf/);

  const preserved = buildSnapshotScript({ mode: 'dom_lite', preserveRefs: true, viewportOnly: true });
  assert.doesNotThrow(() => new Function(preserved), 'preserveRefs script must be valid JS');
  assert.match(preserved, /preserveRefs = true/);
  assert.match(preserved, /__piSnapshotRefs/);

  const interactive = buildSnapshotScript({ mode: 'dom_lite', interactiveOnly: true });
  assert.doesNotThrow(() => new Function(interactive), 'interactiveOnly script must be valid JS');
  assert.match(interactive, /interactiveOnly = true/);
  assert.match(interactive, /checkVisibility/);
});

test('snapshot diffs start over when capture scope or the document changes', (t) => {
  const tabId = 'tab_diff_scope';
  t.after(() => clearTabOutline(tabId));
  const url = 'https://a.test/';
  const outline = '- button "Save" [e8]';

  assert.equal(computeTabOutlineDelta(tabId, url, outline, 'revision-1:interactive').mode, 'full');
  assert.equal(computeTabOutlineDelta(tabId, url, outline, 'revision-1:viewport').mode, 'full');
  assert.equal(computeTabOutlineDelta(tabId, url, outline, 'revision-1:viewport').mode, 'unchanged');
  assert.equal(computeTabOutlineDelta(tabId, url, outline, 'revision-2:viewport').mode, 'full');
});

test('formatSnapshotOutline produces compact single-pass outline without duplicating refs JSON', () => {
  const outline = formatSnapshotOutline({
    refs: {
      e1: { role: 'heading', name: 'field-sizing' },
      e2: { role: 'textbox', name: 'Search', value: 'css', states: ['required'] },
      e3: { role: 'button', name: 'Go', states: ['disabled'] },
    },
    tree: [{
      role: 'group',
      children: [
        { ref: 'e1', role: 'heading', name: 'field-sizing' },
        { ref: 'e2', role: 'textbox', name: 'Search', value: 'css', states: ['required'] },
        { ref: 'e3', role: 'button', name: 'Go', states: ['disabled'] },
      ],
    }],
  }, 2000);
  assert.match(outline, /- heading "field-sizing" \[e1\]/);
  assert.match(outline, /- textbox "Search" \[e2\] val="css" \(required\)/);
  assert.match(outline, /- button "Go" \[e3\] \(disabled\)/);
});

test('trimSnapshot preserves mode and warnings', () => {
  const snapshot = trimSnapshot({
    url: 'https://example.com',
    title: 'Example',
    mode: 'a11y',
    refs: { e1: { role: 'button', name: 'OK' } },
    tree: [{ ref: 'e1', role: 'button', name: 'OK' }],
    warnings: ['iframe:cross-origin omitted'],
    stampedCount: 1,
  }, 12_000);
  assert.equal(snapshot.mode, 'a11y');
  assert.deepEqual(snapshot.warnings, ['iframe:cross-origin omitted']);
  assert.equal(snapshot.stampedCount, 1);
});

test('diffSnapshotOutlines and computeTabOutlineDelta produce compact diffs and handle unchanged/URL switches', () => {
  const before = [
    '- heading "Settings" [e1]',
    '- navigation "Primary Sidebar" [e2]',
    '- link "General Preferences" [e3]',
    '- link "Appearance & Theme" [e4]',
    '- link "Keyboard Shortcuts" [e5]',
    '- link "Connected Accounts" [e6]',
    '- combobox "Theme" [e7] val="dark"',
    '- button "Save Changes" [e8]',
    '- text "Status: idle"',
    '- link "Documentation" [e9]',
    '- link "Release Notes" [e10]',
    '- link "Help Center" [e11]',
  ].join('\n');
  const after = [
    '- heading "Settings" [e1]',
    '- navigation "Primary Sidebar" [e2]',
    '- link "General Preferences" [e3]',
    '- link "Appearance & Theme" [e4]',
    '- link "Keyboard Shortcuts" [e5]',
    '- link "Connected Accounts" [e6]',
    '- combobox "Theme" [e7] val="light"',
    '- button "Save Changes" [e8]',
    '- text "Status: saved"',
    '- link "Documentation" [e9]',
    '- link "Release Notes" [e10]',
    '- link "Help Center" [e11]',
  ].join('\n');

  const unchanged = diffSnapshotOutlines(before, before);
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.additions, 0);
  assert.equal(unchanged.removals, 0);

  const changed = diffSnapshotOutlines(before, after);
  assert.equal(changed.changed, true);
  assert.equal(changed.additions, 2);
  assert.equal(changed.removals, 2);
  assert.match(changed.diff, /- - combobox "Theme" \[e7\] val="dark"/);
  assert.match(changed.diff, /\+ - combobox "Theme" \[e7\] val="light"/);

  clearTabOutline('tab_diff_test');
  const first = computeTabOutlineDelta('tab_diff_test', 'https://a.test/', before);
  assert.equal(first.mode, 'full');

  const same = computeTabOutlineDelta('tab_diff_test', 'https://a.test/', before);
  assert.equal(same.mode, 'unchanged');

  const delta = computeTabOutlineDelta('tab_diff_test', 'https://a.test/', after);
  assert.equal(delta.mode, 'diff');
  assert.match(delta.text, /val="light"/);

  const nav = computeTabOutlineDelta('tab_diff_test', 'https://b.test/', after);
  assert.equal(nav.mode, 'full');
  clearTabOutline('tab_diff_test');
});
