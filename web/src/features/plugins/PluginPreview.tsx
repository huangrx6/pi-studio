import { useEffect, useState } from 'react';
import taskBoardCoverDark from '../../../../assets/plugin-previews/task-board-cover-dark.webp';
import taskBoardCoverLight from '../../../../assets/plugin-previews/task-board-cover-light.webp';
import taskBoardPreviewDark from '../../../../assets/plugin-previews/task-board-preview-dark.webp';
import taskBoardPreviewLight from '../../../../assets/plugin-previews/task-board-preview-light.webp';
import notesLibraryCoverDark from '../../../../assets/plugin-previews/notes-library-cover-dark.webp';
import notesLibraryCoverLight from '../../../../assets/plugin-previews/notes-library-cover-light.webp';
import notesLibraryPreviewDark from '../../../../assets/plugin-previews/notes-library-preview-dark.webp';
import notesLibraryPreviewLight from '../../../../assets/plugin-previews/notes-library-preview-light.webp';
import excalidrawCoverDark from '../../../../assets/plugin-previews/excalidraw-cover-dark.webp';
import excalidrawCoverLight from '../../../../assets/plugin-previews/excalidraw-cover-light.webp';
import excalidrawPreviewDark from '../../../../assets/plugin-previews/excalidraw-preview-dark.webp';
import excalidrawPreviewLight from '../../../../assets/plugin-previews/excalidraw-preview-light.webp';
import { PackageIcon } from '../../shared/ui/PackageIcon';
import type { PluginCatalogEntry } from './plugin-catalog';

interface ThemedMedia {
  dark: string;
  light: string;
}

const covers: Record<string, { art: ThemedMedia; image: ThemedMedia; alt: string; example: string }> = {
  'studio.task-board': {
    art: { dark: taskBoardCoverDark, light: taskBoardCoverLight },
    image: { dark: taskBoardPreviewDark, light: taskBoardPreviewLight },
    alt: '任务看板四列视图与右侧任务详情抽屉，展示优先级标记、进度条与项目标签',
    example: '帮我整理本周完成的任务，列出仍然受阻的事项。',
  },
  'studio.notes-library': {
    art: { dark: notesLibraryCoverDark, light: notesLibraryCoverLight },
    image: { dark: notesLibraryPreviewDark, light: notesLibraryPreviewLight },
    alt: '三栏知识库界面：左侧文档目录树、中间正文与代码块阅读区、右侧本页大纲',
    example: '在知识库中查找关于推理模型的笔记。',
  },
  'studio.excalidraw': {
    art: { dark: excalidrawCoverDark, light: excalidrawCoverLight },
    image: { dark: excalidrawPreviewDark, light: excalidrawPreviewLight },
    alt: '无限白板画布上的流程图节点、分支连线与悬浮绘图工具栏',
    example: '把库存校验流程画出来，标出库存充足和不足的两条路径。',
  },
};

export function catalogCover(item: PluginCatalogEntry['item']) {
  return 'sourceType' in item && item.sourceType === 'official' ? covers[item.id] : undefined;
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
  if (cover) {
    const media = screenshot ? cover.image : cover.art;
    const alt = screenshot ? cover.alt : '';
    return (
      <div className={`plugin-preview is-artwork${screenshot ? ' is-screenshot' : ''}`}>
        <img src={dark ? media.dark : media.light} alt={alt} loading="lazy" decoding="async" />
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
