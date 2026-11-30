import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listReleaseNoteTags,
  parseAndValidateReleaseNote,
  validateReleaseNoteFile,
} from '../../scripts/release/validate-release-notes.mjs';

test('every maintained release note follows the canonical Pi Studio format', () => {
  const tags = listReleaseNoteTags();
  assert.ok(tags.length > 0, 'expected at least one release note file');
  for (const tag of tags) {
    const parsed = validateReleaseNoteFile(tag);
    assert.equal(parsed.tag, tag);
    assert.match(parsed.releaseName, new RegExp(`^${tag.replace(/\./g, '\\.')} · .+`));
    assert.doesNotMatch(parsed.body, /^# /m, `${tag} body should strip duplicate H1 heading`);
  }
});

test('release note validator rejects bare titles and unstructured bullets', () => {
  assert.throws(
    () => parseAndValidateReleaseNote('v0.0.99', '# Pi Studio v0.0.99\n\n- raw bullet'),
    /first line must match/,
  );
  assert.throws(
    () => parseAndValidateReleaseNote('v0.0.99', '# v0.0.99 · 示例\n\n- missing summary and section'),
    /blockquote summary/,
  );
  assert.throws(
    () => parseAndValidateReleaseNote('v0.0.99', '# v0.0.99 · 示例\n\n> 概述。\n\n## 其他\n\n- bad section'),
    /unrecognized section/,
  );
});
