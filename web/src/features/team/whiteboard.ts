export type Point = [number, number];
export type Camera = { x: number; y: number; zoom: number };
export type Ink = 'ink' | 'blue' | 'red' | 'green' | 'gold';
type Position = { id: string; x: number; y: number; color: Ink; anchor?: string };
export type Annotation = Position & { kind: 'text' | 'note'; text: string };
export type Stroke = Position & { kind: 'pen' | 'marker' | 'box' | 'ellipse' | 'arrow'; points: Point[] };
export type Mark = Annotation | Stroke;
export type WhiteboardDocument = {
  version: 1;
  width: number;
  marks: Mark[];
  offsets: Record<string, Point>;
  pins?: Record<string, number>;
  hiddenByUser?: string[];
};
export type WhiteboardSnapshot = { revision: number; doc: WhiteboardDocument | null };

// Earlier snapshots saved raw statement IDs. Re-key in memory only, and
// prefer existing namespaced entries when both spellings occur in one doc.
export function restoreBlockKeys(doc: WhiteboardDocument | null): WhiteboardDocument | null {
  if (!doc) return null;
  const key = (id: string) => id === 'intro' || id === 'board-intro' ? 'sys-intro'
    : /^[A-Za-z]\w{0,63}$/.test(id) ? 'blk-' + id : id;
  function remap<T>(record: Record<string, T>) {
    return Object.fromEntries(Object.entries(record).map(([id, value]) => [key(id), record[key(id)] ?? value]));
  }
  return {
    ...doc,
    offsets: remap(doc.offsets),
    ...(doc.pins && { pins: remap(doc.pins) }),
    ...(doc.hiddenByUser && { hiddenByUser: doc.hiddenByUser.map(key) }),
    marks: doc.marks.map(mark => mark.anchor ? { ...mark, anchor: key(mark.anchor) } : mark),
  };
}

export const roundCoord = (v: number) => Math.round(v * 10) / 10;

export function worldPoint(camera: Camera, [x, y]: Point): Point {
  return [(x - camera.x) / camera.zoom, (y - camera.y) / camera.zoom];
}

// Preserve the world point under the cursor even at either zoom limit.
export function zoomAt(camera: Camera, point: Point, ratio: number): Camera {
  const zoom = Math.max(.12, Math.min(4, camera.zoom * ratio));
  const [x, y] = worldPoint(camera, point);
  return { x: point[0] - x * zoom, y: point[1] - y * zoom, zoom };
}

export function strokePath({ kind, points }: Stroke): string {
  const [x, y] = points[0];
  if (kind === 'box') return 'M0 0H' + x + 'V' + y + 'H0Z';
  if (kind === 'ellipse') {
    const radius = Math.abs(x / 2) + ' ' + Math.abs(y / 2);
    return 'M0 ' + y / 2 + 'A' + radius + ' 0 1 0 ' + x + ' ' + y / 2 + 'A' + radius + ' 0 1 0 0 ' + y / 2 + 'Z';
  }
  if (kind === 'arrow') {
    const angle = Math.atan2(y, x);
    const size = Math.min(16, Math.hypot(x, y) * .38);
    const tip = (a: number) => [x - Math.cos(a) * size, y - Math.sin(a) * size];
    return 'M0 0L' + points[0] + 'M' + tip(angle - .52) + 'L' + points[0] + 'L' + tip(angle + .52);
  }
  if (points.length === 1) return 'M0 0h.1';
  let path = 'M0 0';
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b] = points[i], [c, d] = points[i + 1];
    path += 'Q' + points[i] + ' ' + roundCoord((a + c) / 2) + ' ' + roundCoord((b + d) / 2);
  }
  return path + 'L' + points.at(-1);
}

export function moveMark<T extends Mark>(mark: T, dx: number, dy: number): T {
  return { ...mark, x: roundCoord(mark.x + dx), y: roundCoord(mark.y + dy) };
}

export function putMark(doc: WhiteboardDocument, mark: Mark): WhiteboardDocument {
  const marks = doc.marks.some(m => m.id === mark.id)
    ? doc.marks.map(m => m.id === mark.id ? mark : m) : [...doc.marks, mark];
  return { ...doc, marks };
}
