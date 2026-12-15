import type { ReactNode } from 'react';
import {
  Activity, Archive, ArrowLeftRight, Bell, Blocks, Bot, CalendarClock, ChartNoAxesColumn, CirclePause,
  Clock3, FileCode2, FileSearch, FolderOpen, GitBranch, Globe, HardDrive, Info, KeyRound, Keyboard,
  LayoutTemplate, ListChecks, Mic, Monitor, MonitorSmartphone, Network, Package,
  Palette, PanelsTopLeft, PenLine, Plug, QrCode, ScrollText, Server, Settings2, ShieldCheck, Smartphone,
  SquareTerminal, Workflow, Wrench, type LucideIcon,
} from 'lucide-react';
import '../styles/studio-artwork.css';

// One semantic glyph per subject, shared by headings, first-use prompts and inline notices.
const subjects = {
  bots: Bot, templates: LayoutTemplate, plugins: Package, mcp: Plug, skills: FileCode2, extensions: Blocks,
  schedule: CalendarClock, plans: ListChecks, runs: Clock3, hosts: Server, files: FolderOpen,
  ports: ArrowLeftRight, jobs: SquareTerminal, pairing: QrCode, devices: MonitorSmartphone, relay: Network,
  general: Settings2, appearance: Palette, notifications: Bell, shortcuts: Keyboard, speech: Mic,
  models: Blocks, usage: ChartNoAxesColumn, 'request-events': Activity, agents: Bot, subagents: Workflow,
  tools: Wrench, permissions: ShieldCheck, harness: ScrollText, secrets: KeyRound, terminal: SquareTerminal,
  browser: Globe, 'desktop-control': Monitor, git: GitBranch, network: Network, archives: Archive,
  storage: HardDrive, mobile: Smartphone, about: Info, search: FileSearch, paused: CirclePause,
  activity: Activity, apps: PanelsTopLeft, scratchpad: PenLine,
} satisfies Record<string, LucideIcon>;

export type ArtworkSubject = keyof typeof subjects;

export function StudioArtwork({ scene, size = 'small' }: {
  scene: ArtworkSubject;
  size?: 'glyph' | 'small' | 'large';
}) {
  const Icon = subjects[scene] ?? Info;
  return <span className="studio-artwork" data-scene={scene} data-size={size} aria-hidden="true">
    {size !== 'glyph' && <svg viewBox="0 0 120 104" fill="none" className="studio-artwork-paper">
      <rect x="19" y="18" width="68" height="74" rx="12" transform="rotate(-12 53 55)" />
      <rect x="32" y="12" width="68" height="76" rx="12" transform="rotate(7 66 50)" />
    </svg>}
    <Icon />
  </span>;
}

/** Full-page entry point with a single invitation and contextual controls. */
export function FeatureEmptyState({ scene, title, children, description, heading: Heading = 'h1' }: {
  scene: ArtworkSubject;
  title: string;
  description?: string;
  children?: ReactNode;
  heading?: 'h1' | 'h2' | 'h3';
}) {
  return <section className="feature-empty">
    <StudioArtwork scene={scene} size="large" />
    <div className="feature-empty-content">
      <Heading>{title}</Heading>
      {description && <p>{description}</p>}
      {children && <div className="feature-empty-actions">{children}</div>}
    </div>
  </section>;
}
