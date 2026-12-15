#!/usr/bin/env node
/**
 * Generate `THIRD_PARTY_NOTICES.md`, the license notice shipped with the app.
 *
 * The component list is the production dependency graph (`pnpm list --prod`),
 * which is exactly what electron-builder copies into `app.asar`. License texts
 * are read from each package's own LICENSE file, so the notice can never claim
 * something the bundle does not contain.
 *
 * Regenerate after changing dependencies: `pnpm run release:notices`.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('../..', import.meta.url));
const outputPath = path.join(rootDir, 'THIRD_PARTY_NOTICES.md');

/** Licenses whose full text we print once, in addition to the per-package files. */
const LICENSE_ORDER = ['MIT', 'ISC', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0', 'Python-2.0'];

function productionGraph() {
  const raw = execFileSync('pnpm', ['list', '--prod', '--depth', 'Infinity', '--json'], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const [root] = JSON.parse(raw);
  const found = new Map();
  const walk = (node) => {
    for (const [name, entry] of Object.entries(node.dependencies || {})) {
      const key = `${name}@${entry.version}`;
      if (found.has(key)) continue;
      found.set(key, { name, version: entry.version, dir: entry.path });
      walk(entry);
    }
  };
  walk(root);
  // The linked protocol is first-party. Keep its transitive dependencies.
  return [...found.values()].filter(entry => entry.name !== '@pi-studio/remote-protocol' ||
    entry.dir !== path.join(rootDir, 'remote/protocol'));
}

function readManifest(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

function licenseId(manifest) {
  if (!manifest) return '';
  if (typeof manifest.license === 'string') return manifest.license;
  if (manifest.license?.type) return manifest.license.type;
  if (Array.isArray(manifest.licenses)) {
    return manifest.licenses.map((entry) => entry?.type).filter(Boolean).join(' OR ');
  }
  return '';
}

function licenseFile(dir) {
  try {
    return fs.readdirSync(dir).find((name) => /^(licen[cs]e|copying)(\..*)?$/i.test(name)) || '';
  } catch {
    return '';
  }
}

/**
 * Some optional packages only install for their own platform (the
 * `@vscode/ripgrep-*` binaries). They ship in that platform's installer, so the
 * notice keeps them: reuse the license of the closest package that is installed.
 */
function familySource(entry, byName) {
  // Sherpa's platform packages omit the "-node" suffix of their parent.
  const sherpa = byName.get('sherpa-onnx-node');
  if (sherpa && /^sherpa-onnx-(linux|darwin|win)-/.test(entry.name) &&
      readManifest(sherpa.dir)?.optionalDependencies?.[entry.name] === entry.version) return sherpa;
  const scope = entry.name.startsWith('@') ? entry.name.split('/')[0] : '';
  const base = scope ? entry.name.slice(scope.length + 1) : entry.name;
  const parts = base.split('-');
  while (parts.length > 1) {
    parts.pop();
    const candidate = byName.get(scope ? `${scope}/${parts.join('-')}` : parts.join('-'));
    if (candidate?.license) return candidate;
  }
  return undefined;
}

function collectComponents() {
  const graph = productionGraph();
  const byName = new Map();
  for (const entry of graph) {
    const manifest = readManifest(entry.dir);
    const component = {
      ...entry,
      license: licenseId(manifest),
      licenseFile: licenseFile(entry.dir),
      text: '',
    };
    if (component.licenseFile) {
      component.text = fs.readFileSync(path.join(entry.dir, component.licenseFile), 'utf8').trim();
    }
    byName.set(entry.name, component);
  }
  const components = [];
  for (const entry of graph) {
    const component = byName.get(entry.name);
    if (component.license) {
      components.push(component);
      continue;
    }
    const family = familySource(entry, byName);
    if (!family) {
      throw new Error(`无法确定 ${entry.name}@${entry.version} 的许可证，请手工确认后重试。`);
    }
    components.push({
      ...component,
      license: family.license,
      licenseFile: '',
      platformOnly: true,
    });
  }
  return components.sort((left, right) => (
    left.name.localeCompare(right.name) || left.version.localeCompare(right.version)
  ));
}

function licenseTexts(components) {
  const texts = new Map();
  for (const component of components) {
    if (!component.text) continue;
    const existing = texts.get(component.license);
    if (!existing) {
      texts.set(component.license, { package: component.name, text: component.text });
      continue;
    }
    // Prefer the shortest plain-license file: it usually carries the least
    // package-specific wrapper text.
    if (component.text.length < existing.text.length) {
      texts.set(component.license, { package: component.name, text: component.text });
    }
  }
  return texts;
}

function render(components) {
  const texts = licenseTexts(components);
  const counts = new Map();
  for (const component of components) {
    counts.set(component.license, (counts.get(component.license) || 0) + 1);
  }
  const summary = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([license, count]) => `${license}：${count} 个`)
    .join('、');
  const lines = [
    '# 第三方组件许可声明',
    '',
    'Pi Studio 以 MIT 许可证发布（见 [LICENSE](./LICENSE)）。安装包内含下列第三方组件，',
    '它们各自保留原作者的版权与许可证。每个组件的完整许可文本随包内',
    '`node_modules/<组件>/LICENSE` 一同分发；本文件按许可证汇总全文，便于直接查阅。',
    '',
    `共 ${components.length} 个运行时组件：${summary}。`,
    '',
    '本文件由 `pnpm run release:notices` 按 `pnpm list --prod` 的依赖图生成，请勿手工编辑。',
    '',
    '| 组件 | 版本 | 许可证 | 包内许可文件 |',
    '| --- | --- | --- | --- |',
    ...components.map((component) => {
      const file = component.platformOnly
        ? '—（仅随对应平台安装包分发）'
        : component.licenseFile || '—';
      return `| \`${component.name}\` | ${component.version} | ${component.license} | ${file} |`;
    }),
    '',
    '## 许可证全文',
  ];
  const order = [
    ...LICENSE_ORDER.filter((license) => texts.has(license)),
    ...[...texts.keys()].filter((license) => !LICENSE_ORDER.includes(license)).sort(),
  ];
  for (const license of order) {
    const entry = texts.get(license);
    lines.push('', `### ${license}`, '', `以下文本取自 \`${entry.package}\` 的许可文件。`, '', '```text', entry.text, '```');
  }
  const missing = [...counts.keys()].filter((license) => !texts.has(license));
  if (missing.length > 0) {
    lines.push(
      '',
      '## 未附全文的许可证',
      '',
      `${missing.join('、')}：全文随对应组件的许可文件在应用包内分发。`,
    );
  }
  return `${lines.join('\n')}\n`;
}

const components = collectComponents();
const notice = render(components);
fs.writeFileSync(outputPath, notice);
console.log(`已生成 ${path.relative(rootDir, outputPath)}：${components.length} 个运行时组件，${notice.length} 字节。`);
