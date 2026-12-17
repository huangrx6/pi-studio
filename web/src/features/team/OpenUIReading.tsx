import { Component, lazy, Suspense, type ReactNode } from 'react';
import type { OpenUIBoard } from './board-reading';
import type { BoardCardState, BoardCardActionEvent } from './board-v2';

const BoardOpenUI = lazy(() => {
  // react-lang auto-mounts an external devtools script on import in development.
  // This renderer must stay local in development builds as well.
  if (import.meta.env.DEV) Object.assign(globalThis, { [Symbol.for('openui.devtools.autoMount')]: true });
  return import('./BoardOpenUI');
});

export type ReadingProps = {
  scene: OpenUIBoard;
  turnId?: string;
  preview?: boolean;
  question?: string;
  image?: string;
  streaming?: boolean;
  tailBrush?: ReactNode;
  cardState?: BoardCardState;
  onOpenFile?: (path: string) => void;
  onCardAction?: (event: BoardCardActionEvent) => void;
};

class ReadingBoundary extends Component<
  { children: ReactNode; fallback: ReactNode; responseKey: string },
  { failed: boolean; failedKey: string }
> {
  state = { failed: false, failedKey: '' };
  static getDerivedStateFromError() { return { failed: true }; }
  static getDerivedStateFromProps(
    props: { responseKey: string },
    state: { failed: boolean; failedKey: string },
  ) {
    if (state.failed && state.failedKey && state.failedKey !== props.responseKey) {
      return { failed: false, failedKey: '' };
    }
    return null;
  }
  componentDidCatch() {
    this.setState({ failed: true, failedKey: this.props.responseKey });
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function OpenUIReading({ fallback, ...props }: ReadingProps & { fallback: ReactNode }) {
  const original = fallback || <span>{props.scene.alt}</span>;
  return <ReadingBoundary key={props.turnId || 'openui-reading'} responseKey={props.scene.response} fallback={original}>
    <Suspense fallback={original}><BoardOpenUI {...props} fallback={original} /></Suspense>
  </ReadingBoundary>;
}
