import type { ReactNode } from 'react';
import type { TaskStatus } from './todo-status';
import '../styles/task-status-icon.css';

const marks: Record<Exclude<TaskStatus, 'active'>, ReactNode> = {
  pending: <circle cx="10" cy="10" r="6.25" />,
  completed: <>
    <circle cx="10" cy="10" r="6.5" fill="currentColor" fillOpacity="0.14" stroke="currentColor" />
    <path d="m7.2 10.2 2 2.1 3.8-4.3" />
  </>,
  blocked: <>
    <rect x="4.5" y="9" width="11" height="7.5" rx="2.2" />
    <path d="M7.2 9V7.1a2.8 2.8 0 0 1 5.6 0V9" />
  </>,
  unfinished: <>
    <circle cx="10" cy="10" r="6.25" />
    <path d="m7.2 12.8 5.6-5.6" />
  </>,
};

export function TaskStatusIcon({ status, label }: { status: TaskStatus; label?: string }) {
  if (status === 'active') {
    return (
      <span
        className="task-status-icon"
        data-status="active"
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        title={label}
      >
        <span className="task-active-dots" aria-hidden="true">
          <i data-dot="0" />
          <i data-dot="1" />
          <i data-dot="2" />
          <i data-dot="3" />
        </span>
      </span>
    );
  }
  return (
    <span
      className="task-status-icon"
      data-status={status}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
    >
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
        strokeLinejoin="round" aria-hidden="true">{marks[status]}</svg>
    </span>
  );
}
