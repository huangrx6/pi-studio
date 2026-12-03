import { useEffect, useState } from 'react';
import type { VisualStyle } from '../../shared/lib/preferences';
import { useVisualStyle } from '../../shared/lib/visual-style';
import monolithDark from './assets/hosts-hero-dark.webp';
import monolithLight from './assets/hosts-hero-light.webp';
import auroraDark from './assets/covers/aurora-dark.webp';
import auroraLight from './assets/covers/aurora-light.webp';
import emberDark from './assets/covers/ember-dark.webp';
import emberLight from './assets/covers/ember-light.webp';
import glacierDark from './assets/covers/glacier-dark.webp';
import glacierLight from './assets/covers/glacier-light.webp';
import emeraldDark from './assets/covers/emerald-dark.webp';
import emeraldLight from './assets/covers/emerald-light.webp';
import popMonolithDark from './assets/pop-hosts-hero-dark.webp';
import popMonolithLight from './assets/pop-hosts-hero-light.webp';
import popAuroraDark from './assets/covers/pop-aurora-dark.webp';
import popAuroraLight from './assets/covers/pop-aurora-light.webp';
import popEmberDark from './assets/covers/pop-ember-dark.webp';
import popEmberLight from './assets/covers/pop-ember-light.webp';
import popGlacierDark from './assets/covers/pop-glacier-dark.webp';
import popGlacierLight from './assets/covers/pop-glacier-light.webp';
import popEmeraldDark from './assets/covers/pop-emerald-dark.webp';
import popEmeraldLight from './assets/covers/pop-emerald-light.webp';

export type HostCoverPresetId = 'monolith' | 'aurora' | 'ember' | 'glacier' | 'emerald';

export type HostCoverPreset = {
  id: HostCoverPresetId;
  label: string;
  dark: string;
  light: string;
};

export type HostCoverChoice =
  | { kind: 'preset'; id: HostCoverPresetId }
  | { kind: 'custom'; url: string; dataUrl?: string };

export const HOST_COVER_PRESETS: readonly HostCoverPreset[] = [
  { id: 'monolith', label: '算力棱柱', dark: monolithDark, light: monolithLight },
  { id: 'aurora', label: '极光流光', dark: auroraDark, light: auroraLight },
  { id: 'ember', label: '熔金地平', dark: emberDark, light: emberLight },
  { id: 'glacier', label: '冰川银雾', dark: glacierDark, light: glacierLight },
  { id: 'emerald', label: '翡翠波纹', dark: emeraldDark, light: emeraldLight },
];

export const HOST_POP_COVER_PRESETS: readonly HostCoverPreset[] = [
  { id: 'monolith', label: '算力棱柱', dark: popMonolithDark, light: popMonolithLight },
  { id: 'aurora', label: '极光流光', dark: popAuroraDark, light: popAuroraLight },
  { id: 'ember', label: '熔金地平', dark: popEmberDark, light: popEmberLight },
  { id: 'glacier', label: '冰川银雾', dark: popGlacierDark, light: popGlacierLight },
  { id: 'emerald', label: '翡翠波纹', dark: popEmeraldDark, light: popEmeraldLight },
];

export function hostCoverPresetsForStyle(visualStyle: VisualStyle): readonly HostCoverPreset[] {
  return visualStyle === 'pop3d' ? HOST_POP_COVER_PRESETS : HOST_COVER_PRESETS;
}

export function useHostCoverPresets(): readonly HostCoverPreset[] {
  return hostCoverPresetsForStyle(useVisualStyle());
}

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
  visualStyle: VisualStyle = 'sculpture',
): HostCoverPreset {
  const presets = hostCoverPresetsForStyle(visualStyle);
  if (!hostId) return presets[fallbackIndex % presets.length];
  let hash = 0;
  for (let i = 0; i < hostId.length; i += 1) {
    hash = ((hash << 5) - hash + hostId.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % presets.length;
  return presets[idx];
}

export function resolveHostCoverUrls(
  hostId: string,
  coverMap: Record<string, HostCoverChoice>,
  fallbackIndex = 0,
  visualStyle: VisualStyle = 'sculpture',
): { dark: string; light: string; isCustom: boolean } {
  const presets = hostCoverPresetsForStyle(visualStyle);
  const saved = coverMap[hostId];
  const customSrc = customCoverSrc(saved);
  if (customSrc) {
    return { dark: customSrc, light: customSrc, isCustom: true };
  }
  if (saved?.kind === 'preset') {
    const matched = presets.find((p) => p.id === saved.id);
    if (matched) return { dark: matched.dark, light: matched.light, isCustom: false };
  }
  const fallback = defaultPresetForHost(hostId, fallbackIndex, visualStyle);
  return { dark: fallback.dark, light: fallback.light, isCustom: false };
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
