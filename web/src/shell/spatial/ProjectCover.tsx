import { useEffect, useMemo, useState } from 'react';
import { Palette, X } from 'lucide-react';
import type { PiWorkspace } from '../../types/workspace';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { assignCovers, coverId, coverKey, coverNames, coverTones, readCovers } from './project-covers';
import studio from './covers/studio.webp';
import tools from './covers/tools.webp';
import forms from './covers/forms.webp';

const sheets = [studio, tools, forms];

export function useProjectCovers(workspaces: PiWorkspace[]) {
  const [saved, setSaved] = useState(readCovers);
  const covers = useMemo(() => assignCovers(workspaces, saved), [workspaces, saved]);
  useEffect(() => {
    if (Object.keys(covers).some(id => saved[id] !== covers[id])) remember(covers);
  }, [covers, saved]);

  function remember(next: typeof covers) {
    setSaved(next);
    try { localStorage.setItem(coverKey, JSON.stringify(next)); } catch { /* Session-only preferences. */ }
  }

  function choose(cwd: string, value: number) {
    remember({ ...covers, [coverId(cwd)]: value });
  }
  return { covers, choose };
}

export function ProjectCover({ value }: { value: number }) {
  const motif = value % coverNames.length;
  const angle = Math.floor(value / coverNames.length) * (360 / coverTones);
  const tint = angle ? `sepia(.35) saturate(1.6) hue-rotate(${angle}deg)` : '';
  return <span className="project-cover" aria-hidden="true">
    <span style={{
      backgroundImage: `url("${sheets[Math.floor(motif / 6)]}")`,
      backgroundPosition: (motif % 3) * 50 + '% ' + (motif % 6 >= 3 ? 100 : 0) + '%',
      filter: `var(--cover-contrast, brightness(1)) ${tint} var(--cover-paper, brightness(1))`,
    }} />
  </span>;
}

export function CoverPicker({ value, onChoose, onClose }: {
  value: number; onChoose: (value: number) => void; onClose: () => void;
}) {
  const [choice, setChoice] = useState(value);
  const toneOffset = choice - choice % coverNames.length;
  return <DetailDialog label="更换封面" className="project-cover-dialog" onClose={onClose}>
    {close => <>
      <header className="detail-header">
        <div className="detail-heading"><h2>更换封面</h2></div>
        <button type="button" className="icon-button" aria-label="关闭" onClick={close}><X size={16} /></button>
      </header>
      <div className="detail-body project-cover-options">
        {coverNames.map((name, index) => <button key={name} type="button" aria-label={name} title={name}
          aria-pressed={choice === index + toneOffset} onClick={() => setChoice(index + toneOffset)}>
          <ProjectCover value={index + toneOffset} />
        </button>)}
      </div>
      <footer className="detail-footer">
        <button type="button" className="settings-outline" onClick={() =>
          setChoice((choice + coverNames.length) % (coverNames.length * coverTones))}><Palette size={15} />换一组配色</button>
        <button type="button" className="settings-outline" onClick={close}>取消</button>
        <button type="button" className="settings-save" onClick={() => { onChoose(choice); close(); }}>应用</button>
      </footer>
    </>}
  </DetailDialog>;
}
