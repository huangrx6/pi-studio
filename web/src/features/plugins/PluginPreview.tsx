import taskBoardCover from '../../../../assets/plugin-previews/task-board-cover.webp';
import taskBoard from '../../../../assets/plugin-previews/task-board.webp';
import notesLibraryCover from '../../../../assets/plugin-previews/notes-library-cover.webp';
import notesLibrary from '../../../../assets/plugin-previews/notes-library.webp';
import excalidrawCover from '../../../../assets/plugin-previews/excalidraw-cover.webp';
import excalidraw from '../../../../assets/plugin-previews/excalidraw.webp';
import { PackageIcon } from '../../shared/ui/PackageIcon';
import type { PluginCatalogEntry } from './plugin-catalog';

const covers: Record<string, { art: string; image: string; alt: string; example: string }> = {
  'studio.task-board': { art: taskBoardCover, image: taskBoard, alt: '任务按进度分列，受阻任务旁显示项目和截止时间', example: '帮我整理本周完成的任务，列出仍然受阻的事项。' },
  'studio.notes-library': { art: notesLibraryCover, image: notesLibrary, alt: '左侧按目录浏览笔记，右侧阅读当前选中的正文', example: '在知识库中查找关于推理模型的笔记。' },
  'studio.excalidraw': { art: excalidrawCover, image: excalidraw, alt: '画布上的库存校验流程图，包括判断节点与分支连线', example: '把库存校验流程画出来，标出库存充足和不足的两条路径。' },
};

export function catalogCover(item: PluginCatalogEntry['item']) {
  return 'sourceType' in item && item.sourceType === 'official' ? covers[item.id] : undefined;
}

export function PluginPreview({ item, screenshot = false }: { screenshot?: boolean; item: PluginCatalogEntry['item'] }) {
  const cover = catalogCover(item);
  if (cover) return <div className="plugin-preview"><img src={screenshot ? cover.image : cover.art} alt={screenshot ? cover.alt : ''} loading="lazy" decoding="async" /></div>;
  const provides = item.provides;
  const extension = typeof provides.extension === 'object' ? provides.extension
    : 'extensionDetails' in provides ? provides.extensionDetails : undefined;
  const command = extension?.commands?.[0];
  const sample = command ? '/' + command.id : extension?.tools?.[0]
    || (Array.isArray(provides.cli) ? provides.cli[0]?.name : 'cliNames' in provides && provides.cliNames?.[0]);
  return <div className="plugin-preview plugin-preview-fallback">
    <span className="plugin-package-icon"><PackageIcon source={item.iconDataUrl} name={item.name} /></span>
    {sample && <code>{sample}</code>}
  </div>;
}
