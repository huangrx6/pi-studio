import { MessageSquareCode } from 'lucide-react';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { FileName } from '../../shared/files/PathLabel';
import type { TeamThreadDiffFile } from '../../types/team';

const status = {
  added: ['A', '新增'],
  deleted: ['D', '删除'],
  modified: ['M', '修改'],
} as const;

/** Keep the original path for navigation and assistive technology, even when space is tight. */
export function TeamChangedFileRow({ file, onSelect, annotations = 0, selected }: {
  file: TeamThreadDiffFile;
  onSelect: (path: string) => void;
  annotations?: number;
  selected?: boolean;
}) {
  const separator = Math.max(file.path.lastIndexOf('/'), file.path.lastIndexOf('\\'));
  const name = file.path.slice(separator + 1);
  const [letter, label] = status[file.status] ?? status.modified;
  return (
    <button
      type="button"
      className="t2-changed-file"
      aria-current={selected || undefined}
      title={file.path}
      aria-label={[`${label} ${file.path}`, annotations && `${annotations} 条批注`,
        file.added && `新增 ${file.added} 行`, file.removed && `删除 ${file.removed} 行`].filter(Boolean).join('，')}
      onClick={() => onSelect(file.path)}
    >
      <span className={`t2-file-status is-${file.status}`}>{letter}</span>
      <span className="t2-file-identity">
        <FileKindIcon path={file.path} />
        <FileName name={name} className="t2-file-name" />
        {separator > 0 && <span className="t2-file-directory"><bdi dir="ltr">{file.path.slice(0, separator)}</bdi></span>}
      </span>
      {annotations > 0 && (
        <span className="t2-annot-pill" title={`${annotations} 条批注`}>
          <MessageSquareCode size={10} />{annotations}
        </span>
      )}
      <span className="t2-diff-file-stats">
        <span className="t2-diff-add">{file.added > 0 && '+' + file.added}</span>
        <span className="t2-diff-del">{file.removed > 0 && '−' + file.removed}</span>
      </span>
    </button>
  );
}
