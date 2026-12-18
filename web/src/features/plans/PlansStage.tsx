import { TabIndicator } from '../../shared/ui/TabIndicator';
import { Search, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { CapabilityHeader } from '../../shared/ui/CapabilityHeader';

export function PlanStageFrame({ title, children }: { title: string; children: ReactNode }) {
  return <div className="ps-stage">
    <CapabilityHeader title={title} />
    {children}
  </div>;
}

export function PlanWorkspaceShell({
  title, splitLabel, description, actions, children, footer,
}: {
  title: string;
  splitLabel?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="ps-workspace">
      <div className="ps-workspace-shell">
        <CapabilityHeader title={title} splitLabel={splitLabel} description={description} actions={actions} />
        <div className="ps-workspace-body">{children}</div>
        {footer && <footer className="ps-workspace-foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function PlanFilters<T extends string>({
  label, filters, counts, selected, onSelect, query, onQuery, placeholder, children,
}: {
  label: string;
  filters: readonly { id: T; label: string }[];
  counts: Record<T, number>;
  selected: T;
  onSelect: (id: T) => void;
  query: string;
  onQuery: (value: string) => void;
  placeholder: string;
  children?: ReactNode;
}) {
  return (
    <div className="plan-filters">
      <div className="plan-filter-tabs" role="group" aria-label={`按${label}状态筛选`}>
        {filters.map(item => (
          <button key={item.id} type="button" aria-pressed={selected === item.id} onClick={() => onSelect(item.id)}>
            {item.label} <span>{counts[item.id]}</span>
          </button>
        ))}
        <TabIndicator />
      </div>
      <div className="plan-filter-tools">
        {children}
        <div className="plan-search">
          <Search aria-hidden="true" />
          <input type="search" value={query} onChange={event => onQuery(event.target.value)}
            placeholder={placeholder} aria-label={`搜索${label}`} />
          {query && <button type="button" aria-label="清空搜索" onClick={() => onQuery('')}><X size={13} /></button>}
        </div>
      </div>
    </div>
  );
}
