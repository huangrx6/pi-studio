import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { CanvasStyleContext, useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { useToast } from '../../shared/ui/Toast';
import type { BoardStyle, TeamThread } from '../../types/team';

type StyleChoice = { style: BoardStyle; select: (style: BoardStyle) => void };
const BoardStyleContext = createContext<StyleChoice | null>(null);

export function useBoardStyle() {
  return useContext(BoardStyleContext);
}

export function BoardStyleProvider({ style, select, children }: StyleChoice & { children: ReactNode }) {
  const choice = useMemo(() => ({ style, select }), [style, select]);
  return <BoardStyleContext.Provider value={choice}>
    <CanvasStyleContext.Provider value={style === 'poster' ? 'minimal' : 'sketch'}>
      {children}
    </CanvasStyleContext.Provider>
  </BoardStyleContext.Provider>;
}

export function ThreadBoardStyle({ thread, children }: { thread: TeamThread; children: ReactNode }) {
  const toast = useToast();
  const legacy = useCanvasStyle();
  const [choice, setChoice] = useState<{ id: string; style: BoardStyle }>();
  const style = choice?.id === thread.id ? choice.style : thread.boardStyle || (legacy === 'minimal' ? 'poster' : 'sketch');
  // Drop the optimistic selection once the authoritative thread projection arrives.
  useEffect(() => {
    setChoice(current => current?.id !== thread.id || current.style === thread.boardStyle ? undefined : current);
  }, [thread.id, thread.boardStyle]);
  const select = useCallback(async (next: BoardStyle) => {
    if (next === style) return;
    const request = { id: thread.id, style: next };
    setChoice(request);
    try {
      await window.piApi.teamThreadUpdate(thread.id, { boardStyle: next });
    } catch (error) {
      setChoice(current => current === request ? undefined : current);
      toast.error(error);
    }
  }, [style, thread.id, toast]);
  return <BoardStyleProvider style={style} select={select}>{children}</BoardStyleProvider>;
}
