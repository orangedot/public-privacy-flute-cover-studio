import { computeBlobSha256 } from '../engine/hash.ts';
import { diagnostics } from '../utils/diagnostics.ts';

const BLOB_DB_NAME = 'flute-chain-blobs-db';
const BLOB_STORE = 'blobs';
const memoryFallback = new Map<string, Blob>();
let reportedBackend: 'OPFS' | 'IndexedDB' | null = null;

function reportBackendOnce(backend: 'OPFS' | 'IndexedDB'): void {
  if (reportedBackend === backend) {
    return;
  }
  reportedBackend = backend;
  diagnostics.recordStorageBackend(backend);
  diagnostics.info('storage', 'blob_backend_active', { backend });
}

function openBlobDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BLOB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

interface StoredIdbBlobRecord {
  bytes: ArrayBuffer;
  type: string;
}

async function writeIdbBlob(fileName: string, blob: Blob): Promise<void> {
  const bytes = await blob.arrayBuffer();
  const cleanBlob = new Blob([bytes], { type: blob.type });
  memoryFallback.set(fileName, cleanBlob);
  try {
    const db = await openBlobDb();
    const record: StoredIdbBlobRecord = { bytes, type: blob.type };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite');
      tx.objectStore(BLOB_STORE).put(record, fileName);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    diagnostics.error('storage', 'idb_clear_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
}

async function readIdbBlob(fileName: string): Promise<Blob | null> {
  const mem = memoryFallback.get(fileName);
  if (mem && mem.size > 0) {
    return mem;
  }
  try {
    const db = await openBlobDb();
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readonly');
      const req = tx.objectStore(BLOB_STORE).get(fileName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!raw) {
      return null;
    }
    if (raw instanceof Blob) {
      if (raw.size === 0) {
        return null;
      }
      const bytes = await raw.arrayBuffer();
      const materialized = new Blob([bytes], { type: raw.type });
      memoryFallback.set(fileName, materialized);
      return materialized;
    }
    if (typeof raw === 'object' && raw !== null && 'bytes' in raw) {
      const rec = raw as StoredIdbBlobRecord;
      if (rec.bytes && rec.bytes.byteLength > 0) {
        const materialized = new Blob([rec.bytes], { type: rec.type || '' });
        memoryFallback.set(fileName, materialized);
        return materialized;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function deleteIdbBlob(fileName: string): Promise<void> {
  memoryFallback.delete(fileName);
  try {
    const db = await openBlobDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite');
      tx.objectStore(BLOB_STORE).delete(fileName);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    diagnostics.error('storage', 'idb_clear_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
}

async function clearIdbBlobs(): Promise<void> {
  memoryFallback.clear();
  try {
    const db = await openBlobDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite');
      tx.objectStore(BLOB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    diagnostics.error('storage', 'idb_clear_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
}

async function getRootDirectory(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
    return null;
  }
  try {
    return await navigator.storage.getDirectory();
  } catch {
    return null;
  }
}

export async function writeOpfsFile(fileName: string, blob: Blob): Promise<void> {
  const canCreateWritable =
    typeof FileSystemFileHandle !== 'undefined' &&
    typeof FileSystemFileHandle.prototype.createWritable === 'function';
  const root = canCreateWritable ? await getRootDirectory() : null;
  if (!root) {
    reportBackendOnce('IndexedDB');
    await writeIdbBlob(fileName, blob);
    return;
  }
  try {
    const handle = await root.getFileHandle(fileName, { create: true });
    if (typeof handle.createWritable !== 'function') {
      try {
        await root.removeEntry(fileName);
      } catch {
        undefined;
      }
      reportBackendOnce('IndexedDB');
      await writeIdbBlob(fileName, blob);
      return;
    }
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    const verified = await handle.getFile();
    if (verified.size === 0 && blob.size > 0) {
      try {
        await root.removeEntry(fileName);
      } catch {
        undefined;
      }
      reportBackendOnce('IndexedDB');
      await writeIdbBlob(fileName, blob);
      return;
    }
    memoryFallback.set(fileName, blob);
    reportBackendOnce('OPFS');
  } catch (err) {
    try {
      await root.removeEntry(fileName);
    } catch {
      undefined;
    }
    reportBackendOnce('IndexedDB');
    diagnostics.warn('storage', 'opfs_write_fallback_idb', {
      fileName,
      error: err instanceof Error ? err.message : String(err),
    });
    await writeIdbBlob(fileName, blob);
  }
}

export async function readOpfsFile(fileName: string): Promise<Blob | null> {
  const mem = memoryFallback.get(fileName);
  if (mem && mem.size > 0) {
    return mem;
  }
  const root = await getRootDirectory();
  if (root) {
    try {
      const handle = await root.getFileHandle(fileName);
      const file = await handle.getFile();
      if (file.size > 0) {
        memoryFallback.set(fileName, file);
        return file;
      }
    } catch {
      undefined;
    }
  }
  return await readIdbBlob(fileName);
}

export async function deleteOpfsFile(fileName: string): Promise<void> {
  await deleteIdbBlob(fileName);
  const root = await getRootDirectory();
  if (!root) {
    return;
  }
  try {
    await root.removeEntry(fileName);
  } catch {
    return;
  }
}

export async function clearOpfsFiles(): Promise<void> {
  await clearIdbBlobs();
  const root = await getRootDirectory();
  if (!root) {
    return;
  }
  const entries = (root as unknown as { keys?: () => AsyncIterable<string> }).keys;
  if (!entries) {
    return;
  }
  for await (const name of entries.call(root)) {
    try {
      await root.removeEntry(name);
    } catch {
      continue;
    }
  }
}

export function blobHashKey(sha256: string): string {
  return `blob-${sha256.toLowerCase()}`;
}

export async function writeBlobByHash(
  blob: Blob,
  knownSha256?: string
): Promise<{ sha256: string; opfsFileName: string }> {
  try {
    const sha256 = (knownSha256 ?? (await computeBlobSha256(blob))).toLowerCase();
    const opfsFileName = blobHashKey(sha256);
    const existing = await readOpfsFile(opfsFileName);
    if (!existing || existing.size === 0) {
      await writeOpfsFile(opfsFileName, blob);
    }
    return { sha256, opfsFileName };
  } catch (err) {
    diagnostics.error('storage', 'blob_hash_write_failed', {
      bytes: blob.size,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export async function readBlobByHash(
  sha256: string,
  fallbackFileName?: string
): Promise<Blob | null> {
  const byHash = await readOpfsFile(blobHashKey(sha256));
  if (byHash) {
    return byHash;
  }
  if (fallbackFileName) {
    return await readOpfsFile(fallbackFileName);
  }
  return null;
}

export async function hasBlobByHash(sha256: string): Promise<boolean> {
  const blob = await readOpfsFile(blobHashKey(sha256));
  return blob !== null;
}

export async function detectBlobMimeType(
  blob: Blob,
  fallbackMime?: string
): Promise<string> {
  if (blob.type && blob.type !== 'application/octet-stream') {
    return blob.type;
  }
  if (fallbackMime && fallbackMime !== 'application/octet-stream') {
    return fallbackMime;
  }
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
      return 'video/webm';
    }
    if (
      head.length >= 8 &&
      head[4] === 0x66 &&
      head[5] === 0x74 &&
      head[6] === 0x79 &&
      head[7] === 0x70
    ) {
      return 'video/mp4';
    }
    if (head.length >= 12 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46) {
      if (head[8] === 0x57 && head[9] === 0x41 && head[10] === 0x56 && head[11] === 0x45) {
        return 'audio/wav';
      }
      if (head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) {
        return 'image/webp';
      }
    }
    if (head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      return 'image/png';
    }
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      return 'image/jpeg';
    }
    if (head.length >= 4 && head[0] === 0x4f && head[1] === 0x67 && head[2] === 0x67 && head[3] === 0x53) {
      return 'audio/ogg';
    }
    if (
      (head.length >= 3 && head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) ||
      (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)
    ) {
      return 'audio/mpeg';
    }
  } catch {
    return 'video/mp4';
  }
  return 'video/mp4';
}
