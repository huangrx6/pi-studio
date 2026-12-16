import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { ModelSelection, ThinkingLevel } from '../../types/model-types';
import { CatalogModelDialog } from '../models/CatalogModelDialog';
import { ModelPickerTrigger } from '../models/ModelPickerDialog';

type Props = {
  selection: ModelSelection;
  disabled: boolean;
  deferredNotice?: string;
  onChoose: (modelRef: string, level: ThinkingLevel) => Promise<void>;
};

export function ScratchModelPicker({ selection, disabled, deferredNotice, onChoose }: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <ModelPickerTrigger className={selection.unavailable ? 'model-label is-unavailable' : 'model-label'}
      icon={selection.unavailable ? <TriangleAlert /> : <i className="pi-mark" aria-hidden="true" />}
      label="当前会话模型" caption={selection.label || '选择模型'}
      effort={selection.thinkingLevels.length > 1 ? selection.thinkingLevel : undefined}
      hint={deferredNotice}
      open={open} disabled={disabled} onOpen={() => setOpen(true)} />
    {open && <CatalogModelDialog selection={selection} disabled={disabled} deferredNotice={deferredNotice} onChoose={onChoose}
      resolveChoice={modelRef => window.piApi.temporaryModel({ modelRef })} onClose={() => setOpen(false)} />}
  </>;
}
