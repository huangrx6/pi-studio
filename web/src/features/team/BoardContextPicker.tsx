import { useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, GitFork, Layers, LocateFixed, Search, Sparkles, X } from 'lucide-react';
import { SideDrawer, type SideDrawerClose } from '../../shared/ui/SideDrawer';
import type { BoardRound } from './board';
import { changeContextSelection, contextBatch, contextEntries, matchContextEntry, MAX_CUSTOM_CONTEXT_TURNS } from './board-context';

type Props = {
  rounds: BoardRound[];
  completedRounds: BoardRound[];
  pathRoundIds: string[];
  customIds: string[] | null;
  disabled: boolean;
  onChange: (next: string[] | null) => void;
  onLocate: (roundId: string) => void;
};

function excerpt(text: string, term: string) {
  const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (index < 0) return text.slice(0, 240);
  const start = Math.max(0, index - 9);
  return <>{start > 0 && '…'}{text.slice(start, index)}<mark>{text.slice(index, index + term.length)}</mark>
    {text.slice(index + term.length, index + term.length + 220)}</>;
}

function ContextList({ rounds, completedRounds, pathRoundIds, customIds, disabled, onChange, onLocate, requestClose }:
  Props & { requestClose: SideDrawerClose }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'path' | 'selected'>('all');
  const search = useRef<HTMLInputElement>(null);
  const entries = useMemo(() => contextEntries(rounds, completedRounds), [rounds, completedRounds]);
  const path = new Set(pathRoundIds);
  const selected = new Set(customIds ?? pathRoundIds);
  const term = query.trim();
  const matches = useMemo(() => term ? entries.filter(e => matchContextEntry(e, term)) : entries, [entries, term]);
  const visible = matches.filter(e => filter === 'all' || (filter === 'path' ? path : selected).has(e.id));
  const batch = contextBatch(visible, selected);
  const scope = term || filter !== 'all' ? '结果' : '全部';
  const batchLabel = batch.limited
    ? batch.ids.length ? `加选最近 ${batch.ids.length} 轮` : '已达自选上限'
    : (batch.include ? '选中' : '取消选中') + scope + ' · ' + visible.length;
  const over = customIds ? customIds.length - MAX_CUSTOM_CONTEXT_TURNS : 0;
  const total = entries.length;
  const recent = Math.min(10, total);
  const filters = [['all', '全部', total], ['path', '当前分支', path.size], ['selected', '已选', selected.size]] as const;
  const update = (ids: string[], include: boolean) =>
    onChange(changeContextSelection(completedRounds, pathRoundIds, customIds, ids, include));

  return <>
    <div className="board-context-tools">
      <div className="board-context-search">
        <Search size={15} />
        <input ref={search} aria-label="搜索上下文" placeholder="搜索问题、回答或 #轮次" value={query}
          onChange={e => setQuery(e.target.value)} />
        {query && <button type="button" aria-label="清空搜索" onClick={() => { setQuery(''); search.current?.focus(); }}><X size={14} /></button>}
      </div>
      <div className="board-context-tabs" role="group" aria-label="筛选对话">
        {filters.map(([key, label, count]) => <button key={key} type="button" aria-pressed={filter === key}
          onClick={() => setFilter(key)}>{label} <span>{count}</span></button>)}
      </div>
      <div className="board-context-results">
        <span role="status">{term ? '匹配 ' + visible.length + ' 轮' : '最近的对话在前'}</span>
        {visible.length > 0 && <button type="button" disabled={disabled || !batch.ids.length}
          onClick={() => update(batch.ids, batch.include)}>
          {batchLabel}
        </button>}
      </div>
    </div>
    <ul key={filter + ':' + term} className="board-context-list" aria-label="历史问答" data-scroll>
      {visible.map(({ id, number, prompt, answer, statusLabel, statusTone }) => (
        <li key={id} className="board-context-row" data-checked={selected.has(id)}>
          <button type="button" role="checkbox" aria-checked={selected.has(id)}
            disabled={disabled || (!selected.has(id) && selected.size >= MAX_CUSTOM_CONTEXT_TURNS)}
            aria-label={`第 ${number} 轮，${prompt}`} className="board-context-check" onClick={() => update([id], !selected.has(id))}>
            <span className="board-context-box" aria-hidden="true">{selected.has(id) && <Check size={12} />}</span>
            <span className="board-context-copy">
              <span className="board-context-question">
                <span className="board-context-index">#{number}</span>
                <span className="board-context-title">{excerpt(prompt, term)}</span>
                {statusLabel && <span className={`board-context-status is-${statusTone || 'stopped'}`}>{statusLabel}</span>}
                {path.has(id) && <GitFork size={13} aria-label="当前分支" />}
              </span>
              <span className="board-context-answer">{excerpt(answer, term)}</span>
            </span>
          </button>
          <button type="button" className="board-context-locate" aria-label={`定位第 ${number} 轮`} title="在画板中定位"
            onClick={e => {
              if (e.currentTarget.closest('dialog')) requestClose(() => onLocate(id));
              else onLocate(id);
            }}><LocateFixed size={15} /></button>
        </li>
      ))}
      {!visible.length && <li className="board-context-empty">
        {term ? '没有匹配的问答' : filter === 'selected' ? '尚未选择历史问答' : '当前分支暂无已完成的问答'}
        <button type="button" onClick={() => { setQuery(''); setFilter('all'); }}>查看全部对话</button>
      </li>}
    </ul>
    <footer className="board-context-footer">
      <div className="board-context-count" aria-live="polite">
        <strong>已选 {selected.size} / {total} 轮</strong>
        {over > 0 ? <span role="alert">自选最多 {MAX_CUSTOM_CONTEXT_TURNS} 轮，还需移除 {over} 轮</span>
          : <span>{!selected.size ? '下次提问不带历史' : customIds ? '自选上限 ' + MAX_CUSTOM_CONTEXT_TURNS + ' 轮' : '下次提问跟随当前分支'}</span>}
      </div>
      <div className="board-context-actions">
        <button type="button" disabled={disabled} aria-pressed={customIds === null} onClick={() => onChange(null)}>
          <GitFork size={13} />跟随分支
        </button>
        {total > recent && <button type="button" disabled={disabled} title="选择全部分支中最近完成的问答"
          onClick={() => onChange(completedRounds.slice(-recent).map(r => r.id))}>最近 {recent} 轮</button>}
        <button type="button" disabled={disabled || !selected.size} onClick={() => onChange([])}>清空</button>
        <button type="button" className="board-context-done" disabled={over > 0} onClick={() => requestClose()}>完成</button>
      </div>
    </footer>
  </>;
}

export function BoardContextPicker(props: Props) {
  const { completedRounds, pathRoundIds, customIds, disabled } = props;
  const [open, setOpen] = useState(false);
  const total = completedRounds.length;
  if (!total) return null;
  const count = (customIds ?? pathRoundIds).length;
  const mode = customIds ? (count ? 'custom' : 'none') : count < total ? 'branch' : 'path';
  const summary = mode === 'none' ? '无历史 · 纯净提问'
    : mode === 'custom' ? `已选上下文 · ${count}/${total} 轮`
    : mode === 'branch' ? `仅含当前分支 · ${count}/${total} 轮` : `上下文 · ${count} 轮`;

  return <div className="board-context-picker" data-mode={mode}>
    <button type="button" className="board-context-trigger" disabled={disabled} aria-expanded={open} aria-haspopup="dialog"
      title="选择下次提问的历史问答，也可按住 Cmd/Ctrl 点击画板卡片" onClick={() => setOpen(v => !v)}>
      {mode === 'none' ? <Sparkles size={13} /> : <Layers size={13} />}
      <span>{summary}</span><ChevronRight size={12} />
    </button>
    {open && <SideDrawer label="提问上下文" icon={Layers} className="board-context-drawer" size="lg" expandWidth="reading" onClose={() => setOpen(false)}>
      {({ requestClose }) => <ContextList {...props} requestClose={requestClose} />}
    </SideDrawer>}
  </div>;
}
