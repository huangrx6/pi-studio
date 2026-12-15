import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

test('shared renderer modules do not import features or the application shell', () => {
  const src = fileURLToPath(new URL('../../web/src/', import.meta.url));
  const shared = path.join(src, 'shared');
  const violations = [];
  for (const name of readdirSync(shared, { recursive: true })) {
    if (!/\.tsx?$/.test(name)) continue;
    const file = path.join(shared, name);
    const { importedFiles } = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const target = path.relative(src, path.resolve(path.dirname(file), fileName));
      if (['features', 'shell'].includes(target.split(path.sep)[0])) {
        violations.push(`${name} -> ${fileName}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});
