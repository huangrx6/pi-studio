import fs from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import * as icons from '../../../web/src/shared/ui/studio-icons.ts';

const require = createRequire(import.meta.url);
const context = {
  exports: {},
  require(id) {
    if (id.endsWith('.webp')) return { default: id };
    if (id.endsWith('.css')) return {};
    if (id === './studio-icons') return icons;
    return require(id);
  },
};
const source = fs.readFileSync(new URL('../../../web/src/shared/ui/StudioArtwork.tsx', import.meta.url), 'utf8');
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context);
export const artwork = context.exports;
