import {
  Activity, Archive, ArrowLeftRight, Bell, Bot, Box, Calendar, ChartNoAxesColumn,
  Clock3, Code, Command, Contrast, FileSearch, Folder, Globe, HardDrive, Hexagon, Info, Key,
  Layers2, LayoutTemplate, ListCheck, Mic, Monitor, MonitorSmartphone, Network, PanelTop,
  PanelsTopLeft, PenLine, Plug, ScanLine, ScrollText, Server, Settings2, Shield, ShieldCheck,
  Smartphone, SquareTerminal, Terminal, UserRound, Workflow, Wrench, createLucideIcon, type LucideIcon,
} from 'lucide-react';

export const BranchIcon = createLucideIcon('Branch', [
  ['path', { d: 'M6 3.5v17M6 15c6 0 12-4 12-11.5', key: 'branch' }],
]);

// Navigation, page titles and empty states share the same outline for each destination.
export const studioIcons = {
  plugins: Box, mcp: Plug, skills: Code, extensions: Layers2,
  schedule: Calendar, plans: ListCheck, runs: Clock3,
  hosts: Server, files: Folder, ports: ArrowLeftRight, jobs: SquareTerminal,
  pairing: ScanLine, devices: MonitorSmartphone, relay: Network,

  general: Settings2, appearance: Contrast, notifications: Bell, shortcuts: Command, speech: Mic,
  models: Hexagon, usage: ChartNoAxesColumn, 'request-events': Activity,
  agents: Terminal, 'agent-profiles': Shield, 'agent-roles': UserRound, secrets: Key,
  'floating-workspace': PanelsTopLeft, terminal: SquareTerminal, browser: PanelTop,
  'desktop-control': Monitor, git: BranchIcon, mobile: Smartphone,
  network: Globe, archives: Archive, storage: HardDrive, about: Info,

  bots: Bot, templates: LayoutTemplate, subagents: Workflow, tools: Wrench,
  downloads: Folder, history: Clock3, permissions: ShieldCheck, harness: ScrollText, search: FileSearch,
  activity: Activity, apps: PanelsTopLeft, scratchpad: PenLine,
} satisfies Record<string, LucideIcon>;
