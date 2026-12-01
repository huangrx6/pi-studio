import {
  base64UrlDecode,
  base64UrlEncode,
  formatFingerprint,
  generateX25519Keypair,
} from '@pi-studio/remote-protocol';
import type { PairedHostRecord, StoredDeviceKeypair } from './types.ts';

const DB_NAME = 'pi_studio_remote_v1';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_HOSTS = 'hosts';
const DEVICE_KEY_ID = 'device_static_keypair';
const WRAPPING_KEY_ID = 'aes_gcm_wrapping_key';

export interface WrappedBlob {
  alg: 'A256GCM';
  ivB64: string;
  ctB64: string;
}

interface StoredDeviceKeypairEncrypted {
  publicKeyB64: string;
  privateKeyWrapped?: WrappedBlob;
  privateKeyB64?: string;
  fingerprint: string;
  createdAt: number;
}

interface StoredHostRecordEncrypted extends Omit<PairedHostRecord, 'devTokB64'> {
  devTokWrapped?: WrappedBlob;
  devTokB64?: string;
}

export interface RemoteStorage {
  getOrCreateDeviceKeypair(): Promise<{
    privateKey: Uint8Array;
    publicKey: Uint8Array;
    fingerprint: string;
  }>;
  listHosts(): Promise<PairedHostRecord[]>;
  getHost(hostId: string): Promise<PairedHostRecord | null>;
  saveHost(host: PairedHostRecord): Promise<void>;
  deleteHost(hostId: string): Promise<void>;
}

export async function generateNonExtractableWrappingKey(): Promise<CryptoKey | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  try {
    return await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false, // non-extractable per Section 13.2
      ['encrypt', 'decrypt']
    );
  } catch {
    return null;
  }
}

export async function wrapSecretWithKey(key: CryptoKey, plaintext: Uint8Array): Promise<WrappedBlob> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext.buffer.slice(plaintext.byteOffset, plaintext.byteOffset + plaintext.byteLength) as ArrayBuffer
  );
  return {
    alg: 'A256GCM',
    ivB64: base64UrlEncode(iv),
    ctB64: base64UrlEncode(new Uint8Array(ct)),
  };
}

export async function unwrapSecretWithKey(key: CryptoKey, wrapped: WrappedBlob): Promise<Uint8Array> {
  const iv = base64UrlDecode(wrapped.ivB64);
  const ct = base64UrlDecode(wrapped.ctB64);
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer },
    key,
    ct.buffer.slice(ct.byteOffset, ct.byteOffset + ct.byteLength) as ArrayBuffer
  );
  return new Uint8Array(pt);
}

function createKeypairRecord(): StoredDeviceKeypair {
  const kp = generateX25519Keypair();
  return {
    publicKeyB64: base64UrlEncode(kp.publicKey),
    privateKeyB64: base64UrlEncode(kp.privateKey),
    fingerprint: formatFingerprint(kp.publicKey),
    createdAt: Date.now(),
  };
}

function hydrateKeypair(rec: StoredDeviceKeypair) {
  const publicKey = base64UrlDecode(rec.publicKeyB64);
  const privateKey = base64UrlDecode(rec.privateKeyB64);
  return {
    publicKey,
    privateKey,
    fingerprint: rec.fingerprint || formatFingerprint(publicKey),
  };
}

export function createMemoryRemoteStorage(): RemoteStorage {
  let keypair: StoredDeviceKeypair | null = null;
  const hosts = new Map<string, PairedHostRecord>();

  return {
    async getOrCreateDeviceKeypair() {
      if (!keypair) keypair = createKeypairRecord();
      return hydrateKeypair(keypair);
    },
    async listHosts() {
      return [...hosts.values()].sort((a, b) => (b.lastConnectedAt || b.pairedAt) - (a.lastConnectedAt || a.pairedAt));
    },
    async getHost(hostId) {
      return hosts.get(hostId) || null;
    },
    async saveHost(host) {
      hosts.set(host.hostId, { ...host });
    },
    async deleteHost(hostId) {
      hosts.delete(hostId);
    },
  };
}

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
      if (!db.objectStoreNames.contains(STORE_HOSTS)) {
        db.createObjectStore(STORE_HOSTS, { keyPath: 'hostId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

function idbTx<T>(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

export function createBrowserRemoteStorage(): RemoteStorage {
  if (typeof indexedDB === 'undefined') {
    return createMemoryRemoteStorage();
  }
  const fallback = createMemoryRemoteStorage();
  let dbPromise: Promise<IDBDatabase> | null = null;
  let wrapKeyPromise: Promise<CryptoKey | null> | null = null;

  const getDb = async (): Promise<IDBDatabase | null> => {
    try {
      if (!dbPromise) dbPromise = openIndexedDb();
      return await dbPromise;
    } catch {
      return null;
    }
  };

  const getWrappingKey = async (db: IDBDatabase): Promise<CryptoKey | null> => {
    if (!wrapKeyPromise) {
      wrapKeyPromise = (async () => {
        try {
          const existing = await idbTx<CryptoKey | undefined>(db, STORE_KV, 'readonly', (s) =>
            s.get(WRAPPING_KEY_ID)
          );
          if (existing) return existing;
          const created = await generateNonExtractableWrappingKey();
          if (!created) return null;
          await idbTx(db, STORE_KV, 'readwrite', (s) => s.put(created, WRAPPING_KEY_ID));
          return created;
        } catch {
          return null;
        }
      })();
    }
    return wrapKeyPromise;
  };

  const unwrapHost = async (
    db: IDBDatabase,
    row: StoredHostRecordEncrypted
  ): Promise<PairedHostRecord | null> => {
    let devTokB64 = row.devTokB64 || '';
    if (row.devTokWrapped) {
      const key = await getWrappingKey(db);
      if (!key) return null;
      try {
        const raw = await unwrapSecretWithKey(key, row.devTokWrapped);
        devTokB64 = base64UrlEncode(raw);
      } catch {
        return null;
      }
    }
    if (!devTokB64) return null;
    const { devTokWrapped: _unused, ...rest } = row;
    void _unused;
    return { ...rest, devTokB64 };
  };

  return {
    async getOrCreateDeviceKeypair() {
      const db = await getDb();
      if (!db) return fallback.getOrCreateDeviceKeypair();
      const wrapKey = await getWrappingKey(db);
      const existing = await idbTx<StoredDeviceKeypairEncrypted | undefined>(db, STORE_KV, 'readonly', (s) =>
        s.get(DEVICE_KEY_ID)
      );
      if (existing?.publicKeyB64) {
        if (existing.privateKeyWrapped && wrapKey) {
          const privateKey = await unwrapSecretWithKey(wrapKey, existing.privateKeyWrapped);
          const publicKey = base64UrlDecode(existing.publicKeyB64);
          return {
            publicKey,
            privateKey,
            fingerprint: existing.fingerprint || formatFingerprint(publicKey),
          };
        }
        if (existing.privateKeyB64) {
          return hydrateKeypair(existing as StoredDeviceKeypair);
        }
      }
      const kp = generateX25519Keypair();
      const publicKeyB64 = base64UrlEncode(kp.publicKey);
      const fingerprint = formatFingerprint(kp.publicKey);
      const toStore: StoredDeviceKeypairEncrypted = wrapKey
        ? {
            publicKeyB64,
            privateKeyWrapped: await wrapSecretWithKey(wrapKey, kp.privateKey),
            fingerprint,
            createdAt: Date.now(),
          }
        : {
            publicKeyB64,
            privateKeyB64: base64UrlEncode(kp.privateKey),
            fingerprint,
            createdAt: Date.now(),
          };
      await idbTx(db, STORE_KV, 'readwrite', (s) => s.put(toStore, DEVICE_KEY_ID));
      return { publicKey: kp.publicKey, privateKey: kp.privateKey, fingerprint };
    },
    async listHosts() {
      const db = await getDb();
      if (!db) return fallback.listHosts();
      const rows = await idbTx<StoredHostRecordEncrypted[]>(db, STORE_HOSTS, 'readonly', (s) => s.getAll());
      const out: PairedHostRecord[] = [];
      for (const row of rows || []) {
        const hydrated = await unwrapHost(db, row);
        if (hydrated) out.push(hydrated);
      }
      return out.sort((a, b) => (b.lastConnectedAt || b.pairedAt) - (a.lastConnectedAt || a.pairedAt));
    },
    async getHost(hostId) {
      const db = await getDb();
      if (!db) return fallback.getHost(hostId);
      const row = await idbTx<StoredHostRecordEncrypted | undefined>(db, STORE_HOSTS, 'readonly', (s) =>
        s.get(hostId)
      );
      return row ? unwrapHost(db, row) : null;
    },
    async saveHost(host) {
      const db = await getDb();
      if (!db) return fallback.saveHost(host);
      const wrapKey = await getWrappingKey(db);
      const { devTokB64, ...rest } = host;
      const toStore: StoredHostRecordEncrypted = wrapKey
        ? {
            ...rest,
            devTokWrapped: await wrapSecretWithKey(wrapKey, base64UrlDecode(devTokB64)),
          }
        : { ...rest, devTokB64 };
      await idbTx(db, STORE_HOSTS, 'readwrite', (s) => s.put(toStore));
    },
    async deleteHost(hostId) {
      const db = await getDb();
      if (!db) return fallback.deleteHost(hostId);
      await idbTx(db, STORE_HOSTS, 'readwrite', (s) => s.delete(hostId));
    },
  };
}
