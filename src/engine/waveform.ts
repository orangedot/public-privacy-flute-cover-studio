import { diagnostics } from '../utils/diagnostics.ts';
import { computeBlobSha256 } from './hash.ts';

export const WAVEFORM_PEAKS_PER_SEC = 100;

const WAVEFORM_DB_NAME = 'flute-chain-waveforms-db';
const WAVEFORM_STORE = 'waveforms';

export interface StoredWaveform {
  sha256: string;
  peaksPerSec: number;
  durationSec: number;
  peaks: Float32Array;
}

const memoryWaveformCache = new Map<string, StoredWaveform>();

function openWaveformDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(WAVEFORM_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(WAVEFORM_STORE)) {
        db.createObjectStore(WAVEFORM_STORE, { keyPath: 'sha256' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function extractPeakEnvelopeFromChannels(
  channels: Float32Array[],
  sampleRate: number,
  peaksPerSec = WAVEFORM_PEAKS_PER_SEC
): Float32Array {
  const numChannels = channels.length;
  const totalSamples = channels[0]?.length ?? 0;
  if (numChannels === 0 || totalSamples === 0 || sampleRate <= 0) {
    return new Float32Array(0);
  }
  const durationSec = totalSamples / sampleRate;
  const totalBuckets = Math.max(1, Math.ceil(durationSec * peaksPerSec));
  const peaks = new Float32Array(totalBuckets * 2);
  const samplesPerBucket = sampleRate / peaksPerSec;

  for (let b = 0; b < totalBuckets; b += 1) {
    const start = Math.floor(b * samplesPerBucket);
    const end = Math.min(totalSamples, Math.max(start + 1, Math.floor((b + 1) * samplesPerBucket)));
    let minVal = 1;
    let maxVal = -1;
    for (let i = start; i < end; i += 1) {
      let mixed = 0;
      for (let ch = 0; ch < numChannels; ch += 1) {
        mixed += channels[ch][i] ?? 0;
      }
      mixed /= numChannels;
      if (mixed < minVal) minVal = mixed;
      if (mixed > maxVal) maxVal = mixed;
    }
    peaks[b * 2] = Math.max(-1, Math.min(1, minVal));
    peaks[b * 2 + 1] = Math.max(-1, Math.min(1, maxVal));
  }
  return peaks;
}

export function extractPeakEnvelope(
  buffer: AudioBuffer,
  peaksPerSec = WAVEFORM_PEAKS_PER_SEC
): Float32Array {
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    channels.push(buffer.getChannelData(ch));
  }
  return extractPeakEnvelopeFromChannels(channels, buffer.sampleRate, peaksPerSec);
}

export async function saveWaveformPeaks(record: StoredWaveform): Promise<void> {
  memoryWaveformCache.set(record.sha256, record);
  if (typeof indexedDB === 'undefined') {
    return;
  }
  try {
    const db = await openWaveformDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(WAVEFORM_STORE, 'readwrite');
      tx.objectStore(WAVEFORM_STORE).put({
        sha256: record.sha256,
        peaksPerSec: record.peaksPerSec,
        durationSec: record.durationSec,
        peaks: record.peaks,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    return;
  }
}

export async function loadWaveformPeaks(sha256: string): Promise<StoredWaveform | null> {
  const mem = memoryWaveformCache.get(sha256);
  if (mem) {
    return mem;
  }
  if (typeof indexedDB === 'undefined') {
    return null;
  }
  try {
    const db = await openWaveformDb();
    const record = await new Promise<StoredWaveform | undefined>((resolve, reject) => {
      const tx = db.transaction(WAVEFORM_STORE, 'readonly');
      const req = tx.objectStore(WAVEFORM_STORE).get(sha256);
      req.onsuccess = () => resolve(req.result as StoredWaveform | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (record) {
      const normalized: StoredWaveform = {
        ...record,
        peaks:
          record.peaks instanceof Float32Array
            ? record.peaks
            : new Float32Array(record.peaks),
      };
      memoryWaveformCache.set(sha256, normalized);
      return normalized;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getOrComputeWaveformForBlob(
  blob: Blob,
  audioBuffer: AudioBuffer | null,
  knownSha256?: string,
  minExpectedDurationSec = 0
): Promise<StoredWaveform | null> {
  const sha256 = knownSha256 ?? (await computeBlobSha256(blob));
  const existing = await loadWaveformPeaks(sha256);
  const stalePartial =
    existing !== null &&
    minExpectedDurationSec > 2 &&
    existing.durationSec > 0 &&
    existing.durationSec < minExpectedDurationSec * 0.7;
  if (existing && !stalePartial) {
    return existing;
  }
  if (!audioBuffer) {
    return existing;
  }
  const peaks = extractPeakEnvelope(audioBuffer, WAVEFORM_PEAKS_PER_SEC);
  const record: StoredWaveform = {
    sha256,
    peaksPerSec: WAVEFORM_PEAKS_PER_SEC,
    durationSec: audioBuffer.duration,
    peaks,
  };
  await saveWaveformPeaks(record);
  return record;
}

export async function extractWaveformForAudioBlob(
  blob: Blob,
  audioCtx: BaseAudioContext,
  knownSha256?: string,
  minExpectedDurationSec = 0
): Promise<StoredWaveform> {
  const sha256 = knownSha256 ?? (await computeBlobSha256(blob));
  const existing = await loadWaveformPeaks(sha256);
  const stalePartial =
    existing !== null &&
    minExpectedDurationSec > 2 &&
    existing.durationSec > 0 &&
    existing.durationSec < minExpectedDurationSec * 0.7;
  if (existing && !stalePartial) {
    return existing;
  }
  try {
    const buffer = await audioCtx.decodeAudioData(await blob.arrayBuffer());
    const peaks = extractPeakEnvelope(buffer, WAVEFORM_PEAKS_PER_SEC);
    const record: StoredWaveform = {
      sha256,
      peaksPerSec: WAVEFORM_PEAKS_PER_SEC,
      durationSec: buffer.duration,
      peaks,
    };
    await saveWaveformPeaks(record);
    return record;
  } catch (err) {
    diagnostics.warn('storage', 'waveform_extract_failed', {
      sha256,
      error: err instanceof Error ? err.message : String(err),
    });
    const empty: StoredWaveform = {
      sha256,
      peaksPerSec: WAVEFORM_PEAKS_PER_SEC,
      durationSec: 0,
      peaks: new Float32Array(0),
    };
    return empty;
  }
}

export async function clearWaveformCache(): Promise<void> {
  memoryWaveformCache.clear();
  if (typeof indexedDB === 'undefined') {
    return;
  }
  try {
    const db = await openWaveformDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(WAVEFORM_STORE, 'readwrite');
      tx.objectStore(WAVEFORM_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    diagnostics.info('storage', 'waveform_cache_cleared');
  } catch (err) {
    diagnostics.error('storage', 'waveform_cache_clear_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
