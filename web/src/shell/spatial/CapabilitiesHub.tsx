import { PageRegion } from '../../shared/ui/PageLoading';
import type { LucideIcon } from 'lucide-react';
import { studioIcons } from '../../shared/ui/studio-icons';
import type { ReactNode } from 'react';
import { hostsMenu, mobileMenu, pluginMenu } from '../layout/app-shell-config';
import type { CapabilitiesTab } from './spatial-types';
import { cancelStudioPageTransition, changeStudioPage } from '../../shared/lib/studio-transition';
import '../styles/capabilities.css';

const capabilityGroups = [
  { id: 'plugins', label: '能力扩展', items: pluginMenu },
  { id: 'plans', label: '计划任务', items: [
    { id: 'schedule', label: '执行日程', icon: studioIcons.schedule },
    { id: 'plans', label: '全部计划', icon: studioIcons.plans },
    { id: 'runs', label: '运行记录', icon: studioIcons.runs },
  ] },
  { id: 'hosts', label: '远程主机', items: hostsMenu },
  { id: 'mobile', label: '移动端', items: mobileMenu },
] as const satisfies readonly {
  id: CapabilitiesTab;
  label: string;
  items: readonly { id: string; label: string; icon: LucideIcon }[];
}[];

export type CapabilityPages = {
  [Group in typeof capabilityGroups[number] as Group['id']]: {
    value: Group['items'][number]['id'];
    select: (value: Group['items'][number]['id']) => void;
  };
};

/** Breadcrumb and sidebar use identical selection and active-page rules. */
export function capabilityNavigation(tab: CapabilitiesTab, pages: CapabilityPages, onSelectTab: (tab: CapabilitiesTab) => void) {
  return capabilityGroups.map(group => {
    const page = pages[group.id];
    return {
      id: group.id,
      label: group.label,
      items: group.items.map(item => ({
        ...item,
        group: group.label,
        active: tab === group.id && item.id === page.value,
        select() {
          if (tab === group.id && item.id === page.value) return cancelStudioPageTransition();
          void changeStudioPage('capabilities', () => {
            // The registry ties the page selector to the items in its own group.
            (page.select as (value: string) => void)(item.id);
            if (tab !== group.id) onSelectTab(group.id);
          });
        },
      })),
    };
  });
}

export function CapabilitiesNavigation({ navigation }: { navigation: ReturnType<typeof capabilityNavigation> }) {
  return <nav className="spatial-subnav" aria-label="能力中心">
    {navigation.map(group => (
      <section key={group.id} aria-label={group.label}>
        <h2>{group.label}</h2>
        {group.items.map(({ id, label, icon: Icon, active, select }) => (
          <button key={id} type="button" aria-label={label} aria-current={active ? 'page' : undefined} onClick={select}>
            <Icon size={16} aria-hidden="true" /><span>{label}</span>
          </button>
        ))}
      </section>
    ))}
  </nav>;
}

export function CapabilitiesHub({ navigation, children }: {
  navigation: ReturnType<typeof capabilityNavigation>;
  children: ReactNode;
}) {
  // Plans share the loaded list and the chosen plan when following a history link.
  // Keep the shell mounted, but let other groups dispose their page-owned state.
  const activeKey = navigation
    .flatMap(group => group.items.filter(item => item.active).map(item => group.id === 'plans' ? group.id : `${group.id}:${item.id}`))
    .join(',') || 'capabilities';
  return <div className="spatial-cap-shell">
    <div className="spatial-cap-content">
      <PageRegion>
        <div key={activeKey} className="spatial-cap-stage">{children}</div>
      </PageRegion>
    </div>
  </div>;
}
