import { useEffect, useId, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SideDrawer, DrawerTools } from './SideDrawer';
import { useModalDialog } from './useModalDialog';
import '../styles/detail-dialog.css';

/** Use the workspace panel for reference material and the native dialog for focused decisions. */
type DetailProps = {
  side?: boolean;
  itemKey?: string;
  page?: boolean;
  expandWidth?: 'reading' | 'wide';
  children: ReactNode | ((close: () => void, tools?: ReactNode, expanded?: boolean) => ReactNode);
  onClose: () => void;
  className?: string;
  label?: string;
  dismissable?: boolean;
};

export function DetailDialog(props: DetailProps) {
  const { side, className, label, children, onClose, dismissable, expandWidth } = props;
  if (!side) return <ModalDetail {...props} />;
  return <SideDrawer customHeader itemKey={props.itemKey} expandWidth={expandWidth} label={label || '详情'} onClose={onClose} beforeClose={() => dismissable !== false}>
    {({ requestClose, expanded }) => <div className={`detail-dialog ${className ?? ''}`}>
      {typeof children === 'function' ? children(() => requestClose(), <DrawerTools />, expanded) : children}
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
