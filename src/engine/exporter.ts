import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { detectBlobMimeType, readBlobByHash, readOpfsFile } from '../storage/opfs.ts';
import { diagnostics } from '../utils/diagnostics.ts';
import type {
  Clip,
  LayoutMode,
  LoopRegion,
  StageAutomationEvent,
  Track,
} from '../types/studio.ts';
import {
  AudioBufferCache,
  buildEqualPowerEnvelopeCurve,
  computeClipScheduleWindow,
  computeFadeGainAt,
} from './audioBufferCache.ts';
import {
  evaluateStageAutomation,
  renderCompositeFrame,
  type ActiveVideoTile,
} from './compositor.ts';
import { muxWebm, type MuxedPacket } from './webmMuxer.ts';

export type ExportContainer = 'mp4' | 'webm';
export type ExportResolution = '1080p' | '720p';
export type ExportFps = 24 | 25 | 30 | 60;
export type ExportBitratePreset = 'standard' | 'high' | 'master';
export type ExportScope = 'full' | 'loop';

export const EXPORT_BITRATE_MAP: Record<ExportBitratePreset, number> = {
  standard: 4_000_000,
  high: 8_000_000,
  master: 14_000_000,
};

export interface ExportOptions {
  container: ExportContainer;
  resolution: ExportResolution;
  fps: ExportFps;
  bitratePreset: ExportBitratePreset;
  scope: ExportScope;
}

export interface ExportProgressInfo {
  ratio: number;
  stage: 'audio' | 'video' | 'muxing' | 'realtime';
  currentFrame: number;
  totalFrames: number;
  etaSeconds: number | null;
  engineUsed: 'webcodecs-mp4' | 'webcodecs-webm' | 'mediarecorder-fallback';
}

export interface ExportCapabilityResult {
  supported: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
}

export interface ExportController {
  cancel: () => void;
  promise: Promise<Blob>;
}

export function computeExportDimensions(resolution: ExportResolution): {
  width: number;
  height: number;
} {
  return resolution === '1080p'
    ? { width: 1920, height: 1080 }
    : { width: 1280, height: 720 };
}

export function computeExportBounds(
  totalDuration: number,
  loopRegion: LoopRegion | undefined,
  scope: ExportScope
): { startSec: number; endSec: number; durationSec: number } {
  if (
    scope === 'loop' &&
    loopRegion &&
    loopRegion.outSec > loopRegion.inSec + 0.25
  ) {
    const startSec = Math.max(0, loopRegion.inSec);
    const endSec = Math.max(startSec + 0.5, loopRegion.outSec);
    return { startSec, endSec, durationSec: endSec - startSec };
  }
  const endSec = Math.max(1, totalDuration);
  return { startSec: 0, endSec, durationSec: endSec };
}

export function computeEtaSeconds(
  elapsedSec: number,
  completedFrames: number,
  totalFrames: number
): number | null {
  if (completedFrames <= 1 || totalFrames <= completedFrames || elapsedSec <= 0.1) {
    return null;
  }
  const rate = completedFrames / elapsedSec;
  if (rate <= 0) {
    return null;
  }
  return Math.max(0, Math.round((totalFrames - completedFrames) / rate));
}

export async function probeWebCodecsSupport(
  container: ExportContainer,
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<ExportCapabilityResult> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
    return { supported: false, videoCodec: null, audioCodec: null };
  }

  const videoCandidates =
    container === 'mp4'
      ? ['avc1.4d002a', 'avc1.640028', 'avc1.42E01E']
      : ['vp09.00.10.08', 'vp8'];
  const audioCandidates = container === 'mp4' ? ['mp4a.40.2'] : ['opus'];

  let videoCodec: string | null = null;
  for (const vc of videoCandidates) {
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec: vc,
        width,
        height,
        bitrate,
        framerate: fps,
      });
      if (res.supported) {
        videoCodec = vc;
        break;
      }
    } catch {
      continue;
    }
  }

  let audioCodec: string | null = null;
  for (const ac of audioCandidates) {
    try {
      const res = await AudioEncoder.isConfigSupported({
        codec: ac,
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 192_000,
      });
      if (res.supported) {
        audioCodec = ac;
        break;
      }
    } catch {
      continue;
    }
  }

  return {
    supported: Boolean(videoCodec && audioCodec),
    videoCodec,
    audioCodec,
  };
}

export async function renderOfflineAudioMix(
  tracks: Track[],
  clips: Clip[],
  masterVolume: number,
  startSec: number,
  endSec: number
): Promise<AudioBuffer> {
  const sampleRate = 48000;
  const durationSec = Math.max(0.5, endSec - startSec);
  const totalSamples = Math.ceil(durationSec * sampleRate);
  const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

  const masterGain = offlineCtx.createGain();
  masterGain.gain.setValueAtTime(masterVolume, 0);
  masterGain.connect(offlineCtx.destination);

  const hasSolo = tracks.some((t) => t.solo);
  const trackNodes = new Map<
    string,
    { gainNode: GainNode; pannerNode: StereoPannerNode }
  >();

  for (const track of tracks) {
    const gainNode = offlineCtx.createGain();
    const pannerNode = offlineCtx.createStereoPanner();
    const audible = !track.muted && (!hasSolo || track.solo);
    gainNode.gain.setValueAtTime(audible ? track.volume : 0, 0);
    pannerNode.pan.setValueAtTime(Math.max(-1, Math.min(1, track.pan)), 0);
    gainNode.connect(pannerNode);
    pannerNode.connect(masterGain);
    trackNodes.set(track.id, { gainNode, pannerNode });
  }

  const audioCache = new AudioBufferCache();
  const blobCache = new Map<string, Blob>();

  for (const clip of clips) {
    if (clip.disabled) {
      continue;
    }
    const clipDur = Math.max(0, clip.trimEnd - clip.trimStart);
    const clipEnd = clip.startTime + clipDur;
    if (clipEnd <= startSec || clip.startTime >= endSec) {
      continue;
    }
    const trackNode = trackNodes.get(clip.trackId);
    if (!trackNode) {
      continue;
    }

    let blob = blobCache.get(clip.opfsFileName);
    if (!blob) {
      const loaded = clip.contentHash
        ? await readBlobByHash(clip.contentHash, clip.opfsFileName)
        : await readOpfsFile(clip.opfsFileName);
      if (!loaded) {
        continue;
      }
      blob = loaded;
      blobCache.set(clip.opfsFileName, blob);
    }

    const resolved = await audioCache.getMediaAudio(
      clip.opfsFileName,
      blob,
      offlineCtx,
      clip.trimStart,
      clip.trimEnd
    );
    if (resolved.silent) {
      continue;
    }

    const fadeIn = Math.max(0, clip.fadeIn ?? 0);
    const fadeOut = Math.max(0, clip.fadeOut ?? 0);

    for (const seg of resolved.segments) {
      const segTrimStart = Math.max(clip.trimStart, seg.chunkStartSec);
      const segTrimEnd = Math.min(clip.trimEnd, seg.chunkStartSec + seg.chunkDurationSec);
      if (segTrimEnd <= segTrimStart + 0.001) {
        continue;
      }
      const segTimelineStart = clip.startTime + (segTrimStart - clip.trimStart);
      const localTrimStart = segTrimStart - seg.chunkStartSec;
      const localTrimEnd = segTrimEnd - seg.chunkStartSec;

      const win = computeClipScheduleWindow(
        segTimelineStart,
        localTrimStart,
        localTrimEnd,
        startSec,
        0,
        seg.buffer.duration
      );
      if (!win) {
        continue;
      }
      const maxUntilRangeEnd = Math.max(0, durationSec - win.when);
      const playDur = Math.min(win.duration, maxUntilRangeEnd);
      if (playDur <= 0.001) {
        continue;
      }

      const src = offlineCtx.createBufferSource();
      src.buffer = seg.buffer;
      const clipGain = offlineCtx.createGain();
      const offsetInWholeClip = segTrimStart - clip.trimStart + win.elapsedInClip;

      if ((fadeIn > 0 || fadeOut > 0) && playDur > 0.005) {
        const curve = buildEqualPowerEnvelopeCurve(
          clipDur,
          fadeIn,
          fadeOut,
          offsetInWholeClip,
          playDur,
          64
        );
        clipGain.gain.setValueAtTime(curve[0], win.when);
        clipGain.gain.setValueCurveAtTime(curve, win.when, playDur);
      } else {
        const fixedGain = computeFadeGainAt(clipDur, fadeIn, fadeOut, offsetInWholeClip);
        clipGain.gain.setValueAtTime(fixedGain, win.when);
      }

      src.connect(clipGain);
      clipGain.connect(trackNode.gainNode);
      src.start(win.when, win.offset, playDur);
    }
  }

  return await offlineCtx.startRendering();
}

interface ExportVisualEntry {
  clipId: string;
  objectUrl: string;
  video?: HTMLVideoElement;
  image?: HTMLImageElement;
}

async function seekVideoDeterministic(
  video: HTMLVideoElement,
  targetTime: number
): Promise<void> {
  if (video.readyState < 1) {
    await new Promise<void>((resolve) => {
      const done = () => {
        window.clearTimeout(timer);
        video.removeEventListener('loadedmetadata', done);
        video.removeEventListener('error', done);
        resolve();
      };
      const timer = window.setTimeout(done, 1500);
      video.addEventListener('loadedmetadata', done, { once: true });
      video.addEventListener('error', done, { once: true });
    });
  }

  const safeTarget = Number.isFinite(video.duration) && video.duration > 0
    ? Math.max(0, Math.min(video.duration - 0.01, targetTime))
    : Math.max(0, targetTime);

  if (Math.abs(video.currentTime - safeTarget) > 0.004) {
    await new Promise<void>((resolve) => {
      const onSeeked = () => {
        window.clearTimeout(timer);
        video.removeEventListener('seeked', onSeeked);
        resolve();
      };
      const timer = window.setTimeout(onSeeked, 1500);
      video.addEventListener('seeked', onSeeked, { once: true });
      video.currentTime = safeTarget;
    });
  }

  if (video.readyState < 2) {
    await new Promise<void>((resolve) => {
      const onCanPlay = () => {
        window.clearTimeout(timer);
        video.removeEventListener('canplay', onCanPlay);
        video.removeEventListener('loadeddata', onCanPlay);
        resolve();
      };
      const timer = window.setTimeout(onCanPlay, 1000);
      video.addEventListener('canplay', onCanPlay, { once: true });
      video.addEventListener('loadeddata', onCanPlay, { once: true });
    });
  }

  const rvfcVideo = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
  };
  if (typeof rvfcVideo.requestVideoFrameCallback === 'function') {
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 35);
      rvfcVideo.requestVideoFrameCallback?.(() => {
        window.clearTimeout(timer);
        resolve();
      });
    });
  }
}

export function exportTimelineWebm(
  canvas: HTMLCanvasElement,
  audioStream: MediaStream,
  totalDuration: number,
  seekTo: (timeSec: number) => void,
  startPlayback: () => void,
  stopPlayback: () => void,
  onProgress: (ratio: number) => void
): ExportController {
  let cancelled = false;
  let recorder: MediaRecorder | null = null;
  let timerId = 0;

  const promise = new Promise<Blob>((resolve, reject) => {
    const videoStream = canvas.captureStream(30);
    const combinedStream = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...audioStream.getAudioTracks(),
    ]);

    const candidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4',
    ];
    const supportedMime = candidates.find((m) => MediaRecorder.isTypeSupported(m));

    recorder = new MediaRecorder(combinedStream, {
      ...(supportedMime ? { mimeType: supportedMime } : {}),
      videoBitsPerSecond: 2_500_000,
    });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    recorder.onerror = () => {
      stopPlayback();
      window.clearInterval(timerId);
      reject(new Error('MediaRecorder export failed'));
    };

    recorder.onstop = () => {
      window.clearInterval(timerId);
      stopPlayback();
      if (cancelled) {
        reject(new Error('Export cancelled'));
        return;
      }
      resolve(new Blob(chunks, { type: supportedMime || 'video/webm' }));
    };

    const durationMs = Math.max(500, totalDuration * 1000);
    const startedAt = performance.now();

    seekTo(0);
    recorder.start(250);
    startPlayback();

    timerId = window.setInterval(() => {
      const elapsed = performance.now() - startedAt;
      onProgress(Math.min(0.99, elapsed / durationMs));
      if (elapsed >= durationMs) {
        window.clearInterval(timerId);
        onProgress(1);
        if (recorder && recorder.state !== 'inactive') {
          recorder.stop();
        }
      }
    }, 100);
  });

  return {
    cancel: () => {
      cancelled = true;
      window.clearInterval(timerId);
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
    },
    promise,
  };
}

export async function exportTimelineOffline(params: {
  tracks: Track[];
  clips: Clip[];
  layoutMode: LayoutMode;
  stageAutomation: StageAutomationEvent[];
  masterVolume: number;
  totalDuration: number;
  loopRegion?: LoopRegion;
  options: ExportOptions;
  signal: AbortSignal;
  onProgress: (info: ExportProgressInfo) => void;
  fallbackRealtime?: {
    canvas: HTMLCanvasElement;
    audioStream: MediaStream;
    seekTo: (timeSec: number) => void;
    startPlayback: () => void;
    stopPlayback: () => void;
  };
}): Promise<{ blob: Blob; filenameExtension: 'mp4' | 'webm'; usedFallback: boolean }> {
  const {
    tracks,
    clips,
    layoutMode,
    stageAutomation,
    masterVolume,
    totalDuration,
    loopRegion,
    options,
    signal,
    onProgress,
    fallbackRealtime,
  } = params;

  const { width, height } = computeExportDimensions(options.resolution);
  const { startSec, endSec, durationSec } = computeExportBounds(
    totalDuration,
    loopRegion,
    options.scope
  );
  const bitrate = EXPORT_BITRATE_MAP[options.bitratePreset];
  const exportStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const capability = await probeWebCodecsSupport(
    options.container,
    width,
    height,
    options.fps,
    bitrate
  );

  if (!capability.supported || !capability.videoCodec || !capability.audioCodec) {
    if (!fallbackRealtime) {
      diagnostics.error('export', 'export_failed', {
        encoder: 'WebCodecs',
        error: 'WebCodecs unsupported and no fallback provided',
      });
      throw new Error('WebCodecs is unsupported in this browser and no fallback provided');
    }
    diagnostics.info('export', 'export_started', {
      encoder: 'MediaRecorder fallback',
      resolution: options.resolution,
      fps: options.fps,
      scope: options.scope,
      durationSec: Number(durationSec.toFixed(2)),
    });
    const controller = exportTimelineWebm(
      fallbackRealtime.canvas,
      fallbackRealtime.audioStream,
      durationSec,
      (t) => fallbackRealtime.seekTo(startSec + t),
      fallbackRealtime.startPlayback,
      fallbackRealtime.stopPlayback,
      (ratio) =>
        onProgress({
          ratio,
          stage: 'realtime',
          currentFrame: 0,
          totalFrames: 0,
          etaSeconds: null,
          engineUsed: 'mediarecorder-fallback',
        })
    );
    const onAbort = () => controller.cancel();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const blob = await controller.promise;
      const elapsedMs = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - exportStartMs
      );
      diagnostics.info('export', 'export_completed', {
        encoder: 'MediaRecorder fallback',
        durationMs: elapsedMs,
        bytes: blob.size,
      });
      return { blob, filenameExtension: 'webm', usedFallback: true };
    } catch (err) {
      diagnostics.error('export', 'export_failed', {
        encoder: 'MediaRecorder fallback',
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  const engineUsed =
    options.container === 'mp4' ? 'webcodecs-mp4' : 'webcodecs-webm';
  const encoderLabel =
    options.container === 'mp4' ? 'WebCodecs MP4' : 'WebCodecs WebM';
  diagnostics.info('export', 'export_started', {
    encoder: encoderLabel,
    resolution: options.resolution,
    fps: options.fps,
    bitratePreset: options.bitratePreset,
    scope: options.scope,
    durationSec: Number(durationSec.toFixed(2)),
  });
  const totalFrames = Math.max(1, Math.ceil(durationSec * options.fps));

  onProgress({
    ratio: 0.02,
    stage: 'audio',
    currentFrame: 0,
    totalFrames,
    etaSeconds: null,
    engineUsed,
  });

  const mixedAudio = await renderOfflineAudioMix(
    tracks,
    clips,
    masterVolume,
    startSec,
    endSec
  );

  if (signal.aborted) {
    throw new Error('Export cancelled');
  }

  const visualEntries = new Map<string, ExportVisualEntry>();
  const trackMap = new Map(tracks.map((t) => [t.id, t]));
  const orderedClips = [...clips].sort((a, b) => {
    const orderA = trackMap.get(a.trackId)?.order ?? 0;
    const orderB = trackMap.get(b.trackId)?.order ?? 0;
    return orderA - orderB;
  });

  for (const clip of orderedClips) {
    if (clip.disabled) {
      continue;
    }
    const clipEnd = clip.startTime + Math.max(0, clip.trimEnd - clip.trimStart);
    if (clipEnd <= startSec || clip.startTime >= endSec) {
      continue;
    }
    const rawBlob = clip.contentHash
      ? await readBlobByHash(clip.contentHash, clip.opfsFileName)
      : await readOpfsFile(clip.opfsFileName);
    if (!rawBlob) {
      continue;
    }
    const mime = await detectBlobMimeType(rawBlob, clip.mimeType);
    const blob = new Blob([await rawBlob.arrayBuffer()], { type: mime });
    const objectUrl = URL.createObjectURL(blob);
    if (clip.mediaKind === 'image' || blob.type.startsWith('image/')) {
      const image = new Image();
      image.src = objectUrl;
      await new Promise<void>((resolve) => {
        image.onload = () => resolve();
        image.onerror = () => resolve();
      });
      visualEntries.set(clip.id, { clipId: clip.id, objectUrl, image });
    } else if (clip.mediaKind === 'audio' || blob.type.startsWith('audio/')) {
      visualEntries.set(clip.id, { clipId: clip.id, objectUrl });
    } else {
      const video = document.createElement('video');
      video.src = objectUrl;
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.load();
      visualEntries.set(clip.id, { clipId: clip.id, objectUrl, video });
    }
  }

  const renderCanvas = document.createElement('canvas');
  renderCanvas.width = width;
  renderCanvas.height = height;
  const ctx = renderCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D rendering context unavailable');
  }

  const mp4Target = options.container === 'mp4' ? new ArrayBufferTarget() : null;
  const mp4Muxer =
    options.container === 'mp4' && mp4Target
      ? new Muxer({
          target: mp4Target,
          video: {
            codec: 'avc',
            width,
            height,
            frameRate: options.fps,
          },
          audio: {
            codec: 'aac',
            numberOfChannels: 2,
            sampleRate: 48000,
          },
          fastStart: 'in-memory',
        })
      : null;

  const webmPackets: MuxedPacket[] = [];
  let encoderError: Error | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (mp4Muxer) {
        mp4Muxer.addVideoChunk(chunk, meta);
      } else {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        webmPackets.push({
          trackNumber: 1,
          timestampMs: chunk.timestamp / 1000,
          isKeyframe: chunk.type === 'key',
          data,
        });
      }
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  videoEncoder.configure({
    codec: capability.videoCodec,
    width,
    height,
    bitrate,
    framerate: options.fps,
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => {
      if (mp4Muxer) {
        mp4Muxer.addAudioChunk(chunk, meta);
      } else {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        webmPackets.push({
          trackNumber: 2,
          timestampMs: chunk.timestamp / 1000,
          isKeyframe: true,
          data,
        });
      }
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  audioEncoder.configure({
    codec: capability.audioCodec,
    sampleRate: 48000,
    numberOfChannels: 2,
    bitrate: 192_000,
  });

  try {
    const frameDurationUs = Math.round(1_000_000 / options.fps);
    const keyframeInterval = options.fps * 2;
    const renderStartMs = performance.now();

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx += 1) {
      if (signal.aborted) {
        throw new Error('Export cancelled');
      }
      if (encoderError) {
        throw encoderError;
      }

      const timelineTime = startSec + frameIdx / options.fps;
      const activeTiles: ActiveVideoTile[] = [];
      const seekPromises: Promise<void>[] = [];

      for (const clip of orderedClips) {
        const clipDur = Math.max(0, clip.trimEnd - clip.trimStart);
        if (timelineTime >= clip.startTime && timelineTime < clip.startTime + clipDur) {
          const entry = visualEntries.get(clip.id);
          const track = trackMap.get(clip.trackId);
          if (!entry || !track) {
            continue;
          }
          if (entry.video) {
            const clipLocal = clip.trimStart + (timelineTime - clip.startTime);
            seekPromises.push(seekVideoDeterministic(entry.video, clipLocal));
          }
          const localT = timelineTime - clip.startTime;
          const opacity = computeFadeGainAt(
            clipDur,
            clip.fadeIn ?? 0,
            clip.fadeOut ?? 0,
            localT
          );
          activeTiles.push({
            clipId: clip.id,
            track,
            video: entry.video,
            image: entry.image,
            opacity,
            framing: clip.framing,
          });
        }
      }

      if (seekPromises.length > 0) {
        await Promise.all(seekPromises);
      }
      if (signal.aborted) {
        throw new Error('Export cancelled');
      }

      const stageState = evaluateStageAutomation(
        stageAutomation,
        layoutMode,
        timelineTime
      );
      renderCompositeFrame(ctx, width, height, activeTiles, layoutMode, stageState);

      const timestampUs = Math.round((frameIdx * 1_000_000) / options.fps);
      const frame = new VideoFrame(renderCanvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });
      videoEncoder.encode(frame, { keyFrame: frameIdx % keyframeInterval === 0 });
      frame.close();

      while (videoEncoder.encodeQueueSize > 8 && !signal.aborted) {
        await new Promise((r) => window.setTimeout(r, 4));
      }

      if (frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
        const elapsedSec = (performance.now() - renderStartMs) / 1000;
        const ratio = 0.05 + 0.85 * ((frameIdx + 1) / totalFrames);
        onProgress({
          ratio,
          stage: 'video',
          currentFrame: frameIdx + 1,
          totalFrames,
          etaSeconds: computeEtaSeconds(elapsedSec, frameIdx + 1, totalFrames),
          engineUsed,
        });
        await new Promise((r) => window.setTimeout(r, 0));
      }
    }

    onProgress({
      ratio: 0.92,
      stage: 'muxing',
      currentFrame: totalFrames,
      totalFrames,
      etaSeconds: 0,
      engineUsed,
    });

    const left = mixedAudio.getChannelData(0);
    const right =
      mixedAudio.numberOfChannels > 1 ? mixedAudio.getChannelData(1) : left;
    const chunkFrames = 1024;
    for (let offset = 0; offset < mixedAudio.length; offset += chunkFrames) {
      if (signal.aborted) {
        throw new Error('Export cancelled');
      }
      const count = Math.min(chunkFrames, mixedAudio.length - offset);
      const planar = new Float32Array(count * 2);
      planar.set(left.subarray(offset, offset + count), 0);
      planar.set(right.subarray(offset, offset + count), count);
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: 48000,
        numberOfFrames: count,
        numberOfChannels: 2,
        timestamp: Math.round((offset / 48000) * 1_000_000),
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();
    }

    await videoEncoder.flush();
    await audioEncoder.flush();
    videoEncoder.close();
    audioEncoder.close();

    if (encoderError) {
      const err: unknown = encoderError;
      diagnostics.error('export', 'export_failed', {
        encoder: encoderLabel,
        error: err instanceof Error ? err.message : String(err),
      });
      throw encoderError;
    }

    if (mp4Muxer && mp4Target) {
      mp4Muxer.finalize();
      const blob = new Blob([mp4Target.buffer], { type: 'video/mp4' });
      const elapsedMs = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - exportStartMs
      );
      diagnostics.info('export', 'export_completed', {
        encoder: encoderLabel,
        durationMs: elapsedMs,
        bytes: blob.size,
      });
      onProgress({
        ratio: 1,
        stage: 'muxing',
        currentFrame: totalFrames,
        totalFrames,
        etaSeconds: 0,
        engineUsed,
      });
      return { blob, filenameExtension: 'mp4', usedFallback: false };
    }

    const webmCodecId = capability.videoCodec.startsWith('vp09') ? 'V_VP9' : 'V_VP8';
    const blob = muxWebm(
      webmPackets,
      width,
      height,
      durationSec * 1000,
      48000,
      2,
      webmCodecId
    );
    const elapsedMs = Math.round(
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - exportStartMs
    );
    diagnostics.info('export', 'export_completed', {
      encoder: encoderLabel,
      durationMs: elapsedMs,
      bytes: blob.size,
    });
    onProgress({
      ratio: 1,
      stage: 'muxing',
      currentFrame: totalFrames,
      totalFrames,
      etaSeconds: 0,
      engineUsed,
    });
    return { blob, filenameExtension: 'webm', usedFallback: false };
  } finally {
    try {
      if (videoEncoder.state !== 'closed') {
        videoEncoder.close();
      }
    } catch {
      undefined;
    }
    try {
      if (audioEncoder.state !== 'closed') {
        audioEncoder.close();
      }
    } catch {
      undefined;
    }
    for (const entry of visualEntries.values()) {
      URL.revokeObjectURL(entry.objectUrl);
    }
  }
}
