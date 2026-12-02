#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('./notes-plugin-ui', import.meta.url));
const outDir = fileURLToPath(new URL('../../assets/official-plugins/packages/notes-library/extension/ui', import.meta.url));

/** Bundle pdfjs-dist CJK CMaps & standard fonts offline inside ui/pdfjs/. */
function pdfjsOfflineAssets() {
  const pkgRoot = dirname(require.resolve('pdfjs-dist/package.json'));
  const subdirs = ['cmaps', 'standard_fonts'];
  return {
    name: 'notes-pdfjs-assets',
    generateBundle() {
      for (const subdir of subdirs) {
        const dir = join(pkgRoot, subdir);
        if (!existsSync(dir)) continue;
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry);
          if (!statSync(full).isFile()) continue;
          this.emitFile({
            type: 'asset',
            fileName: `pdfjs/${subdir}/${entry}`,
            source: readFileSync(full),
          });
        }
      }
    },
  };
}

await build({
  configFile: false,
  base: './',
  root,
  plugins: [react(), pdfjsOfflineAssets()],
  build: { target: 'es2022', outDir, emptyOutDir: true, assetsInlineLimit: 0 },
});
