import { CircleDashed, CircleCheck, CircleAlert, ScanEye } from 'lucide-react';
import type { TeamThread } from '../../types/team';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { SUBSTATE_LABEL } from '../../features/team/team-display';
import { boardLabels } from './boards';

const icons = { pending: CircleDashed, needs_you: CircleAlert, ready: ScanEye, settled: CircleCheck };

export function BoardStatus({ board }: { board: TeamThread }) {
  const state = board.internalSubstate === 'answered' ? 'settled' : board.displayState;
  const Icon = state === 'running' ? null : icons[state];
  return <span className="spatial-board-status" data-state={state}>
    {Icon ? <Icon size={14} /> : <LiveIndicatorGlyph />}
    {SUBSTATE_LABEL[board.internalSubstate] || boardLabels[state]}
  </span>;
}
