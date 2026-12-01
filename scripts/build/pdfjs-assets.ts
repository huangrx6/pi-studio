// Serve and bundle PDF.js CMap & standard font files locally so CJK and standard
// PDFs render completely offline in both Vite dev server and packaged Electron builds.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import type { Plugin } from 'vite';

const require = createRequire(import.meta.url);
const SUBDIRS = ['cmaps', 'standard_fonts'] as const;

export function pdfjsAssets(): Plugin {
  const pkgRoot = dirname(require.resolve('pdfjs-dist/package.json'));

  return {
    name: 'studio-pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rawUrl = (req.url || '').split('?')[0];
        const clean = normalize(rawUrl).replace(/^[/\\]+/, '');
        const [bucket, ...rest] = clean.split(/[/\\]/);
        if (!bucket || !SUBDIRS.includes(bucket as typeof SUBDIRS[number]) || rest.length === 0) {
          next();
          return;
        }
        const target = join(pkgRoot, bucket, ...rest);
        const bucketRoot = join(pkgRoot, bucket);
        if (!target.startsWith(bucketRoot + '/') || !existsSync(target) || !statSync(target).isFile()) {
          next();
          return;
        }
        if (target.endsWith('.bcmap')) res.setHeader('Content-Type', 'application/octet-stream');
        else if (target.endsWith('.pfb') || target.endsWith('.ttf')) res.setHeader('Content-Type', 'application/octet-stream');
        createReadStream(target).pipe(res);
      });
    },
    generateBundle() {
      for (const subdir of SUBDIRS) {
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
