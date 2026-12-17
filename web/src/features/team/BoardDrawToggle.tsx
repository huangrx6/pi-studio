import { useEffect, useId, useState } from 'react';
import { ChevronDown, RefreshCw, Settings2, Sparkles } from 'lucide-react';
import { ActionMenu, type MenuPosition } from '../../shared/ui/ActionMenu';
import { useToast } from '../../shared/ui/Toast';
import { boardModelPatch, boardModelValue, useBoardModelOptions } from './BoardModelFields';
import './styles/board-draw-menu.css';

export function BoardDrawMenu({ position, id, scope = 'thread', hasDiagram, onRegenerate, onClose }: {
  position: MenuPosition;
  id?: string;
  scope?: 'thread' | 'card';
  hasDiagram?: boolean;
  onRegenerate?: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [selected, setSelected] = useState<string>();
  const options = useBoardModelOptions(selected);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void window.piApi.teamSettings().then(settings => {
      if (active) setSelected(boardModelValue(settings));
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);

  async function select(value: string) {
    if (value === selected) return;
    try {
      const saved = await window.piApi.teamSaveSettings(boardModelPatch(value));
      window.dispatchEvent(new CustomEvent('pi:board-draw-settings', { detail: saved }));
    } catch (error) { toast.error(error); }
  }

  const canDraw = scope === 'card' && !!onRegenerate;
  return <ActionMenu {...position} id={id} className="board-draw-menu" label="图解设置" onClose={onClose}
    hint="图解模型 · 所有画板通用"
    maxHeight={440} initialFocus={options && (selected || 'auto')}
    items={[
      ...(canDraw ? [{
        id: 'regenerate',
        label: hasDiagram ? '重新生成图解' : '生成可视化图解',
        icon: hasDiagram ? RefreshCw : Sparkles,
        run: () => onRegenerate(),
      }] : []),
      ...(options ? options.map(({ value, label, description, disabled, provider }, index) => ({
        id: value || 'auto',
        label: disabled ? label + '（不可用）' : provider && provider !== label ? label + ' · ' + provider : label,
        description: provider ? undefined : description,
        checked: value === selected,
        disabled,
        dividerBefore: index === 0 ? canDraw : !!provider && !options[index - 1]?.provider,
        run: () => void select(value),
      })) : [{ dividerBefore: canDraw, label: failed ? '无法读取设置，请重新打开' : '正在读取设置…', disabled: true, run: () => {} }]),
    ]} />;
}

export function BoardDrawToggle({ disabled = false, iconOnly = false, scope = 'thread', side = false, hasDiagram, onRegenerate }: {
  disabled?: boolean;
  iconOnly?: boolean;
  scope?: 'thread' | 'card';
  side?: boolean;
  hasDiagram?: boolean;
  onRegenerate?: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement>();
  const id = useId();
  const trigger = <button type="button" className={iconOnly ? undefined : 'board-draw-trigger'} disabled={disabled}
    title="图解设置" aria-label="图解设置" aria-haspopup="menu" aria-expanded={!!anchor} aria-controls={anchor && id}
    onClick={e => setAnchor(anchor ? undefined : e.currentTarget)}
    onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setAnchor(e.currentTarget); } }}>
    {iconOnly ? <Settings2 /> : <>图解设置<ChevronDown size={13} aria-hidden="true" /></>}
  </button>;
  const menuPosition: MenuPosition | undefined = anchor
    ? side
      ? (() => {
          const rect = anchor.getBoundingClientRect();
          return { x: rect.right + 8, y: rect.top, anchor };
        })()
      : { anchor, placement: 'below' }
    : undefined;
  return <>
    {iconOnly ? trigger : <div className="board-draw-toggle">{trigger}</div>}
    {menuPosition && <BoardDrawMenu id={id} scope={scope} hasDiagram={hasDiagram} onRegenerate={onRegenerate} position={menuPosition} onClose={() => setAnchor(undefined)} />}
  </>;
}
