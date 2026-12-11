import { CircleAlert, Ellipsis, Settings } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { sidebarSections, type SidebarSection } from '../layout/app-shell-config';
import { HintButton } from '../../shared/ui/HintButton';

const hiddenSections: readonly SidebarSection[] = [];
const sections = (Object.keys(sidebarSections) as SidebarSection[]).filter(id => !hiddenSections.includes(id));
const permanent: readonly SidebarSection[] = ['conversations', 'temporary', 'team', 'plugins'];
const optional: SidebarSection[] = sections.filter(id => !permanent.includes(id));
const storageKey = 'pi-studio:sidebar-pinned-sections';
const pinsChangedEvent = 'pi-studio:sidebar-pins-changed';

function readPins(): SidebarSection[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return optional.filter(id => Array.isArray(stored) && stored.includes(id));
  } catch { return []; }
}

export function SidebarRail({ section, hidden, onSelect, onSettings, teamAttentionCount = 0, unreadErrorCount = 0, onOpenLogs }: {
  section: SidebarSection | 'settings'; hidden: boolean;
  onSelect: (id: SidebarSection) => void; onSettings: () => void;
  teamAttentionCount?: number;
  unreadErrorCount?: number; onOpenLogs?: () => void;
}) {
  const [pins, setPins] = useState(readPins);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const overflowActive = section !== 'settings' && optional.includes(section) && !pins.includes(section);
  useEffect(() => { panel.current?.hidePopover(); }, [hidden, section]);
  useEffect(() => {
    const sync = () => setPins(readPins());
    window.addEventListener(pinsChangedEvent, sync);
    return () => window.removeEventListener(pinsChangedEvent, sync);
  }, []);

  function togglePin(key: SidebarSection) {
    const next = pins.includes(key) ? pins.filter(item => item !== key) : [...pins, key];
    setPins(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event(pinsChangedEvent));
    } catch { /* Keep window preference in memory. */ }
  }

  return <nav className="sidebar-rail" aria-label="主导航">
    <div className="sidebar-rail-sections">
      {sections.filter(key => !optional.includes(key) || pins.includes(key)).map(key => {
        const { label, icon: Icon } = sidebarSections[key];
        const hasAttention = key === 'team' && teamAttentionCount > 0;
        return <HintButton key={key} placement="right" data-sidebar-section={key}
          className={`icon-button sidebar-rail-button${section === key ? ' is-active' : ''}`}
          aria-current={section === key ? 'page' : undefined}
          aria-label={hasAttention ? `${label}（${teamAttentionCount} 项待处理）` : label}
          hint={hasAttention ? `${label} · ${teamAttentionCount} 项待处理` : label}
          onClick={() => onSelect(key)}>
          <Icon aria-hidden="true" />
          {hasAttention && <span className="sidebar-rail-dot" aria-hidden="true" />}
        </HintButton>;
      })}
      <HintButton placement="right" aria-label="更多" hint={overflowActive ? `当前栏目为${sidebarSections[section].label}，点此切换或固定栏目` : '打开更多栏目，或将常用栏目固定到侧边栏'}
        className={`icon-button sidebar-rail-button${overflowActive ? ' is-active' : ''}`}
        {...{ popovertarget: id }} aria-controls={id}>
        <Ellipsis aria-hidden="true" />
      </HintButton>
      <div ref={panel} id={id} {...{ popover: 'auto' }} role="group" aria-label="更多栏目" className="sidebar-more">
        <div className="sidebar-more-heading" aria-hidden="true"><span>打开栏目</span><span>固定</span></div>
        {optional.map(key => {
          const { label, icon: Icon } = sidebarSections[key];
          return <div key={key} className="sidebar-more-row">
            <button type="button" aria-current={section === key ? 'page' : undefined}
              onClick={() => { panel.current?.hidePopover(); onSelect(key); }}>
              <Icon aria-hidden="true" /><span>{label}</span>
            </button>
            <label title={pins.includes(key) ? '取消固定' : '固定到侧边栏'}>
              <input type="checkbox" aria-label={`固定${label}到侧边栏`} checked={pins.includes(key)} onChange={() => togglePin(key)} />
            </label>
          </div>;
        })}
      </div>
    </div>
    <div className="sidebar-bottom">
      {unreadErrorCount > 0 && onOpenLogs && (
        <HintButton
          placement="right"
          className="icon-button sidebar-rail-button sidebar-log-trigger"
          aria-label={`应用日志（${unreadErrorCount} 条未读错误）`}
          hint={`应用日志 · ${unreadErrorCount > 99 ? '99+' : unreadErrorCount} 条未读错误`}
          onClick={onOpenLogs}
        >
          <CircleAlert aria-hidden="true" />
        </HintButton>
      )}
      <HintButton placement="right" className={`icon-button sidebar-rail-button bottom-row${section === 'settings' ? ' is-active' : ''}`}
        aria-label="设置" aria-current={section === 'settings' ? 'page' : undefined}
        onClick={section === 'settings' ? undefined : onSettings}><Settings aria-hidden="true" /></HintButton>
    </div>
  </nav>;
}
