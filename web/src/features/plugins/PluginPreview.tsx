import { useEffect, useState } from 'react';
import { PackageIcon } from '../../shared/ui/PackageIcon';
import board from './assets/board.webp';
import awake from './assets/awake.webp';
import reading from './assets/reading.webp';
import drawing from './assets/plugins.webp';
import slides from './assets/slides.webp';
import type { PluginCatalogEntry } from './plugin-catalog';

// Local editorial artwork is only used in the catalog. Details retain the publisher's preview.
export const libraryArt: ReadonlyMap<string, string> = new Map([
  ['studio.excalidraw', drawing],
  ['studio.keep-awake', awake],
  ['studio.task-board', board],
  ['studio.notes-library', reading],
  ['studio.ppt-studio', slides],
]);

export function CatalogArt({ item }: { item: PluginCatalogEntry['item'] }) {
  const art = libraryArt.get(item.id);
  return art ? <img className="catalog-print" src={art} alt="" decoding="async" /> : <PluginPreview item={item} />;
}

interface ThemedMedia {
  dark: string;
  light: string;
}

export interface PluginCoverMedia {
  art?: ThemedMedia;
  image?: ThemedMedia;
  alt: string;
  example: string;
}

export function catalogCover(item: PluginCatalogEntry['item']): PluginCoverMedia | undefined {
  if (!('media' in item) || !item.media) return undefined;
  const { art, image, alt = '', example = '' } = item.media;
  if (!art && !image && !example) return undefined;
  return { art, image, alt, example };
}

export function extractPluginCapabilityLabels(item: PluginCatalogEntry['item']): string[] {
  const provides = item.provides;
  const labels: string[] = [];
  const hasExtension = Boolean(
    typeof provides.extension === 'object'
      ? provides.extension
      : provides.extension || ('extensionDetails' in provides && provides.extensionDetails),
  );
  const mcpCount = Array.isArray(provides.mcp)
    ? provides.mcp.length
    : 'mcpNames' in provides && Array.isArray(provides.mcpNames)
      ? provides.mcpNames.length
      : typeof provides.mcp === 'number'
        ? provides.mcp
        : 0;
  const skillCount = Array.isArray(provides.skills)
    ? provides.skills.length
    : 'skillNames' in provides && Array.isArray(provides.skillNames)
      ? provides.skillNames.length
      : typeof provides.skills === 'number'
        ? provides.skills
        : 0;
  const cliCount = Array.isArray(provides.cli)
    ? provides.cli.length
    : 'cliNames' in provides && Array.isArray(provides.cliNames)
      ? provides.cliNames.length
      : typeof provides.cli === 'number'
        ? provides.cli
        : 0;
  if (hasExtension) labels.push('扩展');
  if (mcpCount > 0) labels.push(`${mcpCount} MCP`);
  if (skillCount > 0) labels.push(`${skillCount} 技能`);
  if (cliCount > 0) labels.push(`${cliCount} CLI`);
  return labels;
}

function readDarkTheme(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
}

function useDarkTheme(): boolean {
  const [dark, setDark] = useState(readDarkTheme);
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDark(root.dataset.theme === 'dark');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

export function PluginPreview({ item, screenshot = false }: { screenshot?: boolean; item: PluginCatalogEntry['item'] }) {
  const dark = useDarkTheme();
  const cover = catalogCover(item);
  const media = screenshot ? (cover?.image ?? cover?.art) : (cover?.art ?? cover?.image);
  const src = media ? (dark ? media.dark : media.light) : '';
  const [failedSrc, setFailedSrc] = useState('');
  useEffect(() => { setFailedSrc(''); }, [src]);

  if (src && failedSrc !== src) {
    const alt = screenshot ? (cover?.alt || '') : '';
    return (
      <div className={`plugin-preview is-artwork${screenshot ? ' is-screenshot' : ''}`}>
        <img
          src={src}
          alt={alt}
          loading={screenshot ? 'eager' : 'lazy'}
          decoding="async"
          onError={() => setFailedSrc(src)}
        />
      </div>
    );
  }
  const provides = item.provides;
  const extension = typeof provides.extension === 'object' ? provides.extension
    : 'extensionDetails' in provides ? provides.extensionDetails : undefined;
  const command = extension?.commands?.[0];
  const sample = command ? '/' + command.id : extension?.tools?.[0]
    || (Array.isArray(provides.cli) ? provides.cli[0]?.name : 'cliNames' in provides && provides.cliNames?.[0]);
  const capabilityLabels = extractPluginCapabilityLabels(item).slice(0, 3);
  return (
    <div className="plugin-preview plugin-preview-fallback">
      <div className="plugin-preview-orbit" aria-hidden="true">
        <span className="plugin-preview-ring is-outer" />
        <span className="plugin-preview-ring is-inner" />
      </div>
      <span className="plugin-package-icon">
        <PackageIcon source={item.iconDataUrl} name={item.name} />
      </span>
      {(sample || capabilityLabels.length > 0) && (
        <div className="plugin-preview-nodes">
          {sample && <code>{sample}</code>}
          {!sample && capabilityLabels.map((label) => <span key={label}>{label}</span>)}
        </div>
      )}
    </div>
  );
}
