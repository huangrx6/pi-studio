import {
  Bot, FileText, Globe, Image, Layers2, Pencil, Search, Sparkle, SquareTerminal, Wrench, type LucideIcon,
} from 'lucide-react';
import type { StepIconKind } from './narrative-stream-model.ts';

export type StepGlyphKind = StepIconKind | 'summary';

const stepIcons = {
  command: SquareTerminal,
  thinking: Sparkle,
  search: Search,
  edit: Pencil,
  read: FileText,
  web: Globe,
  verify: Image,
  agent: Bot,
  summary: Layers2,
  other: Wrench,
} satisfies Record<StepGlyphKind, LucideIcon>;

export function StepGlyph({ kind }: { kind: StepGlyphKind }) {
  const Icon = stepIcons[kind];
  return <Icon className="step-glyph" aria-hidden="true" />;
}
