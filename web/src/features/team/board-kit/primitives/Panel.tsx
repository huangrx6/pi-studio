import type { ReactNode } from 'react';
import { Card } from '@openuidev/react-components';
import { InkFrame } from './InkFrame';
import { KitIcon } from './KitIcon';
import { KitPattern } from './patterns';

export function Panel({
  title,
  icon,
  pattern,
  tools,
  className,
  children,
}: {
  title: string;
  icon?: string;
  pattern?: string;
  tools?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card width="full" className={className ? `oui-panel ${className}` : 'oui-panel'}>
      <InkFrame />
      {pattern && <KitPattern name={pattern} className="kit-panel-pattern" />}
      <div className="oui-heading">
        <strong className="kit-panel-title">
          {icon && <KitIcon name={icon} size={15} className="kit-panel-icon" />}
          <span>{title}</span>
        </strong>
        {tools}
      </div>
      {children}
    </Card>
  );
}
