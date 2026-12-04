import { diagnostics } from '../utils/diagnostics.ts';

export const MAX_DECODED_PCM_BYTES = 150 * 1024 * 1024;
export const CHUNK_THRESHOLD_BYTES = 24 * 1024 * 1024;
export const AUDIO_CHUNK_SECONDS = 30;

export interface ClipScheduleWindow {
  when: number;
  offset: number;
  duration: number;
  clipAudioStart: number;
  elapsedInClip: number;
  clipDuration: number;
}

export interface DriftControl {
  action: 'steady' | 'steer' | 'seek';
  playbackRate: number;
}

export function computeProportionalPlaybackRate(drift: number): DriftControl {
  const absDrift = Math.abs(drift);
  if (absDrift < 0.015) {
    return { action: 'steady', playbackRate: 1.0 };
  }
  if (absDrift < 0.25) {
    const rate = 1.0 + Math.max(-0.03, Math.min(0.03, drift * 2.0));
    return { action: 'steer', playbackRate: rate };
  }
  return { action: 'seek', playbackRate: 1.0 };
}

export function computeClipScheduleWindow(
  clipStartTime: number,
  trimStart: number,
  trimEnd: number,
  anchorTimelineTime: number,
  anchorAudioTime: number,
  bufferDuration: number
): ClipScheduleWindow | null {
  const clipDuration = Math.max(0, trimEnd - trimStart);
  if (clipDuration <= 0.001) {
    return null;
  }
  const clipEnd = clipStartTime + clipDuration;
  if (clipEnd <= anchorTimelineTime + 0.001) {
    return null;
  }

  const clipAudioStart = anchorAudioTime + (clipStartTime - anchorTimelineTime);
  const elapsedInClip = Math.max(0, anchorTimelineTime - clipStartTime);
  const when = Math.max(anchorAudioTime, clipAudioStart);
  const offset = Math.max(0, trimStart + elapsedInClip);
  const remainingClipDuration = Math.max(0, clipDuration - elapsedInClip);
  const maxPlayableFromBuffer = Math.max(0, bufferDuration - offset);
  const duration = Math.min(remainingClipDuration, maxPlayableFromBuffer);

  if (duration <= 0.001) {
    return null;
  }

  return {
    when,
    offset,
    duration,
    clipAudioStart,
    elapsedInClip,
    clipDuration,
  };
}

export function computeFadeGainAt(
  clipDuration: number,
  fadeIn: number,
  fadeOut: number,
  localT: number
): number {
  if (clipDuration <= 0 || localT < 0 || localT > clipDuration) {
    return 0;
  }
  let gain = 1;
  const safeIn = Math.max(0, Math.min(clipDuration, fadeIn));
  const safeOut = Math.max(0, Math.min(clipDuration, fadeOut));
  if (safeIn > 0 && localT < safeIn) {
    const ratio = Math.max(0, Math.min(1, localT / safeIn));
    gain *= Math.sin((ratio * Math.PI) / 2);
  }
  if (safeOut > 0 && clipDuration - localT < safeOut) {
    const ratio = Math.max(0, Math.min(1, (clipDuration - localT) / safeOut));
    gain *= Math.sin((ratio * Math.PI) / 2);
  }
  return gain;
}

export function buildEqualPowerEnvelopeCurve(
  clipDuration: number,
  fadeIn: number,
  fadeOut: number,
  startOffsetInClip: number,
  playDuration: number,
  steps = 64
): Float32Array {
  const count = Math.max(2, steps);
  const curve = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const frac = i / (count - 1);
    const localT = startOffsetInClip + frac * playDuration;
    curve[i] = computeFadeGainAt(clipDuration, fadeIn, fadeOut, localT);
  }
  return curve;
}

interface LruEntry<T> {
  value: T;
  byteSize: number;
  lastUsed: number;
}

export class LruByteCache<T> {
  private entries = new Map<string, LruEntry<T>>();
  private pinned = new Set<string>();
  private totalBytes = 0;
  private tick = 0;
  private readonly maxBytes: number;

  constructor(maxBytes = MAX_DECODED_PCM_BYTES) {
    this.maxBytes = maxBytes;
  }

  public getTotalBytes(): number {
    return this.totalBytes;
  }

  public size(): number {
    return this.entries.size;
  }

  public has(key: string): boolean {
    return this.entries.has(key);
  }

  public get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    this.tick += 1;
    entry.lastUsed = this.tick;
    return entry.value;
  }

  public pin(key: string): void {
    this.pinned.add(key);
  }

  public unpin(key: string): void {
    this.pinned.delete(key);
  }

  public unpinAll(): void {
    this.pinned.clear();
  }

  public set(key: string, value: T, byteSize: number): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.byteSize;
      this.entries.delete(key);
    }
    this.evictUntil(this.maxBytes - byteSize);
    this.tick += 1;
    this.entries.set(key, {
      value,
      byteSize,
      lastUsed: this.tick,
    });
    this.totalBytes += byteSize;
  }

  public deleteByPrefix(prefix: string): void {
    for (const [key, entry] of this.entries.entries()) {
      if (key.startsWith(prefix)) {
        this.totalBytes -= entry.byteSize;
        this.entries.delete(key);
        this.pinned.delete(key);
      }
    }
  }

  public clear(): void {
    this.entries.clear();
    this.pinned.clear();
    this.totalBytes = 0;
  }

  private evictUntil(targetBytes: number): void {
    if (this.totalBytes <= Math.max(0, targetBytes)) {
      return;
    }
    const candidates = Array.from(this.entries.entries())
      .filter(([key]) => !this.pinned.has(key))
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);

    let evictedCount = 0;
    for (const [key, entry] of candidates) {
      if (this.totalBytes <= Math.max(0, targetBytes)) {
        break;
      }
      this.entries.delete(key);
      this.totalBytes -= entry.byteSize;
      evictedCount += 1;
    }
    if (evictedCount > 0) {
      diagnostics.verbose('audio', 'pcm_cache_evict', {
        evictedCount,
        mb: Number((this.totalBytes / (1024 * 1024)).toFixed(2)),
        capMb: Math.round(this.maxBytes / (1024 * 1024)),
      });
    }
  }
}

export interface WavFormatInfo {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
  durationSec: number;
}

export function parseWavHeader(bytes: Uint8Array): WavFormatInfo | null {
  if (bytes.byteLength < 44) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = 0;
  let dataSize = 0;

  while (offset + 8 <= bytes.byteLength) {
    const chunkId = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadOffset = offset + 8;

    if (chunkId === 'fmt ' && payloadOffset + 16 <= bytes.byteLength) {
      audioFormat = view.getUint16(payloadOffset, true);
      channels = view.getUint16(payloadOffset + 2, true);
      sampleRate = view.getUint32(payloadOffset + 4, true);
      bitsPerSample = view.getUint16(payloadOffset + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = payloadOffset;
      dataSize = chunkSize;
      break;
    }

    offset = payloadOffset + chunkSize + (chunkSize % 2);
  }

  if (
    dataOffset === 0 ||
    channels <= 0 ||
    sampleRate <= 0 ||
    bitsPerSample <= 0 ||
    (audioFormat !== 1 && audioFormat !== 3)
  ) {
    return null;
  }

  const bytesPerFrame = channels * (bitsPerSample / 8);
  const totalFrames = bytesPerFrame > 0 ? Math.floor(dataSize / bytesPerFrame) : 0;
  return {
    audioFormat,
    channels,
    sampleRate,
    bitsPerSample,
    dataOffset,
    dataSize,
    durationSec: totalFrames / sampleRate,
  };
}

function decodePcmChunkToAudioBuffer(
  ctx: BaseAudioContext,
  rawBytes: Uint8Array,
  info: WavFormatInfo
): AudioBuffer {
  const bytesPerSample = info.bitsPerSample / 8;
  const bytesPerFrame = info.channels * bytesPerSample;
  const frameCount = Math.floor(rawBytes.byteLength / bytesPerFrame);
  const buffer = ctx.createBuffer(info.channels, Math.max(1, frameCount), info.sampleRate);
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);

  for (let ch = 0; ch < info.channels; ch += 1) {
    const channelData = buffer.getChannelData(ch);
    for (let i = 0; i < frameCount; i += 1) {
      const bytePos = i * bytesPerFrame + ch * bytesPerSample;
      if (info.audioFormat === 3 && info.bitsPerSample === 32) {
        channelData[i] = view.getFloat32(bytePos, true);
      } else if (info.bitsPerSample === 16) {
        channelData[i] = view.getInt16(bytePos, true) / 32768;
      } else if (info.bitsPerSample === 24) {
        const b0 = rawBytes[bytePos];
        const b1 = rawBytes[bytePos + 1];
        const b2 = rawBytes[bytePos + 2];
        let val = (b2 << 16) | (b1 << 8) | b0;
        if (val & 0x800000) {
          val |= ~0xffffff;
        }
        channelData[i] = val / 8388608;
      } else if (info.bitsPerSample === 32) {
        channelData[i] = view.getInt32(bytePos, true) / 2147483648;
      } else if (info.bitsPerSample === 8) {
        channelData[i] = (rawBytes[bytePos] - 128) / 128;
      }
    }
  }
  return buffer;
}

export interface AudioChunkSegment {
  buffer: AudioBuffer;
  chunkStartSec: number;
  chunkDurationSec: number;
  cacheKey: string;
}

export interface ResolvedAudioMedia {
  silent: boolean;
  totalDuration: number;
  segments: AudioChunkSegment[];
}

export class AudioBufferCache {
  private readonly cache = new LruByteCache<AudioBuffer>(MAX_DECODED_PCM_BYTES);
  private readonly silentFiles = new Set<string>();
  private readonly wavHeaders = new Map<string, WavFormatInfo>();
  private readonly knownDurations = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<ResolvedAudioMedia>>();

  public isSilent(opfsFileName: string): boolean {
    return this.silentFiles.has(opfsFileName);
  }

  public getTotalCachedBytes(): number {
    return this.cache.getTotalBytes();
  }

  public pinActiveFiles(activeFileNames: Iterable<string>): void {
    this.cache.unpinAll();
    const set = new Set(activeFileNames);
    for (const fileName of set) {
      this.cache.pin(`${fileName}#full`);
    }
  }

  public invalidateFile(opfsFileName: string): void {
    this.silentFiles.delete(opfsFileName);
    this.wavHeaders.delete(opfsFileName);
    this.knownDurations.delete(opfsFileName);
    this.cache.deleteByPrefix(`${opfsFileName}#`);
  }

  public clear(): void {
    this.cache.clear();
    this.silentFiles.clear();
    this.wavHeaders.clear();
    this.knownDurations.clear();
    this.inflight.clear();
  }

  public tryGetCachedMediaAudio(
    opfsFileName: string,
    rangeStartSec = 0,
    rangeEndSec = Number.POSITIVE_INFINITY
  ): ResolvedAudioMedia | null {
    if (this.silentFiles.has(opfsFileName)) {
      return { silent: true, totalDuration: 0, segments: [] };
    }
    const fullKey = `${opfsFileName}#full`;
    const cachedFull = this.cache.get(fullKey);
    if (cachedFull) {
      diagnostics.verbose('audio', 'pcm_cache_hit', {
        file: opfsFileName,
        mb: Number((this.cache.getTotalBytes() / (1024 * 1024)).toFixed(2)),
      });
      return {
        silent: false,
        totalDuration: cachedFull.duration,
        segments: [
          {
            buffer: cachedFull,
            chunkStartSec: 0,
            chunkDurationSec: cachedFull.duration,
            cacheKey: fullKey,
          },
        ],
      };
    }
    const wavInfo = this.wavHeaders.get(opfsFileName);
    const totalDuration = wavInfo?.durationSec ?? this.knownDurations.get(opfsFileName);
    if (totalDuration === undefined) {
      return null;
    }
    const safeStart = Math.max(0, rangeStartSec);
    const safeEnd = Math.min(totalDuration, rangeEndSec);
    const firstChunk = Math.floor(safeStart / AUDIO_CHUNK_SECONDS);
    const lastChunk = Math.max(
      firstChunk,
      Math.floor(Math.max(0, safeEnd - 0.001) / AUDIO_CHUNK_SECONDS)
    );
    const segments: AudioChunkSegment[] = [];
    for (let idx = firstChunk; idx <= lastChunk; idx += 1) {
      const chunkKey = `${opfsFileName}#chunk-${idx}`;
      const buf = this.cache.get(chunkKey);
      if (!buf) {
        return null;
      }
      this.cache.pin(chunkKey);
      segments.push({
        buffer: buf,
        chunkStartSec: idx * AUDIO_CHUNK_SECONDS,
        chunkDurationSec: buf.duration,
        cacheKey: chunkKey,
      });
    }
    return {
      silent: false,
      totalDuration,
      segments,
    };
  }

  public async getMediaAudio(
    opfsFileName: string,
    blob: Blob,
    audioCtx: BaseAudioContext,
    rangeStartSec = 0,
    rangeEndSec = Number.POSITIVE_INFINITY
  ): Promise<ResolvedAudioMedia> {
    if (this.silentFiles.has(opfsFileName) || blob.type.startsWith('image/')) {
      this.silentFiles.add(opfsFileName);
      return { silent: true, totalDuration: 0, segments: [] };
    }

    const fullKey = `${opfsFileName}#full`;
    const cachedFull = this.cache.get(fullKey);
    if (cachedFull) {
      diagnostics.verbose('audio', 'pcm_cache_hit', {
        file: opfsFileName,
        mb: Number((this.cache.getTotalBytes() / (1024 * 1024)).toFixed(2)),
      });
      return {
        silent: false,
        totalDuration: cachedFull.duration,
        segments: [
          {
            buffer: cachedFull,
            chunkStartSec: 0,
            chunkDurationSec: cachedFull.duration,
            cacheKey: fullKey,
          },
        ],
      };
    }

    const existingWav = this.wavHeaders.get(opfsFileName);
    if (existingWav) {
      return await this.loadWavRange(opfsFileName, blob, existingWav, audioCtx, rangeStartSec, rangeEndSec);
    }

    const knownDur = this.knownDurations.get(opfsFileName);
    if (knownDur !== undefined) {
      const safeStart = Math.max(0, rangeStartSec);
      const safeEnd = Math.min(knownDur, rangeEndSec);
      const firstChunk = Math.floor(safeStart / AUDIO_CHUNK_SECONDS);
      const lastChunk = Math.max(
        firstChunk,
        Math.floor(Math.max(0, safeEnd - 0.001) / AUDIO_CHUNK_SECONDS)
      );
      const cachedSegments: AudioChunkSegment[] = [];
      let allHit = true;
      for (let idx = firstChunk; idx <= lastChunk; idx += 1) {
        const chunkKey = `${opfsFileName}#chunk-${idx}`;
        const buf = this.cache.get(chunkKey);
        if (!buf) {
          allHit = false;
          break;
        }
        this.cache.pin(chunkKey);
        cachedSegments.push({
          buffer: buf,
          chunkStartSec: idx * AUDIO_CHUNK_SECONDS,
          chunkDurationSec: buf.duration,
          cacheKey: chunkKey,
        });
      }
      if (allHit && cachedSegments.length > 0) {
        diagnostics.verbose('audio', 'pcm_cache_hit', {
          file: opfsFileName,
          mb: Number((this.cache.getTotalBytes() / (1024 * 1024)).toFixed(2)),
        });
        return {
          silent: false,
          totalDuration: knownDur,
          segments: cachedSegments,
        };
      }
    }

    const headerSlice = new Uint8Array(await blob.slice(0, Math.min(4096, blob.size)).arrayBuffer());
    const wavInfo = parseWavHeader(headerSlice);
    if (wavInfo) {
      const estimatedPcmBytes =
        Math.ceil(wavInfo.durationSec * wavInfo.sampleRate) * wavInfo.channels * 4;
      if (estimatedPcmBytes > CHUNK_THRESHOLD_BYTES) {
        this.wavHeaders.set(opfsFileName, wavInfo);
        return await this.loadWavRange(opfsFileName, blob, wavInfo, audioCtx, rangeStartSec, rangeEndSec);
      }
    }

    const inflightKey = `${opfsFileName}#${Math.floor(rangeStartSec / AUDIO_CHUNK_SECONDS)}`;
    const existingPromise = this.inflight.get(inflightKey);
    if (existingPromise) {
      return await existingPromise;
    }

    diagnostics.verbose('audio', 'pcm_cache_miss', {
      file: opfsFileName,
      mb: Number((this.cache.getTotalBytes() / (1024 * 1024)).toFixed(2)),
    });
    const task = this.decodeCompressedBlob(opfsFileName, blob, audioCtx, rangeStartSec, rangeEndSec);
    this.inflight.set(inflightKey, task);
    try {
      return await task;
    } finally {
      this.inflight.delete(inflightKey);
    }
  }

  private async loadWavRange(
    opfsFileName: string,
    blob: Blob,
    info: WavFormatInfo,
    audioCtx: BaseAudioContext,
    rangeStartSec: number,
    rangeEndSec: number
  ): Promise<ResolvedAudioMedia> {
    const safeStart = Math.max(0, rangeStartSec);
    const safeEnd = Math.min(info.durationSec, rangeEndSec);
    const firstChunk = Math.floor(safeStart / AUDIO_CHUNK_SECONDS);
    const lastChunk = Math.max(firstChunk, Math.floor(Math.max(0, safeEnd - 0.001) / AUDIO_CHUNK_SECONDS));
    const segments: AudioChunkSegment[] = [];
    const bytesPerFrame = info.channels * (info.bitsPerSample / 8);

    for (let idx = firstChunk; idx <= lastChunk; idx += 1) {
      const chunkStartSec = idx * AUDIO_CHUNK_SECONDS;
      if (chunkStartSec >= info.durationSec) {
        break;
      }
      const chunkKey = `${opfsFileName}#chunk-${idx}`;
      let chunkBuf = this.cache.get(chunkKey);
      if (!chunkBuf) {
        const startFrame = Math.floor(chunkStartSec * info.sampleRate);
        const endFrame = Math.min(
          Math.floor(info.dataSize / bytesPerFrame),
          Math.floor((chunkStartSec + AUDIO_CHUNK_SECONDS) * info.sampleRate)
        );
        const byteStart = info.dataOffset + startFrame * bytesPerFrame;
        const byteEnd = info.dataOffset + endFrame * bytesPerFrame;
        const sliceBytes = new Uint8Array(await blob.slice(byteStart, byteEnd).arrayBuffer());
        chunkBuf = decodePcmChunkToAudioBuffer(audioCtx, sliceBytes, info);
        const byteSize = chunkBuf.length * chunkBuf.numberOfChannels * 4;
        this.cache.set(chunkKey, chunkBuf, byteSize);
      }
      this.cache.pin(chunkKey);
      segments.push({
        buffer: chunkBuf,
        chunkStartSec,
        chunkDurationSec: chunkBuf.duration,
        cacheKey: chunkKey,
      });
    }

    return {
      silent: false,
      totalDuration: info.durationSec,
      segments,
    };
  }

  private async decodeCompressedBlob(
    opfsFileName: string,
    blob: Blob,
    audioCtx: BaseAudioContext,
    rangeStartSec: number,
    rangeEndSec: number
  ): Promise<ResolvedAudioMedia> {
    try {
      const arrayBuf = await blob.arrayBuffer();
      const decoded = await audioCtx.decodeAudioData(arrayBuf.slice(0));
      if (!decoded || decoded.length === 0 || decoded.numberOfChannels === 0) {
        this.silentFiles.add(opfsFileName);
        return { silent: true, totalDuration: 0, segments: [] };
      }

      const pcmBytes = decoded.length * decoded.numberOfChannels * 4;
      this.knownDurations.set(opfsFileName, decoded.duration);

      if (pcmBytes <= CHUNK_THRESHOLD_BYTES) {
        const fullKey = `${opfsFileName}#full`;
        this.cache.set(fullKey, decoded, pcmBytes);
        return {
          silent: false,
          totalDuration: decoded.duration,
          segments: [
            {
              buffer: decoded,
              chunkStartSec: 0,
              chunkDurationSec: decoded.duration,
              cacheKey: fullKey,
            },
          ],
        };
      }

      const chunkSamples = AUDIO_CHUNK_SECONDS * decoded.sampleRate;
      const totalChunks = Math.ceil(decoded.length / chunkSamples);
      const safeStart = Math.max(0, rangeStartSec);
      const safeEnd = Math.min(decoded.duration, rangeEndSec);
      const wantedStartIdx = Math.floor(safeStart / AUDIO_CHUNK_SECONDS);
      const wantedEndIdx = Math.max(
        wantedStartIdx,
        Math.floor(Math.max(0, safeEnd - 0.001) / AUDIO_CHUNK_SECONDS)
      );
      const segments: AudioChunkSegment[] = [];

      for (let idx = 0; idx < totalChunks; idx += 1) {
        const startSample = idx * chunkSamples;
        const endSample = Math.min(decoded.length, startSample + chunkSamples);
        const len = endSample - startSample;
        if (len <= 0) {
          continue;
        }
        const chunkKey = `${opfsFileName}#chunk-${idx}`;
        const chunkByteSize = len * decoded.numberOfChannels * 4;

        if (idx >= wantedStartIdx && idx <= wantedEndIdx || this.cache.getTotalBytes() + chunkByteSize <= MAX_DECODED_PCM_BYTES) {
          const chunkBuf = audioCtx.createBuffer(
            decoded.numberOfChannels,
            len,
            decoded.sampleRate
          );
          for (let ch = 0; ch < decoded.numberOfChannels; ch += 1) {
            const src = decoded.getChannelData(ch).subarray(startSample, endSample);
            chunkBuf.getChannelData(ch).set(src);
          }
          if (idx >= wantedStartIdx && idx <= wantedEndIdx) {
            this.cache.pin(chunkKey);
          }
          this.cache.set(chunkKey, chunkBuf, chunkByteSize);
          if (idx >= wantedStartIdx && idx <= wantedEndIdx) {
            segments.push({
              buffer: chunkBuf,
              chunkStartSec: startSample / decoded.sampleRate,
              chunkDurationSec: chunkBuf.duration,
              cacheKey: chunkKey,
            });
          }
        }
      }

      return {
        silent: false,
        totalDuration: decoded.duration,
        segments,
      };
    } catch (err) {
      diagnostics.error('audio', 'audio_decode_error', {
        file: opfsFileName,
        error: err instanceof Error ? err.message : String(err),
      });
      this.silentFiles.add(opfsFileName);
      return { silent: true, totalDuration: 0, segments: [] };
    }
  }
}
