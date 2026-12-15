export type BoardPoint = [number, number];

export type BoardMode = 'auto' | 'html' | 'sketch' | 'interactive' | 'image';
export type BoardWidget = { version: 1; kind: 'widget'; alt: string; html: string };
export type BoardHtmlCard = {
  version: 1;
  kind: 'html';
  alt: string;
  html: string;
  /** Signed persistent sandbox shell injected at the IPC projection boundary. */
  shellHtml?: string;
};
export type BoardCardState = {
  chosen?: { actionId?: string; value?: string; label?: string; at?: number };
  decision?: { status: 'approved' | 'rejected'; note?: string; at?: number };
  checks?: Record<string, boolean>;
  style?: 'sketch' | 'poster';
};
export type BoardCardStatePatch = Partial<BoardCardState>;
export type BoardCardActionEvent =
  | { action: 'choose'; actionId?: string; value: string; label: string }
  | { action: 'approve' | 'reject'; actionId?: string; value?: string; label?: string }
  | { action: 'branch'; actionId?: string; value?: string; label: string; prompt?: string }
  | { action: 'quote'; actionId?: string; value?: string; label: string }
  | { action: 'check'; checkId: string; checked: boolean };
export type CanvasIcon = keyof typeof import('./BoardSceneParts').icons;
export type CanvasTone = 'ink' | 'accent' | 'muted' | 'positive' | 'warning' | 'negative' | 'violet' | 'teal';

// Positions are fractions of the local logical canvas, or of the contained
// image for slot annotations. They never refer to the outer camera or cards.
type Atom = { id: string; tone?: CanvasTone };
export type CanvasRect = { x: number; y: number; w: number; h: number };
export type CanvasArrow = Atom & {
  kind: 'arrow'; fromId?: string; toId?: string; from: BoardPoint; to: BoardPoint; via?: BoardPoint; route?: BoardPoint[]; labelAt?: BoardPoint; label?: string; dashed?: boolean;
};
export type CanvasCallout = Atom & CanvasRect & {
  kind: 'callout'; text: string; style: 'highlight' | 'circle' | 'sticky';
};
export type CanvasPath = Atom & {
  kind: 'path'; points: BoardPoint[]; curve?: 'linear' | 'smooth' | 'bezier'; dashed?: boolean; closed?: boolean;
  caption?: string; fill?: 'soft' | 'solid';
};
export type CanvasElement = CanvasArrow | CanvasCallout | CanvasPath
  | (Atom & { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; caption?: string; label?: string })
  | (Atom & CanvasRect & (
    | { kind: 'zone'; label: string; sideLabelWidth?: number }
    | { kind: 'box'; shape: 'rect' | 'rounded' | 'diamond' | 'cylinder' | 'pill' | 'symbol'; icon?: CanvasIcon; emphasis?: boolean; label: string; detail?: string }
    | { kind: 'text'; text: string; size?: 'sm' | 'md' | 'lg'; align?: 'left' | 'center' | 'right' }
    | { kind: 'formula'; tex: string }
    | { kind: 'table'; columns: string[]; rows: string[][] }
    | { kind: 'icon'; name: CanvasIcon; label?: string }
    | { kind: 'image'; assetId: string; alt: string }
  ));
export type BoardCanvasScene = {
  version: 2; kind: 'canvas'; alt: string; canvasSize?: [number, number]; elements: CanvasElement[];
  imageSlot?: {
    prompt: string; caption: string; aspectRatio: '16:9' | '1:1' | '4:3' | '3:4';
    assetId?: string; annotations: (CanvasArrow | CanvasCallout)[];
  };
};
