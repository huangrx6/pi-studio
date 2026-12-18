import { useEffect, useId, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SideDrawer, type SideDrawerProps } from './SideDrawer';
import { useModalDialog } from './useModalDialog';
import '../styles/detail-dialog.css';

/** Use the workspace panel for reference material and the native dialog for focused decisions. */
type DetailProps = Pick<SideDrawerProps, 'title' | 'closeLabel' | 'icon' | 'heading' | 'layout'> & {
  side?: boolean;
  itemKey?: string;
  page?: boolean;
  children: ReactNode | ((close: () => void, expanded?: boolean) => ReactNode);
  onClose: () => void;
  className?: string;
  label?: string;
  dismissable?: boolean;
  onClosing?: () => void;
};

export function DetailDialog(props: DetailProps) {
  const { side, className, label, children, onClose, dismissable, title, closeLabel, icon, heading, layout } = props;
  if (!side) return <ModalDetail {...props} />;
  return <SideDrawer itemKey={props.itemKey} title={title} closeLabel={closeLabel} icon={icon} heading={heading}
    layout={layout} closeDisabled={dismissable === false} label={label || '详情'} onClose={onClose} beforeClose={() => {
      if (dismissable === false) return false;
      props.onClosing?.();
      return true;
    }}>
    {({ requestClose, expanded }) => <div className={`detail-dialog ${className ?? ''}`}>
      {typeof children === 'function' ? children(() => requestClose(), expanded) : children}
    </div>}
  </SideDrawer>;
}

function ModalDetail({ children, onClose, className = '', label, dismissable = true, page }: DetailProps) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const titleId = useId();
  const close = () => { if (dismissable) void dismiss(onClose); };

  useEffect(() => {
    if (label) return;
    const heading = dialogRef.current?.querySelector('h2, h1, h3');
    if (heading) {
      if (!heading.id) heading.id = titleId;
      dialogRef.current?.setAttribute('aria-labelledby', heading.id);
    }
  }, [dialogRef, label, titleId]);

  return createPortal(
    <dialog ref={dialogRef} className="detail-overlay native-dialog-motion" data-page={page || undefined} aria-label={label || '详情'} onKeyDown={onKeyDown}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className={`detail-dialog ${className}`}>{typeof children === 'function' ? children(close) : children}</div>
    </dialog>,
    document.body,
  );
}
