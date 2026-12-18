import { useEffect, useState } from 'react';
import server from './assets/covers/server.webp';
import orbit from '../../shared/assets/orbit.webp';
import jobs from './assets/covers/jobs.webp';
import files from '../../shared/assets/files.webp';
import bridge from './assets/covers/bridge.webp';

export type HostCoverPresetId = 'monolith' | 'aurora' | 'ember' | 'glacier' | 'emerald';

export type HostCoverPreset = {
  id: HostCoverPresetId;
  label: string;
  src: string;
};

export type HostCoverChoice =
  | { kind: 'preset'; id: HostCoverPresetId }
  | { kind: 'custom'; url: string; dataUrl?: string };

// Preset ids are persisted per host, independent of the artwork.
export const HOST_COVER_PRESETS: readonly HostCoverPreset[] = [
  { id: 'monolith', label: '服务器', src: server },
  { id: 'aurora', label: '卫星', src: orbit },
  { id: 'ember', label: '齿轮', src: jobs },
  { id: 'glacier', label: '文件夹', src: files },
  { id: 'emerald', label: '吊桥', src: bridge },
];

const STORAGE_KEY = 'pi-studio:remote-host-covers:v1';
const CHANGE_EVENT = 'pi-studio:remote-host-covers-changed';
const MANAGED_COVER_PREFIX = 'pi-media://remote-host-cover/';

export function isManagedHostCoverUrl(value: string | undefined | null): value is string {
  return typeof value === 'string' && value.startsWith(MANAGED_COVER_PREFIX);
}

export function customCoverSrc(choice: HostCoverChoice | null | undefined): string {
  if (!choice || choice.kind !== 'custom') return '';
  return choice.url || choice.dataUrl || '';
}

export async function removeManagedHostCover(url: string | undefined | null): Promise<void> {
  if (!isManagedHostCoverUrl(url)) return;
  try {
    await window.piApi?.remoteHostRemoveCover?.(url);
  } catch {
    // Best-effort cleanup; never block UI actions.
  }
}

function readCoverMap(): Record<string, HostCoverChoice> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, HostCoverChoice>) : {};
  } catch {
    return {};
  }
}

function writeCoverMap(next: Record<string, HostCoverChoice>) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  } catch {
    // Ignore quota errors gracefully.
  }
}

export function getHostCover(hostId: string): HostCoverChoice | null {
  if (!hostId) return null;
  const map = readCoverMap();
  return map[hostId] || null;
}

export function setHostCover(hostId: string, choice: HostCoverChoice | null) {
  if (!hostId) return;
  const map = readCoverMap();
  if (!choice) {
    delete map[hostId];
  } else {
    map[hostId] = choice;
  }
  writeCoverMap(map);
}

export async function deleteHostCover(hostId: string): Promise<void> {
  if (!hostId) return;
  const existing = getHostCover(hostId);
  setHostCover(hostId, null);
  const existingUrl = customCoverSrc(existing);
  if (isManagedHostCoverUrl(existingUrl)) {
    await removeManagedHostCover(existingUrl);
  }
}

export function defaultPresetForHost(
  hostId: string,
  fallbackIndex = 0,
): HostCoverPreset {
  const presets = HOST_COVER_PRESETS;
  if (!hostId) return presets[fallbackIndex % presets.length];
  let hash = 0;
  for (let i = 0; i < hostId.length; i += 1) {
    hash = ((hash << 5) - hash + hostId.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % presets.length;
  return presets[idx];
}

export function resolveHostCover(hostId: string, coverMap: Record<string, HostCoverChoice>) {
  const saved = coverMap[hostId];
  const src = customCoverSrc(saved);
  if (src) return { src, isCustom: true };
  const preset = saved?.kind === 'preset' ? HOST_COVER_PRESETS.find(p => p.id === saved.id) : undefined;
  return { src: (preset ?? defaultPresetForHost(hostId)).src, isCustom: false };
}

export function useHostCoverMap(): Record<string, HostCoverChoice> {
  const [map, setMap] = useState<Record<string, HostCoverChoice>>(() => readCoverMap());

  useEffect(() => {
    const sync = () => setMap(readCoverMap());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return map;
}

/** Browser-only fallback when native Electron cover picker is unavailable. */
export async function readCustomCoverFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择图片文件（PNG / JPG / WebP）');
  }
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });

  return await new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const maxW = 960;
      const maxH = 420;
      const scale = Math.min(1, maxW / img.width, maxH / img.height);
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(rawUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => reject(new Error('无法解析所选图片'));
    img.src = rawUrl;
  });
}
