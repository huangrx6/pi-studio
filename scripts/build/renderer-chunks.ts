import type { Rollup } from 'vite';

// Approximate budgets for transformed source, before tree shaking and minification.
// Keep each lazy dependency independent of the main window and the other viewers.
const budgets = { editor: 660_000, charts: 800_000, grammars: 350_000 };
type Family = keyof typeof budgets;

function familyOf(id: string): Family | undefined {
  if (id.includes('/node_modules/monaco-editor/')) return 'editor';
  if (id.includes('/node_modules/echarts/')) return 'charts';
  if (id.includes('/node_modules/refractor/lang/')) return 'grammars';
}

// The icon picker needs the entire catalog. Keep explicitly imported icons
// separate so opening a small approval window doesn't preload that catalog.
function splitIconCatalog(barrel: Rollup.ModuleInfo, meta: Rollup.ManualChunkMeta, names: Map<string, string>) {
  const used = new Set<string>();
  for (const importer of barrel.importers) {
    for (const node of meta.getModuleInfo(importer)?.ast?.body ?? []) {
      if (node.type !== 'ImportDeclaration' || node.source.value !== 'lucide-react') continue;
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportSpecifier' && spec.imported.type === 'Identifier') used.add(spec.imported.name);
      }
    }
  }
  const direct = new Set<string>();
  for (const node of barrel.ast?.body ?? []) {
    if (node.type !== 'ExportNamedDeclaration' || typeof node.source?.value !== 'string') continue;
    if (node.specifiers.some(spec => spec.exported.type === 'Identifier' && used.has(spec.exported.name))) {
      direct.add(node.source.value);
    }
  }
  for (const dep of barrel.importedIdResolutions) {
    const file = dep.id.split('/icons/')[1];
    if (file && file !== 'index.js' && !direct.has('./icons/' + file)) {
      names.set(dep.id, file[0] < 'l' ? 'icons-a-k' : 'icons-l-z');
    }
  }
}

function partition(meta: Rollup.ManualChunkMeta) {
  const names = new Map<string, string>();
  // Split only code already required during startup, leaving settings and
  // other dynamic imports behind their original lazy boundaries.
  const startup = new Set<string>();
  function visitApp(id: string) {
    if (!id.includes('/web/src/') || startup.has(id)) return;
    startup.add(id);
    for (const dep of meta.getModuleInfo(id)?.importedIds ?? []) visitApp(dep);
  }
  const seen = new Set<string>();
  const ordered: Record<Family, string[]> = { editor: [], charts: [], grammars: [] };
  function visit(id: string, family: Family) {
    if (seen.has(id)) return;
    seen.add(id);
    for (const dep of meta.getModuleInfo(id)?.importedIds ?? []) {
      if (familyOf(dep) === family) visit(dep, family);
    }
    ordered[family].push(id);
  }
  for (const id of [...meta.getModuleIds()].sort()) {
    if (id.endsWith('/lucide-react/dist/esm/lucide-react.js')) splitIconCatalog(meta.getModuleInfo(id)!, meta, names);
    if (id.endsWith('/web/src/App.tsx')) visitApp(id);
    const family = familyOf(id);
    if (family) visit(id, family);
  }
  for (const family of Object.keys(ordered) as Family[]) {
    const ids = ordered[family];
    const positions = new Map(ids.map((id, i) => [id, i]));
    let size = 0;
    let group = 1;
    let end = -1;
    // Dependencies precede their consumers except on a cycle. Keep everything
    // up to a forward reference together to avoid circular chunk initialization.
    ids.forEach((id, i) => {
      const info = meta.getModuleInfo(id);
      const length = info?.code?.length ?? 0;
      if (i > end && size && size + length > budgets[family]) {
        size = 0;
        group++;
      }
      for (const dep of info?.importedIds ?? []) end = Math.max(end, positions.get(dep) ?? -1);
      names.set(id, family + '-' + group);
      size += length;
    });
  }
  for (const id of startup) {
    if (!/\.tsx?$/.test(id)) continue;
    if (id.includes('/web/src/features/conversation/')) names.set(id, 'conversation');
    if (id.includes('/web/src/shell/hooks/')) names.set(id, 'shell-hooks');
    if (id.includes('/web/src/features/models/')) names.set(id, 'models');
  }
  return names;
}

export function rendererChunks(): Rollup.GetManualChunk {
  let groups: Map<string, string> | undefined;
  return (id, meta) => {
    if (id === '\0virtual:studio-file-icons') return 'file-icons';
    if (id.includes('/node_modules/zrender/')) return 'chart-renderer';
    if (id.includes('/node_modules/zod/')) return 'schema';
    if (id.includes('/node_modules/@openuidev/')) return 'openui-runtime';
    groups ??= partition(meta);
    return groups.get(id);
  };
}
