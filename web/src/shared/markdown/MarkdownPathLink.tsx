/**
 * A local path rendered as an in-text link.
 *
 * The markdown detector only nominates candidates from text shape; the link
 * itself appears once the main process confirms the path exists on disk. A URL
 * fragment such as `/eval`, or a deliverable that was moved, therefore stays
 * plain text instead of becoming a link that fails on click.
 *
 * Left click opens files in the preview and reveals directories in Finder;
 * right click offers the same actions the file panel exposes (Finder,
 * applications, copy path). Paths resolve against the conversation working
 * directory, so relative deliverables such as `travel/一周旅游计划.md` open
 * where the model meant.
 */
import { useContext, useState } from 'react';
import type { ReactNode } from 'react';
import { ActionMenu, type MenuAction } from '../ui/ActionMenu';
import { FileKindIcon, FolderKindIcon } from '../files/FileKindIcon';
import { isAbsoluteFileToken, resolvePathToken } from '../files/file-path-links.ts';
import { usePathExistence } from '../files/path-existence.ts';
import { revealFileLabel } from '../lib/desktop-platform';
import { MarkdownActions } from './markdown-actions';

type FileApp = { name: string; path: string; icon?: string };

export function MarkdownPathLink({ path, children }: { path: string; children: ReactNode }) {
  const { cwd, resolvePath, openFile, openLocalFile } = useContext(MarkdownActions);
  const [menu, setMenu] = useState<{ x: number; y: number; apps: FileApp[] } | null>(null);
  const resolvedTurnTarget = resolvePath?.(path);
  const target = resolvedTurnTarget || resolvePathToken(path, cwd);
  const source = !cwd || isAbsoluteFileToken(target) ? 'external' : 'workspace';
  const existence = usePathExistence(cwd, target);
  // Not confirmed on disk: keep the text exactly as written, with no link affordance.
  if (existence.state !== 'exists') return <>{children}</>;
  const isDirectory = existence.kind === 'directory';
  const reveal = () => { void window.piApi.revealFile({ cwd, path: target, source }); };
  const openTarget = () => {
    if (isDirectory) {
      reveal();
      return;
    }
    if (resolvedTurnTarget && openFile) {
      openFile(resolvedTurnTarget);
      return;
    }
    (openLocalFile || openFile)?.(target);
  };

  async function openMenu(x: number, y: number) {
    setMenu({ x, y, apps: [] });
    try {
      const result = await window.piApi.fileActions({ cwd, path: target, source });
      setMenu((current) => (current ? { ...current, apps: result.apps.slice(0, 6) } : current));
    } catch {
      // Applications are a convenience: keep the menu usable without them.
    }
  }

  const items: MenuAction[] = [];
  if (menu) {
    if (!isDirectory) items.push({ label: '打开预览', run: openTarget });
    items.push(
      { label: revealFileLabel(), run: reveal },
      ...menu.apps.map((app) => ({
        label: `用 ${app.name} 打开`,
        run: () => { void window.piApi.openWith({ cwd, path: target, source, appPath: app.path }); },
      })),
      {
        label: '复制路径',
        run: () => {
          void navigator.clipboard?.writeText(target);
        },
      },
    );
  }

  return <>
    <a
      className={`md-path-link${isDirectory ? ' is-directory' : ''}`}
      href="#"
      title={isDirectory ? `${target} — ${revealFileLabel()}` : target}
      onClick={(event) => {
        event.preventDefault();
        openTarget();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        void openMenu(event.clientX, event.clientY);
      }}
    >
      <span className="md-path-icon" aria-hidden="true">
        {isDirectory ? <FolderKindIcon path={target} expanded={false} /> : <FileKindIcon path={target} />}
      </span>
      <span className="md-path-label">{children}</span>
    </a>
    {menu && items.length > 0 && (
      <ActionMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />
    )}
  </>;
}
