/**
 * Pure byte decoding and zoom helpers for client-side document viewers.
 * Decoding happens locally from data URLs without fetch() so strict CSP
 * connect-src policies stay intact in both dev and packaged Electron builds.
 */

export function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('无效的文件数据格式');
  const header = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  if (/;base64$/i.test(header)) {
    const binary = globalThis.atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
  return new TextEncoder().encode(decodeURIComponent(body));
}

export function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const bytes = dataUrlToUint8Array(dataUrl);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function clampZoom(value: number, min = 0.4, max = 3): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100));
}

export function formatZoomPercent(zoom: number): string {
  return `${Math.round(clampZoom(zoom, 0.1, 8) * 100)}%`;
}
