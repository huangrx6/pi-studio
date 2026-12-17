import { useState } from 'react';
import { ChevronRight, FileCode2, Folder } from 'lucide-react';
import type { TeamThreadDiffFile } from '../../types/team';
import { summarizeLiveBoardProgress, type ReadingToolActivity } from './board-reading';

export type BoardChanges = { files: TeamThreadDiffFile[]; open: (path?: string) => void };

export function BoardAnswerFiles({ changes, tools, preview, snapshot }: {
  changes?: BoardChanges;
  tools: ReadingToolActivity[];
  preview: boolean;
  snapshot?: string;
}) {
  const [all, showAll] = useState(false);
  const [folder, setFolder] = useState('');
  const files = changes?.files || [];
  // A thread diff is a workspace snapshot, never assign its paths to historic turns.
  const base = files.some(f => f.path.startsWith(folder)) ? folder : '';
  const entries = new Map<string, { file?: TeamThreadDiffFile; count: number }>();
  for (const file of files) {
    if (!file.path.startsWith(base)) continue;
    const path = file.path.slice(base.length);
    const slash = path.indexOf('/');
    const name = slash < 0 ? path : path.slice(0, slash);
    entries.set(name, { file: slash < 0 ? file : undefined, count: (entries.get(name)?.count || 0) + 1 });
  }
  if (!files.length) {
    // A tool record gives only a basename, never infer a path or an actual diff.
    const { modifiedFiles, readFiles } = summarizeLiveBoardProgress(tools);
    for (const name of [...modifiedFiles, ...readFiles]) entries.set(name, { count: 1 });
  }
  if (!entries.size) return snapshot ? <strong className="reading-diff">工作树记录 · {snapshot}</strong> : null;
  const parts = base.split('/').filter(Boolean);
  const counts = (['added', 'modified', 'deleted'] as const).map(status => {
    const count = files.filter(f => f.status === status).length;
    return count ? { added: '新增', modified: '修改', deleted: '删除' }[status] + ' ' + count : '';
  }).filter(Boolean);
  const visible = [...entries.entries()].sort(([, a], [, b]) => Number(!!a.file) - Number(!!b.file));
  return <section className="answer-files" aria-label={files.length ? '工作树改动' : '本轮涉及的文件'}>
    <header><strong>{files.length ? '改动的文件' : '涉及的文件'}</strong>
      {files.length ? <span>工作树 · {counts.join(' · ')}</span> : snapshot && <span>工作树记录 · {snapshot}</span>}
      {changes && <button type="button" onClick={() => changes.open()}>查看变更</button>}
    </header>
    {files.length > 0 && (!preview || base) && <nav aria-label="改动文件路径">
      <button type="button" onClick={() => setFolder('')}>全部文件</button>
      {parts.map((part, index) => <button type="button" key={index}
        onClick={() => setFolder(parts.slice(0, index + 1).join('/') + '/')}>
        <ChevronRight size={12} />{part}
      </button>)}
    </nav>}
    <div className="answer-file-grid">
      {visible.slice(0, preview && !all ? 6 : undefined).map(([name, { file, count }]) => {
        const directory = files.length > 0 && !file;
        const icon = directory ? <Folder /> : <FileCode2 />;
        const body = <>{icon}<span>{name}</span>{directory && <small>{count}</small>}
          {file && <small data-change={file.status}>{({ added: '新增', modified: '修改', deleted: '删除' })[file.status]}</small>}</>;
        return !changes || !files.length ? <div key={name} title={name}>{body}</div> :
          <button key={name} type="button" title={file?.path || name}
            onClick={() => file ? changes.open(file.path) : setFolder(base + name + '/')}>{body}</button>;
      })}
      {preview && visible.length > 6 && <button type="button" onClick={() => showAll(v => !v)}
        aria-expanded={all}>{all ? '收起' : '另有 ' + (visible.length - 6) + ' 项'}</button>}
    </div>
  </section>;
}
