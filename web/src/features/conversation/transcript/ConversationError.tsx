import { Accordion } from '../../../shared/ui/Accordion';
import { X } from 'lucide-react';
import { errorText } from '../../../shared/lib/error-text';
import { conversationErrorPresentation } from './error-presentation';
import '../styles/conversation-error.css';

/** Show the actual reason once; expansion never resubmits a task. */
export function ConversationError({
  message,
  onDismiss,
  onAction,
  actionLabel,
  actionBusy = false,
  actionBusyLabel = '正在连接…',
  className = '',
  announce = true,
}: {
  message: string;
  onDismiss?: () => void;
  onAction?: () => void;
  actionLabel?: string;
  actionBusy?: boolean;
  actionBusyLabel?: string;
  announce?: boolean;
  className?: string;
}) {
  const { summary, details } = conversationErrorPresentation(errorText(message));
  return <div className={`error-card conversation-error ${onDismiss ? 'has-dismiss' : ''} ${className}`.trim()} role={announce ? 'alert' : undefined}>
    <p>{summary}</p>
    {details && <Accordion key={message} className="conversation-error-details" summary="查看详情" compact>
      <pre>{details}</pre>
    </Accordion>}
    {onAction && actionLabel && <button
      type="button"
      className="conversation-error-action"
      disabled={actionBusy}
      aria-busy={actionBusy || undefined}
      onClick={onAction}
    >{actionBusy ? actionBusyLabel : actionLabel}</button>}
    {onDismiss && <button type="button" className="error-card-close" aria-label="关闭错误提示" title="关闭" onClick={onDismiss}><X /></button>}
  </div>;
}
