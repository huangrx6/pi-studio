import { useId, useRef } from 'react';
import type { LucideIcon } from 'lucide-react';
import { isComposingKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import '../styles/settings-navigation.css';

/** A settings page entry used by the shared settings shell. */
export type SettingsNavigationPage = {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Optional group label. Ungrouped entries stay in their original order. */
  group?: string;
  /** Optional keywords supplied by the page registry. */
  keywords?: readonly string[];
};

export type SettingsNavigationProps = {
  pages: readonly SettingsNavigationPage[];
  activeId: string;
  onSelect: (id: string) => void;
  onPreload?: (id: string) => void;
  ariaLabel?: string;
};

type SettingsNavigationGroup = {
  label?: string;
  pages: SettingsNavigationPage[];
};

/**
 * Settings categories in the sidebar navigation.
 */
export function SettingsNavigation({
  pages,
  activeId,
  onSelect,
  onPreload,
  ariaLabel = '设置导航',
}: SettingsNavigationProps) {
  const pagesRef = useRef<HTMLDivElement>(null);
  const navigationId = useId();
  const groups = groupPages(pages);
  const focusablePageId = pages.some((page) => page.id === activeId)
    ? activeId
    : pages[0]?.id;

  function pageButtons() {
    return Array.from(pagesRef.current?.querySelectorAll<HTMLButtonElement>('[data-settings-page]') || []);
  }

  function focusPageAt(index: number) {
    pageButtons().at(index)?.focus();
  }

  return (
    <nav className="sidebar-secondary settings-nav settings-navigation" aria-label={ariaLabel}>
      <div ref={pagesRef} id={navigationId} className="settings-navigation-pages">
        {groups.map((group, groupIndex) => (
          <div className="settings-nav-group" key={group.label || `ungrouped-${groupIndex}`}>
            {group.label && <div className="nav-section-label">{group.label}</div>}
            {group.pages.map((page) => {
              const Icon = page.icon;
              const active = activeId === page.id;
              return (
                <button
                  key={page.id}
                  type="button"
                  className={`settings-nav-row ${active ? 'is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  aria-label={page.label}
                  data-settings-page={page.id}
                  tabIndex={page.id === focusablePageId ? 0 : -1}
                  onMouseEnter={() => onPreload?.(page.id)}
                  onFocus={() => onPreload?.(page.id)}
                  onClick={() => onSelect(page.id)}
                  onKeyDown={(event) => {
                    if (isComposingKey(event.nativeEvent)) return;
                    const buttons = pageButtons();
                    const next = menuFocusIndex(event.key, buttons.indexOf(event.currentTarget), buttons.length, true);
                    if (next === null) return;
                    event.preventDefault();
                    focusPageAt(next);
                  }}
                >
                  <Icon aria-hidden="true" />
                  <span>{page.label}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
}

/** Groups follow their first registry occurrence; pages retain order within each group. */
function groupPages(pages: readonly SettingsNavigationPage[]): SettingsNavigationGroup[] {
  const groups: SettingsNavigationGroup[] = [];
  const indexByLabel = new Map<string, number>();

  for (const page of pages) {
    const label = page.group?.trim() || undefined;
    const key = label || '__ungrouped__';
    let index = indexByLabel.get(key);
    if (index === undefined) {
      index = groups.length;
      indexByLabel.set(key, index);
      groups.push({ label, pages: [] });
    }
    groups[index].pages.push(page);
  }

  return groups;
}
