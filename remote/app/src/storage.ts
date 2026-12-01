import * as SecureStore from 'expo-secure-store';
import {
  base64UrlDecode,
  base64UrlEncode,
  formatFingerprint,
  generateX25519Keypair,
} from '@pi-studio/remote-protocol';
import type { ThemePackId } from './theme';
import type { PairedHostRecord } from './types';

const KEYPAIR_KEY = 'pi_remote_device_keypair_v1';
const HOST_INDEX_KEY = 'pi_remote_host_ids_v1';
const LEGACY_THEME_KEY = 'pi_remote_theme_pref_v1';
const THEME_PACK_KEY = 'pi_remote_theme_pack_v1';
const VALID_PACKS = new Set<ThemePackId>([
  'studio-light',
  'studio-dark',
  'paper-pop',
  'aura-glass',
  'bento-pulse',
  'emerald-night',
]);

function hostStorageKey(hostId: string): string {
  const safe = hostId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `pi_remote_host_${safe}`;
}

export interface DeviceKeypair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  fingerprint: string;
}

export interface NativeRemoteStorage {
  getOrCreateDeviceKeypair(): Promise<DeviceKeypair>;
  listHosts(): Promise<PairedHostRecord[]>;
  saveHost(record: PairedHostRecord): Promise<void>;
  deleteHost(hostId: string): Promise<void>;
  getThemePackId(): Promise<ThemePackId>;
  setThemePackId(packId: ThemePackId): Promise<void>;
}

function cloneKeypair(kp: DeviceKeypair): DeviceKeypair {
  return {
    privateKey: kp.privateKey.slice(),
    publicKey: kp.publicKey.slice(),
    fingerprint: kp.fingerprint,
  };
}

async function readHostIds(): Promise<string[]> {
  const raw = await SecureStore.getItemAsync(HOST_INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function writeHostIds(ids: string[]): Promise<void> {
  await SecureStore.setItemAsync(HOST_INDEX_KEY, JSON.stringify(ids));
}

/**
 * Hardware-backed credential storage using iOS Keychain / Android Keystore via `expo-secure-store`.
 * Caches the device keypair in memory for the process lifetime so pairing and immediate IK reconnect
 * are guaranteed to use the exact same X25519 static keypair.
 */
export function createNativeRemoteStorage(): NativeRemoteStorage {
  let cachedKeypair: DeviceKeypair | null = null;

  return {
    async getOrCreateDeviceKeypair(): Promise<DeviceKeypair> {
      if (cachedKeypair) {
        return cloneKeypair(cachedKeypair);
      }

      const existing = await SecureStore.getItemAsync(KEYPAIR_KEY);
      if (existing) {
        const parsed = JSON.parse(existing) as { priv?: string; pub?: string; fp?: string };
        if (parsed.priv && parsed.pub) {
          const privateKey = base64UrlDecode(parsed.priv);
          const publicKey = base64UrlDecode(parsed.pub);
          if (privateKey.length === 32 && publicKey.length === 32) {
            cachedKeypair = {
              privateKey,
              publicKey,
              fingerprint: parsed.fp || formatFingerprint(publicKey),
            };
            return cloneKeypair(cachedKeypair);
          }
        }
      }

      const kp = generateX25519Keypair();
      const fingerprint = formatFingerprint(kp.publicKey);
      await SecureStore.setItemAsync(
        KEYPAIR_KEY,
        JSON.stringify({
          priv: base64UrlEncode(kp.privateKey),
          pub: base64UrlEncode(kp.publicKey),
          fp: fingerprint,
          createdAt: Date.now(),
        })
      );
      cachedKeypair = {
        privateKey: kp.privateKey,
        publicKey: kp.publicKey,
        fingerprint,
      };
      return cloneKeypair(cachedKeypair);
    },

    async listHosts(): Promise<PairedHostRecord[]> {
      const ids = await readHostIds();
      const records: PairedHostRecord[] = [];
      for (const id of ids) {
        const raw = await SecureStore.getItemAsync(hostStorageKey(id));
        if (!raw) continue;
        try {
          const rec = JSON.parse(raw) as PairedHostRecord;
          if (rec && rec.hostId && rec.routeId && rec.devTokB64) {
            records.push(rec);
          }
        } catch {
          // ignore corrupted record
        }
      }
      return records.sort((a, b) => (b.lastConnectedAt || b.pairedAt) - (a.lastConnectedAt || a.pairedAt));
    },

    async saveHost(record: PairedHostRecord): Promise<void> {
      await SecureStore.setItemAsync(hostStorageKey(record.hostId), JSON.stringify(record));
      const ids = await readHostIds();
      if (!ids.includes(record.hostId)) {
        await writeHostIds([record.hostId, ...ids]);
      }
    },

    async deleteHost(hostId: string): Promise<void> {
      await SecureStore.deleteItemAsync(hostStorageKey(hostId));
      const ids = await readHostIds();
      const next = ids.filter((id) => id !== hostId);
      await writeHostIds(next);
    },

    async getThemePackId(): Promise<ThemePackId> {
      const raw = await SecureStore.getItemAsync(THEME_PACK_KEY);
      if (raw === 'studio-minimal') {
        const pref = await SecureStore.getItemAsync(LEGACY_THEME_KEY);
        return pref === 'dark' ? 'studio-dark' : 'studio-light';
      }
      if (raw && VALID_PACKS.has(raw as ThemePackId)) return raw as ThemePackId;
      return 'paper-pop';
    },

    async setThemePackId(packId: ThemePackId): Promise<void> {
      await SecureStore.setItemAsync(THEME_PACK_KEY, packId);
    },
  };
}
