import { cloneMathParams, DEFAULT_MATH_PARAMS, MathPipelineParams } from '../types/studio';

export const PHOTO_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const DB_NAME = 'matteroom_photo_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'photos';

export type PhotoImportSource = 'paste' | 'drop' | 'upload';

export interface CachedPhotoRecord {
  id: string;
  title: string;
  blob: Blob;
  thumbDataUrl: string;
  width: number;
  height: number;
  source: PhotoImportSource;
  createdAt: number;
  expiresAt: number;
  params: MathPipelineParams;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openPhotoCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('expiresAt', 'expiresAt', { unique: false });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

export async function loadValidCachedPhotos(): Promise<CachedPhotoRecord[]> {
  const db = await openPhotoCacheDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();

      req.onsuccess = () => {
        const now = Date.now();
        const all = (req.result || []) as CachedPhotoRecord[];
        const valid: CachedPhotoRecord[] = [];

        for (const rec of all) {
          if (!rec || !rec.id || !(rec.blob instanceof Blob) || !rec.expiresAt || rec.expiresAt <= now) {
            if (rec?.id) {
              try {
                store.delete(rec.id);
              } catch {
                // ignore delete error
              }
            }
            continue;
          }
          valid.push({
            ...rec,
            params: rec.params
              ? cloneMathParams({ ...DEFAULT_MATH_PARAMS, ...rec.params })
              : cloneMathParams(DEFAULT_MATH_PARAMS),
          });
        }

        // Most recently added first so new pastes/drops appear at the front of the tray
        valid.sort((a, b) => b.createdAt - a.createdAt);
        resolve(valid);
      };

      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function saveCachedPhoto(record: CachedPhotoRecord): Promise<void> {
  const db = await openPhotoCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({
        ...record,
        params: cloneMathParams(record.params),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function updateCachedPhotoParams(
  id: string,
  params: MathPipelineParams
): Promise<void> {
  const db = await openPhotoCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as CachedPhotoRecord | undefined;
        if (!existing || existing.expiresAt <= Date.now()) {
          resolve();
          return;
        }
        store.put({
          ...existing,
          params: cloneMathParams(params),
        });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteCachedPhoto(id: string): Promise<void> {
  const db = await openPhotoCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearAllCachedPhotos(): Promise<void> {
  const db = await openPhotoCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function purgeExpiredCachedPhotos(): Promise<string[]> {
  const db = await openPhotoCacheDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      const removedIds: string[] = [];

      req.onsuccess = () => {
        const now = Date.now();
        const all = (req.result || []) as CachedPhotoRecord[];
        for (const rec of all) {
          if (rec?.id && (!rec.expiresAt || rec.expiresAt <= now)) {
            removedIds.push(rec.id);
            store.delete(rec.id);
          }
        }
      };

      tx.oncomplete = () => resolve(removedIds);
      tx.onerror = () => resolve(removedIds);
      tx.onabort = () => resolve(removedIds);
    } catch {
      resolve([]);
    }
  });
}

const IMAGE_EXT_REGEX = /\.(png|jpe?g|webp|gif|bmp|avif|jfif|svg|ico)$/i;

export function isLikelyImageFile(file: File | null | undefined): file is File {
  if (!file) return false;
  if (file.type && file.type.startsWith('image/')) return true;
  if (file.name && IMAGE_EXT_REGEX.test(file.name)) return true;
  return false;
}

async function dataUrlToFile(dataUrl: string, fallbackName: string): Promise<File | null> {
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) return null;
    const ext = blob.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
    return new File([blob], `${fallbackName}.${ext}`, { type: blob.type });
  } catch {
    return null;
  }
}

async function tryFetchUrlAsImageFile(url: string): Promise<File | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) return null;
    const urlPath = new URL(url).pathname;
    const rawName = decodeURIComponent(urlPath.split('/').pop() || '').replace(/\.[^/.]+$/, '');
    const cleanName = rawName.replace(/[^a-z0-9 _-]+/gi, '').trim().slice(0, 48) || 'dropped-image';
    const ext = blob.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
    return new File([blob], `${cleanName}.${ext}`, { type: blob.type });
  } catch {
    return null;
  }
}

function extractImageSrcFromHtml(html: string): string | null {
  const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return match ? match[1].replace(/&amp;/g, '&') : null;
}

/**
 * Extracts all image files from a DragEvent or ClipboardEvent DataTransfer.
 * Handles OS file drops, Explorer/Finder file copies, screenshots, and web-dragged images.
 */
export async function extractImageFilesFromDataTransfer(
  dt: DataTransfer | null | undefined
): Promise<{ files: File[]; hadBlockedWebUrl: boolean }> {
  if (!dt) return { files: [], hadBlockedWebUrl: false };

  const collected: File[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (f: File | null | undefined) => {
    if (!isLikelyImageFile(f)) return;
    const key = `${f.name}|${f.size}|${f.type}|${f.lastModified}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    collected.push(f);
  };

  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        pushUnique(f);
      }
    }
  }

  if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      pushUnique(dt.files[i]);
    }
  }

  if (collected.length > 0) {
    return { files: collected, hadBlockedWebUrl: false };
  }

  // Fallback: dragged/pasted HTML <img> or image URL
  let hadBlockedWebUrl = false;
  const html = dt.getData?.('text/html') || '';
  const uriList = dt.getData?.('text/uri-list') || '';
  const plainText = dt.getData?.('text/plain') || '';

  const candidateUrl =
    extractImageSrcFromHtml(html) ||
    uriList
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#')) ||
    (plainText.trim().startsWith('data:image/') ? plainText.trim() : null);

  if (candidateUrl) {
    if (candidateUrl.startsWith('data:image/')) {
      const f = await dataUrlToFile(candidateUrl, 'pasted-image');
      if (f) collected.push(f);
    } else if (/^https?:\/\//i.test(candidateUrl)) {
      const f = await tryFetchUrlAsImageFile(candidateUrl);
      if (f) {
        collected.push(f);
      } else {
        hadBlockedWebUrl = true;
      }
    }
  }

  return { files: collected, hadBlockedWebUrl };
}

export function createThumbnailDataUrl(img: HTMLImageElement, maxDim = 144): string {
  const natW = img.naturalWidth || img.width || 1;
  const natH = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(img, 0, 0, w, h);
  try {
    return canvas.toDataURL('image/webp', 0.8);
  } catch {
    return canvas.toDataURL('image/jpeg', 0.8);
  }
}

export function formatRemainingCacheTime(expiresAt: number, now = Date.now()): string {
  const diffMs = Math.max(0, expiresAt - now);
  const totalMins = Math.ceil(diffMs / 60000);
  if (totalMins <= 1) return '<1m left';
  if (totalMins < 60) return `${totalMins}m left`;
  const hrs = Math.ceil(totalMins / 60);
  return `${hrs}h left`;
}
