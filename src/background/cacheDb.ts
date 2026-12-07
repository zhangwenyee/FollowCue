import {
  type RawModelSegment,
  validateModelSegments,
} from '../core/timeline/cueValidator';
import type { CacheStats } from '../shared/types';

export const PROMPT_SCHEMA_VERSION = 'v3';
const DB_NAME = 'followcue_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'subtitle_batches';
const MAX_CACHE_ENTRIES = 600;

export interface CachedBatchRecord {
  cacheKey: string;
  videoId: string;
  trackId: string;
  providerId: string;
  model: string;
  promptVersion: string;
  batchIndex: number;
  startId: number;
  endId: number;
  segments: RawModelSegment[];
  usedFallbackRanges: boolean;
  approxBytes: number;
  createdAt: number;
  lastAccessedAt: number;
}

export interface CacheKeyParams {
  videoId: string;
  trackId: string;
  direction?: string;
  tokensFingerprint: string;
  providerId: string;
  model: string;
  promptHash: string;
  batchIndex: number;
  startId: number;
  endId: number;
}

export function buildBatchCacheKey(p: CacheKeyParams): string {
  return [
    p.videoId,
    p.trackId,
    p.direction ?? 'to-zh',
    p.tokensFingerprint,
    p.providerId,
    p.model.trim().toLowerCase(),
    `${PROMPT_SCHEMA_VERSION}_${p.promptHash}`,
    `b${p.batchIndex}_${p.startId}_${p.endId}`,
  ].join('::');
}

// Fallback memory store for environments without IndexedDB (e.g., Node unit tests)
const memoryStore = new Map<string, CachedBatchRecord>();
let dbPromise: Promise<IDBDatabase> | null = null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openCacheDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'cacheKey' });
        store.createIndex('byVideoId', 'videoId', { unique: false });
        store.createIndex('byLastAccessedAt', 'lastAccessedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });

  return dbPromise;
}

export async function getCachedBatch(
  cacheKey: string,
  expectedStartId: number,
  expectedEndId: number,
): Promise<CachedBatchRecord | null> {
  if (!hasIndexedDb()) {
    const hit = memoryStore.get(cacheKey);
    if (!hit) return null;
    if (!validateModelSegments(expectedStartId, expectedEndId, hit.segments).valid) {
      memoryStore.delete(cacheKey);
      return null;
    }
    hit.lastAccessedAt = Date.now();
    return hit;
  }

  try {
    const db = await openCacheDb();
    const record = await new Promise<CachedBatchRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(cacheKey);
      req.onsuccess = () => resolve(req.result as CachedBatchRecord | undefined);
      req.onerror = () => reject(req.error);
    });

    if (!record) return null;
    if (!validateModelSegments(expectedStartId, expectedEndId, record.segments).valid) {
      return null;
    }

    // Touch lastAccessedAt asynchronously
    record.lastAccessedAt = Date.now();
    void (async () => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
      } catch {
        // Ignore touch errors
      }
    })();

    return record;
  } catch {
    return null;
  }
}

export async function putCachedBatch(
  params: CacheKeyParams,
  segments: RawModelSegment[],
  usedFallbackRanges: boolean,
): Promise<void> {
  const cacheKey = buildBatchCacheKey(params);
  const now = Date.now();
  const serializedLen = JSON.stringify(segments).length * 2 + cacheKey.length * 2;

  const record: CachedBatchRecord = {
    cacheKey,
    videoId: params.videoId,
    trackId: params.trackId,
    providerId: params.providerId,
    model: params.model.trim().toLowerCase(),
    promptVersion: PROMPT_SCHEMA_VERSION,
    batchIndex: params.batchIndex,
    startId: params.startId,
    endId: params.endId,
    segments,
    usedFallbackRanges,
    approxBytes: serializedLen,
    createdAt: now,
    lastAccessedAt: now,
  };

  if (!hasIndexedDb()) {
    memoryStore.set(cacheKey, record);
    if (memoryStore.size > MAX_CACHE_ENTRIES) {
      const sorted = [...memoryStore.values()].sort(
        (a, b) => a.lastAccessedAt - b.lastAccessedAt,
      );
      const excess = sorted.slice(0, memoryStore.size - MAX_CACHE_ENTRIES);
      for (const item of excess) memoryStore.delete(item.cacheKey);
    }
    return;
  }

  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    void pruneLruIfNeeded(db);
  } catch {
    // Ignore storage quota errors
  }
}

async function pruneLruIfNeeded(db: IDBDatabase): Promise<void> {
  try {
    const count = await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    if (count <= MAX_CACHE_ENTRIES) return;
    const toDelete = count - MAX_CACHE_ENTRIES;

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const index = tx.objectStore(STORE_NAME).index('byLastAccessedAt');
      let deleted = 0;
      const cursorReq = index.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor && deleted < toDelete) {
          cursor.delete();
          deleted++;
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore prune errors
  }
}

export async function getCacheStats(): Promise<CacheStats> {
  if (!hasIndexedDb()) {
    const videos = new Set<string>();
    let bytes = 0;
    for (const r of memoryStore.values()) {
      videos.add(r.videoId);
      bytes += r.approxBytes;
    }
    return {
      entryCount: memoryStore.size,
      videoCount: videos.size,
      approxBytes: bytes,
    };
  }

  try {
    const db = await openCacheDb();
    const all = await new Promise<CachedBatchRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as CachedBatchRecord[]) ?? []);
      req.onerror = () => reject(req.error);
    });

    const videos = new Set<string>();
    let approxBytes = 0;
    for (const r of all) {
      videos.add(r.videoId);
      approxBytes += r.approxBytes || 0;
    }
    return {
      entryCount: all.length,
      videoCount: videos.size,
      approxBytes,
    };
  } catch {
    return { entryCount: 0, videoCount: 0, approxBytes: 0 };
  }
}

export async function clearCache(videoId?: string): Promise<void> {
  if (!hasIndexedDb()) {
    if (!videoId) {
      memoryStore.clear();
      return;
    }
    for (const [k, v] of memoryStore.entries()) {
      if (v.videoId === videoId) memoryStore.delete(k);
    }
    return;
  }

  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      if (!videoId) {
        store.clear();
      } else {
        const index = store.index('byVideoId');
        const cursorReq = index.openCursor(IDBKeyRange.only(videoId));
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          }
        };
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore clear errors
  }
}
