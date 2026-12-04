import type {
  Clip,
  LayoutMode,
  LoopRegion,
  MediaKind,
  StageAutomationEvent,
  Track,
} from '../types/studio';
import { detectBlobMimeType, readBlobByHash, readOpfsFile } from '../storage/opfs';
import {
  AudioBufferCache,
  buildEqualPowerEnvelopeCurve,
  computeClipScheduleWindow,
  computeFadeGainAt,
  computeProportionalPlaybackRate,
  type ResolvedAudioMedia,
} from './audioBufferCache';
import {
  evaluateStageAutomation,
  renderCompositeFrame,
  type ActiveVideoTile,
} from './compositor';
import { computeBlobSha256 } from './hash';
import { diagnostics } from '../utils/diagnostics';
import {
  WAVEFORM_PEAKS_PER_SEC,
  clearWaveformCache,
  extractWaveformForAudioBlob,
  getOrComputeWaveformForBlob,
  type StoredWaveform,
} from './waveform';

interface MediaNodeEntry {
  clipId: string;
  opfsFileName: string;
  mediaKind: MediaKind;
  blob: Blob;
  objectUrl: string;
  video?: HTMLVideoElement;
  image?: HTMLImageElement;
  fallbackCanvas?: HTMLCanvasElement;
  pendingSeekTime: number | null;
}

interface TrackAudioNodes {
  gainNode: GainNode;
  pannerNode: StereoPannerNode;
}

interface ScheduledSourceHandle {
  sourceNode: AudioBufferSourceNode;
  clipGainNode: GainNode;
  segmentKey: string;
}

const SCHEDULE_LOOKAHEAD_SEC = 20;
const SCHEDULE_ANCHOR_LEAD_SEC = 0.012;

export class StudioEngine {
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private exportDest: MediaStreamAudioDestinationNode | null = null;
  private analysisTaps = new Set<AudioNode>();
  private trackNodes = new Map<string, TrackAudioNodes>();
  private scheduledSources = new Map<string, ScheduledSourceHandle[]>();
  private scheduledSegmentKeys = new Set<string>();
  private loadingAudioKeys = new Set<string>();
  private readonly audioCache = new AudioBufferCache();

  private entries = new Map<string, MediaNodeEntry>();
  private loadingClips = new Set<string>();
  private generation = 0;
  private canvas: HTMLCanvasElement | null = null;

  private tracks: Track[] = [];
  private clips: Clip[] = [];
  private stageAutomation: StageAutomationEvent[] = [];
  private loopRegion: LoopRegion = { enabled: false, inSec: 0, outSec: 16 };
  private waveforms = new Map<string, StoredWaveform>();
  private lastClipTimingSignature = '';
  private layoutMode: LayoutMode = 'auto';
  private masterVolume = 0.9;
  private monitorVolumeOverride: number | null = null;

  private playhead = 0;
  private playing = false;
  private anchorAudioTime = 0;
  private anchorTimelineTime = 0;
  private rafId = 0;
  private onPlayheadChange: ((timeSec: number) => void) | null = null;
  private onPlayingChange: ((isPlaying: boolean) => void) | null = null;
  private onWaveformsChange: ((waveforms: Map<string, StoredWaveform>) => void) | null = null;

  public attachCanvas(canvas: HTMLCanvasElement | null): void {
    this.canvas = canvas;
    if (canvas) {
      this.renderFrame();
    }
  }

  public setCallbacks(
    onPlayheadChange: (timeSec: number) => void,
    onPlayingChange: (isPlaying: boolean) => void,
    onWaveformsChange?: (waveforms: Map<string, StoredWaveform>) => void
  ): void {
    this.onPlayheadChange = onPlayheadChange;
    this.onPlayingChange = onPlayingChange;
    if (onWaveformsChange) {
      this.onWaveformsChange = onWaveformsChange;
    }
  }

  public getWaveforms(): Map<string, StoredWaveform> {
    return this.waveforms;
  }

  public getAudioContext(): AudioContext {
    return this.ensureAudioGraph();
  }

  public getAudioBufferCache(): AudioBufferCache {
    return this.audioCache;
  }

  public getAudioDiagnostics(): {
    state: string;
    sampleRate: number;
    baseLatency: number;
    outputLatency: number;
  } {
    if (!this.audioCtx) {
      return { state: 'uninitialized', sampleRate: 0, baseLatency: 0, outputLatency: 0 };
    }
    const ctxWithLat = this.audioCtx as AudioContext & { outputLatency?: number };
    return {
      state: this.audioCtx.state,
      sampleRate: this.audioCtx.sampleRate,
      baseLatency: Number.isFinite(ctxWithLat.baseLatency) ? ctxWithLat.baseLatency : 0,
      outputLatency: Number.isFinite(ctxWithLat.outputLatency) ? ctxWithLat.outputLatency ?? 0 : 0,
    };
  }

  public async rebuildWaveformsAndAudioCache(): Promise<void> {
    this.audioCache.clear();
    this.waveforms.clear();
    await clearWaveformCache();
    this.onWaveformsChange?.(new Map(this.waveforms));
    const audioCtx = this.ensureAudioGraph();
    for (const clip of this.clips) {
      const entry = this.entries.get(clip.id);
      if (!entry || entry.mediaKind === 'image') {
        continue;
      }
      await this.prefetchClipAudio(clip, entry, audioCtx);
    }
    diagnostics.info('audio', 'rebuild_caches_complete', {
      clipsProcessed: this.clips.length,
    });
  }

  public async setSinkId(sinkId: string): Promise<void> {
    const audioCtx = this.ensureAudioGraph() as AudioContext & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (typeof audioCtx.setSinkId === 'function') {
      try {
        await audioCtx.setSinkId(sinkId);
      } catch {
        return;
      }
    }
  }

  public setMonitorVolumeOverride(volume: number | null): void {
    this.monitorVolumeOverride = volume === null ? null : Math.max(0, Math.min(1, volume));
    this.updateAudioRouting();
  }

  public connectAnalysisTap(node: AudioNode): void {
    this.ensureAudioGraph();
    if (!this.analysisTaps.has(node)) {
      this.analysisTaps.add(node);
      this.masterGain?.connect(node);
    }
  }

  public disconnectAnalysisTap(node: AudioNode): void {
    if (this.analysisTaps.has(node)) {
      this.analysisTaps.delete(node);
      try {
        this.masterGain?.disconnect(node);
      } catch {
        return;
      }
    }
  }

  private buildClipTimingSignature(clips: Clip[]): string {
    return clips
      .map(
        (c) =>
          `${c.id}:${c.trackId}:${c.opfsFileName}:${c.startTime}:${c.trimStart}:${c.trimEnd}:${c.fadeIn ?? 0}:${c.fadeOut ?? 0}:${c.disabled ? 1 : 0}`
      )
      .join('|');
  }

  public syncState(
    tracks: Track[],
    clips: Clip[],
    layoutMode: LayoutMode,
    masterVolume: number,
    stageAutomation: StageAutomationEvent[] = [],
    loopRegion?: LoopRegion
  ): void {
    const nextSignature = this.buildClipTimingSignature(clips);
    const clipTimingChanged = nextSignature !== this.lastClipTimingSignature;
    this.lastClipTimingSignature = nextSignature;

    this.tracks = tracks;
    this.clips = clips;
    this.layoutMode = layoutMode;
    this.masterVolume = masterVolume;
    this.stageAutomation = stageAutomation;
    if (loopRegion) {
      this.loopRegion = loopRegion;
    }

    const activeIds = new Set(clips.map((c) => c.id));
    for (const [clipId, entry] of this.entries.entries()) {
      const matchingClip = clips.find((c) => c.id === clipId);
      if (!activeIds.has(clipId) || (matchingClip && matchingClip.opfsFileName !== entry.opfsFileName)) {
        entry.video?.pause();
        URL.revokeObjectURL(entry.objectUrl);
        this.entries.delete(clipId);
      }
    }

    for (const clip of clips) {
      if (!this.entries.has(clip.id) && !this.loadingClips.has(clip.id)) {
        void this.loadClipElement(clip);
      }
    }

    this.syncTrackNodes();
    this.updateAudioRouting();

    if (this.playing && clipTimingChanged) {
      this.playhead = this.computeLivePlayhead();
      this.rescheduleAudioFrom(this.playhead);
    }

    this.syncVideosToPlayhead(this.playing);
    this.renderFrame();
  }

  private ensureAudioGraph(): AudioContext {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext();
      const ctx = this.audioCtx;
      const ctxWithLat = ctx as AudioContext & { outputLatency?: number };
      diagnostics.info('audio', 'audio_context_created', {
        state: ctx.state,
        sampleRate: ctx.sampleRate,
        baseLatencyMs: Math.round((ctxWithLat.baseLatency ?? 0) * 1000),
        outputLatencyMs: Math.round((ctxWithLat.outputLatency ?? 0) * 1000),
      });
      ctx.onstatechange = () => {
        diagnostics.info('audio', 'audio_context_state_change', {
          state: ctx.state,
          sampleRate: ctx.sampleRate,
          baseLatencyMs: Math.round((ctxWithLat.baseLatency ?? 0) * 1000),
          outputLatencyMs: Math.round((ctxWithLat.outputLatency ?? 0) * 1000),
        });
      };
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = this.masterVolume;
      this.exportDest = this.audioCtx.createMediaStreamDestination();
      this.masterGain.connect(this.audioCtx.destination);
      this.masterGain.connect(this.exportDest);
      for (const tap of this.analysisTaps) {
        this.masterGain.connect(tap);
      }
    }
    return this.audioCtx;
  }

  public getExportAudioStream(): MediaStream {
    this.ensureAudioGraph();
    if (!this.exportDest) {
      throw new Error('Export audio destination unavailable');
    }
    return this.exportDest.stream;
  }

  private syncTrackNodes(): void {
    if (!this.audioCtx || !this.masterGain) {
      return;
    }
    const activeTrackIds = new Set(this.tracks.map((t) => t.id));
    for (const [trackId, nodes] of this.trackNodes.entries()) {
      if (!activeTrackIds.has(trackId)) {
        nodes.gainNode.disconnect();
        nodes.pannerNode.disconnect();
        this.trackNodes.delete(trackId);
      }
    }
    for (const track of this.tracks) {
      if (!this.trackNodes.has(track.id)) {
        const gainNode = this.audioCtx.createGain();
        const pannerNode = this.audioCtx.createStereoPanner();
        gainNode.connect(pannerNode);
        pannerNode.connect(this.masterGain);
        this.trackNodes.set(track.id, { gainNode, pannerNode });
      }
    }
  }

  public notifyBlobAvailable(opfsFileName: string, contentHash?: string): void {
    for (const clip of this.clips) {
      const matches =
        clip.opfsFileName === opfsFileName ||
        (contentHash && clip.contentHash === contentHash);
      if (matches && !this.entries.has(clip.id) && !this.loadingClips.has(clip.id)) {
        void this.loadClipElement(clip);
      }
    }
  }

  private async loadClipElement(clip: Clip): Promise<void> {
    const myGen = this.generation;
    this.loadingClips.add(clip.id);
    try {
      const rawBlob = clip.contentHash
        ? await readBlobByHash(clip.contentHash, clip.opfsFileName)
        : await readOpfsFile(clip.opfsFileName);
      if (!rawBlob || rawBlob.size === 0 || myGen !== this.generation) {
        if (!rawBlob || rawBlob.size === 0) {
          const emptyWaveform: StoredWaveform = {
            sha256: clip.contentHash ?? clip.opfsFileName,
            peaksPerSec: WAVEFORM_PEAKS_PER_SEC,
            durationSec: 0,
            peaks: new Float32Array(0),
          };
          this.waveforms.set(clip.opfsFileName, emptyWaveform);
          if (clip.contentHash) {
            this.waveforms.set(clip.contentHash, emptyWaveform);
          }
          this.onWaveformsChange?.(new Map(this.waveforms));
        }
        return;
      }
      const mime = await detectBlobMimeType(rawBlob, clip.mimeType);
      const materializedBytes = await rawBlob.arrayBuffer();
      if (myGen !== this.generation) {
        return;
      }
      const blob = new Blob([materializedBytes], { type: mime });
      const objectUrl = URL.createObjectURL(blob);

      if (clip.mediaKind === 'image' || blob.type.startsWith('image/')) {
        const image = new Image();
        image.src = objectUrl;
        const entry: MediaNodeEntry = {
          clipId: clip.id,
          opfsFileName: clip.opfsFileName,
          mediaKind: 'image',
          blob,
          objectUrl,
          image,
          pendingSeekTime: null,
        };
        this.entries.set(clip.id, entry);
        const emptyWaveform: StoredWaveform = {
          sha256: clip.contentHash ?? clip.opfsFileName,
          peaksPerSec: WAVEFORM_PEAKS_PER_SEC,
          durationSec: 0,
          peaks: new Float32Array(0),
        };
        this.waveforms.set(clip.opfsFileName, emptyWaveform);
        if (clip.contentHash) {
          this.waveforms.set(clip.contentHash, emptyWaveform);
        }
        this.onWaveformsChange?.(new Map(this.waveforms));
        image.onload = () => {
          this.renderFrame();
        };
        return;
      }

      const audioCtx = this.ensureAudioGraph();
      this.syncTrackNodes();
      this.updateAudioRouting();

      if (clip.mediaKind === 'audio' || blob.type.startsWith('audio/')) {
        const entry: MediaNodeEntry = {
          clipId: clip.id,
          opfsFileName: clip.opfsFileName,
          mediaKind: 'audio',
          blob,
          objectUrl,
          pendingSeekTime: null,
        };
        this.entries.set(clip.id, entry);
        void this.prefetchClipAudio(clip, entry, audioCtx);
        this.renderFrame();
        return;
      }

      const video = document.createElement('video');
      video.src = objectUrl;
      video.playsInline = true;
      video.preload = 'auto';
      video.muted = true;
      video.defaultMuted = true;
      video.volume = 0;

      const entry: MediaNodeEntry = {
        clipId: clip.id,
        opfsFileName: clip.opfsFileName,
        mediaKind: 'video',
        blob,
        objectUrl,
        video,
        pendingSeekTime: null,
      };
      this.entries.set(clip.id, entry);

      video.addEventListener('loadedmetadata', () => {
        const currentClip = this.clips.find((c) => c.id === clip.id);
        if (currentClip) {
          const clipDur = Math.max(0, currentClip.trimEnd - currentClip.trimStart);
          const isActive =
            this.playhead >= currentClip.startTime &&
            this.playhead < currentClip.startTime + clipDur;
          const target = isActive
            ? currentClip.trimStart + (this.playhead - currentClip.startTime)
            : currentClip.trimStart;
          const initialSeek = Math.max(0.001, target);
          if (Math.abs(video.currentTime - initialSeek) > 0.001) {
            video.currentTime = initialSeek;
          }
        }
      });

      video.addEventListener('loadeddata', () => {
        this.captureFallbackFrame(entry);
        this.syncVideosToPlayhead(this.playing);
        this.renderFrame();
      });

      video.addEventListener('canplay', () => {
        this.captureFallbackFrame(entry);
        this.renderFrame();
      });

      video.addEventListener('seeked', () => {
        this.captureFallbackFrame(entry);
        if (entry.pendingSeekTime !== null && !video.seeking) {
          const nextSeek = entry.pendingSeekTime;
          entry.pendingSeekTime = null;
          if (Math.abs(video.currentTime - nextSeek) > 0.015) {
            video.currentTime = nextSeek;
            return;
          }
        }
        this.renderFrame();
      });

      video.addEventListener('waiting', () => {
        diagnostics.warn('video', 'video_stall_waiting', {
          clipId: clip.id,
          readyState: video.readyState,
        });
      });

      video.addEventListener('stalled', () => {
        diagnostics.warn('video', 'video_stalled', {
          clipId: clip.id,
          readyState: video.readyState,
        });
      });

      video.addEventListener('error', () => {
        diagnostics.error('video', 'video_element_error', {
          clipId: clip.id,
          code: video.error?.code ?? 0,
          message: video.error?.message ?? 'unknown',
        });
      });

      video.load();
      void this.prefetchClipAudio(clip, entry, audioCtx);
    } finally {
      this.loadingClips.delete(clip.id);
    }
  }

  private captureFallbackFrame(entry: MediaNodeEntry): void {
    const video = entry.video;
    if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return;
    }
    if (!entry.fallbackCanvas) {
      entry.fallbackCanvas = document.createElement('canvas');
    }
    if (
      entry.fallbackCanvas.width !== video.videoWidth ||
      entry.fallbackCanvas.height !== video.videoHeight
    ) {
      entry.fallbackCanvas.width = video.videoWidth;
      entry.fallbackCanvas.height = video.videoHeight;
    }
    const fctx = entry.fallbackCanvas.getContext('2d');
    if (fctx) {
      fctx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);
    }
  }

  private async prefetchClipAudio(
    clip: Clip,
    entry: MediaNodeEntry,
    audioCtx: AudioContext
  ): Promise<void> {
    const startRange = clip.trimStart;
    const endRange = Math.min(clip.trimEnd, clip.trimStart + SCHEDULE_LOOKAHEAD_SEC);
    const resolved = await this.audioCache.getMediaAudio(
      clip.opfsFileName,
      entry.blob,
      audioCtx,
      startRange,
      endRange
    );

    const sha = clip.contentHash ?? (await computeBlobSha256(entry.blob));
    const fullCached = this.audioCache.tryGetCachedMediaAudio(
      clip.opfsFileName,
      0,
      clip.sourceDuration
    );
    const fullSegment =
      fullCached && !fullCached.silent && fullCached.segments.length === 1 && fullCached.segments[0].chunkStartSec === 0
        ? fullCached.segments[0].buffer
        : null;

    let waveform: StoredWaveform | null = null;
    if (clip.hasAudio === false || resolved.silent) {
      waveform = {
        sha256: sha,
        peaksPerSec: WAVEFORM_PEAKS_PER_SEC,
        durationSec: 0,
        peaks: new Float32Array(0),
      };
    } else if (fullSegment) {
      waveform = await getOrComputeWaveformForBlob(
        entry.blob,
        fullSegment,
        sha,
        clip.sourceDuration
      );
    } else {
      waveform = await extractWaveformForAudioBlob(
        entry.blob,
        audioCtx,
        sha,
        clip.sourceDuration
      );
    }

    if (waveform) {
      this.waveforms.set(clip.opfsFileName, waveform);
      this.waveforms.set(sha, waveform);
      this.onWaveformsChange?.(new Map(this.waveforms));
    }

    if (this.playing && !resolved.silent && !clip.disabled) {
      this.scheduleClipAudio(clip, entry, resolved);
    }
  }

  private computeClipFade(clip: Clip): number {
    const dur = Math.max(0.01, clip.trimEnd - clip.trimStart);
    const localT = this.playhead - clip.startTime;
    return computeFadeGainAt(dur, clip.fadeIn ?? 0, clip.fadeOut ?? 0, localT);
  }

  private updateAudioRouting(): void {
    if (!this.audioCtx) {
      return;
    }
    this.syncTrackNodes();
    const now = this.audioCtx.currentTime;
    const effectiveMaster =
      this.monitorVolumeOverride !== null ? this.monitorVolumeOverride : this.masterVolume;
    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(effectiveMaster, now, 0.015);
    }

    const hasSolo = this.tracks.some((t) => t.solo);
    for (const track of this.tracks) {
      const nodes = this.trackNodes.get(track.id);
      if (!nodes) {
        continue;
      }
      const audible = !track.muted && (!hasSolo || track.solo);
      const targetGain = audible ? track.volume : 0;
      nodes.gainNode.gain.setTargetAtTime(targetGain, now, 0.015);
      nodes.pannerNode.pan.setTargetAtTime(
        Math.max(-1, Math.min(1, track.pan)),
        now,
        0.015
      );
    }
  }

  private clearScheduledAudio(): void {
    for (const handles of this.scheduledSources.values()) {
      for (const handle of handles) {
        try {
          handle.sourceNode.onended = null;
          handle.sourceNode.stop();
        } catch {
          undefined;
        }
        handle.sourceNode.disconnect();
        handle.clipGainNode.disconnect();
      }
    }
    this.scheduledSources.clear();
    this.scheduledSegmentKeys.clear();
  }

  private rescheduleAudioFrom(fromTimelineSec: number): void {
    const audioCtx = this.ensureAudioGraph();
    this.clearScheduledAudio();
    this.anchorTimelineTime = fromTimelineSec;
    this.anchorAudioTime = audioCtx.currentTime + SCHEDULE_ANCHOR_LEAD_SEC;
    this.scheduleUpcomingClips();
  }

  private scheduleUpcomingClips(): void {
    if (!this.playing || !this.audioCtx) {
      return;
    }
    const audioCtx = this.audioCtx;
    const currentTimeline = this.computeLivePlayhead();
    const windowEnd = currentTimeline + SCHEDULE_LOOKAHEAD_SEC;

    const activeFiles: string[] = [];
    for (const clip of this.clips) {
      const clipDuration = Math.max(0, clip.trimEnd - clip.trimStart);
      const clipEnd = clip.startTime + clipDuration;
      if (clipEnd > currentTimeline - 2 && clip.startTime < windowEnd) {
        activeFiles.push(clip.opfsFileName);
      }
    }
    this.audioCache.pinActiveFiles(activeFiles);

    for (const clip of this.clips) {
      if (clip.disabled) {
        continue;
      }
      const entry = this.entries.get(clip.id);
      if (!entry || entry.mediaKind === 'image') {
        continue;
      }
      const clipDuration = Math.max(0, clip.trimEnd - clip.trimStart);
      const clipEnd = clip.startTime + clipDuration;
      if (clipEnd <= currentTimeline + 0.001 || clip.startTime >= windowEnd) {
        continue;
      }

      const elapsedInClip = Math.max(0, currentTimeline - clip.startTime);
      const rangeStart = clip.trimStart + elapsedInClip;
      const rangeEnd = Math.min(clip.trimEnd, clip.trimStart + (windowEnd - clip.startTime));
      if (rangeEnd <= rangeStart) {
        continue;
      }

      const cached = this.audioCache.tryGetCachedMediaAudio(
        clip.opfsFileName,
        rangeStart,
        rangeEnd
      );
      if (cached) {
        if (!cached.silent) {
          this.scheduleClipAudio(clip, entry, cached);
        }
      } else {
        const loadKey = `${clip.id}:${Math.floor(rangeStart)}`;
        if (!this.loadingAudioKeys.has(loadKey)) {
          this.loadingAudioKeys.add(loadKey);
          void this.audioCache
            .getMediaAudio(clip.opfsFileName, entry.blob, audioCtx, rangeStart, rangeEnd)
            .then((resolved) => {
              this.loadingAudioKeys.delete(loadKey);
              if (this.playing && !resolved.silent) {
                this.scheduleClipAudio(clip, entry, resolved);
              }
            })
            .catch(() => {
              this.loadingAudioKeys.delete(loadKey);
            });
        }
      }
    }
  }

  private scheduleClipAudio(
    clip: Clip,
    _entry: MediaNodeEntry,
    resolved: ResolvedAudioMedia
  ): void {
    if (!this.audioCtx || !this.playing) {
      return;
    }
    const audioCtx = this.audioCtx;
    const trackNode = this.trackNodes.get(clip.trackId);
    if (!trackNode) {
      return;
    }

    const totalClipDuration = Math.max(0, clip.trimEnd - clip.trimStart);
    const fadeIn = Math.max(0, clip.fadeIn ?? 0);
    const fadeOut = Math.max(0, clip.fadeOut ?? 0);

    for (const seg of resolved.segments) {
      const segKey = `${clip.id}::${seg.cacheKey}`;
      if (this.scheduledSegmentKeys.has(segKey)) {
        continue;
      }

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
        this.anchorTimelineTime,
        this.anchorAudioTime,
        seg.buffer.duration
      );
      if (!win) {
        continue;
      }

      let playDur = win.duration;
      if (
        this.loopRegion.enabled &&
        this.loopRegion.outSec > this.loopRegion.inSec + 0.1 &&
        this.anchorTimelineTime < this.loopRegion.outSec
      ) {
        const loopEndAudioTime =
          this.anchorAudioTime + (this.loopRegion.outSec - this.anchorTimelineTime);
        const maxUntilLoop = Math.max(0, loopEndAudioTime - win.when);
        playDur = Math.min(playDur, maxUntilLoop);
        if (playDur <= 0.001) {
          continue;
        }
      }

      const sourceNode = audioCtx.createBufferSource();
      sourceNode.buffer = seg.buffer;

      const clipGainNode = audioCtx.createGain();
      const offsetInWholeClip = segTrimStart - clip.trimStart + win.elapsedInClip;

      if ((fadeIn > 0 || fadeOut > 0) && playDur > 0.005) {
        const curve = buildEqualPowerEnvelopeCurve(
          totalClipDuration,
          fadeIn,
          fadeOut,
          offsetInWholeClip,
          playDur,
          64
        );
        clipGainNode.gain.setValueAtTime(curve[0], win.when);
        clipGainNode.gain.setValueCurveAtTime(curve, win.when, playDur);
      } else {
        const fixedGain = computeFadeGainAt(totalClipDuration, fadeIn, fadeOut, offsetInWholeClip);
        clipGainNode.gain.setValueAtTime(fixedGain, win.when);
      }

      sourceNode.connect(clipGainNode);
      clipGainNode.connect(trackNode.gainNode);

      const handle: ScheduledSourceHandle = {
        sourceNode,
        clipGainNode,
        segmentKey: segKey,
      };
      const existingHandles = this.scheduledSources.get(clip.id) ?? [];
      existingHandles.push(handle);
      this.scheduledSources.set(clip.id, existingHandles);
      this.scheduledSegmentKeys.add(segKey);

      sourceNode.onended = () => {
        sourceNode.disconnect();
        clipGainNode.disconnect();
        const list = this.scheduledSources.get(clip.id);
        if (list) {
          const filtered = list.filter((h) => h !== handle);
          if (filtered.length > 0) {
            this.scheduledSources.set(clip.id, filtered);
          } else {
            this.scheduledSources.delete(clip.id);
          }
        }
      };

      sourceNode.start(win.when, win.offset, playDur);
    }
  }

  private computeLivePlayhead(): number {
    if (!this.playing || !this.audioCtx) {
      return this.playhead;
    }
    const elapsed = Math.max(0, this.audioCtx.currentTime - this.anchorAudioTime);
    return this.anchorTimelineTime + elapsed;
  }

  public getTotalDuration(): number {
    let maxEnd = 30;
    for (const clip of this.clips) {
      const clipEnd = clip.startTime + Math.max(0, clip.trimEnd - clip.trimStart);
      if (clipEnd > maxEnd) {
        maxEnd = clipEnd;
      }
    }
    return maxEnd;
  }

  public getPlayhead(): number {
    return this.playing ? this.computeLivePlayhead() : this.playhead;
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public async play(): Promise<void> {
    const audioCtx = this.ensureAudioGraph();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    if (this.playhead >= this.getTotalDuration()) {
      this.playhead = 0;
      this.onPlayheadChange?.(0);
    }
    this.syncTrackNodes();
    this.updateAudioRouting();
    this.playing = true;
    this.onPlayingChange?.(true);
    diagnostics.info('audio', 'playback_started', { playheadSec: Number(this.playhead.toFixed(3)) });
    this.rescheduleAudioFrom(this.playhead);
    this.syncVideosToPlayhead(true);
    this.startLoop();
  }

  public pause(): void {
    if (this.playing) {
      this.playhead = Math.min(this.getTotalDuration(), this.computeLivePlayhead());
    }
    this.playing = false;
    this.onPlayingChange?.(false);
    diagnostics.info('audio', 'playback_paused', { playheadSec: Number(this.playhead.toFixed(3)) });
    cancelAnimationFrame(this.rafId);
    this.clearScheduledAudio();
    for (const entry of this.entries.values()) {
      if (entry.video) {
        entry.video.playbackRate = 1.0;
        if (!entry.video.paused) {
          entry.video.pause();
        }
      }
    }
    this.renderFrame();
  }

  public seek(timeSec: number): void {
    const clamped = Math.max(0, Math.min(this.getTotalDuration(), timeSec));
    this.playhead = clamped;
    diagnostics.verbose('audio', 'playback_seek', { playheadSec: Number(clamped.toFixed(3)) });
    this.onPlayheadChange?.(clamped);
    if (this.playing) {
      this.rescheduleAudioFrom(clamped);
    } else {
      this.clearScheduledAudio();
    }
    this.syncVideosToPlayhead(this.playing);
    this.renderFrame();
  }

  public stop(): void {
    this.pause();
    this.seek(0);
  }

  private startLoop(): void {
    cancelAnimationFrame(this.rafId);
    const tick = () => {
      if (!this.playing) {
        return;
      }
      let nextPlayhead = this.computeLivePlayhead();
      if (
        this.loopRegion.enabled &&
        this.loopRegion.outSec > this.loopRegion.inSec + 0.1 &&
        nextPlayhead >= this.loopRegion.outSec
      ) {
        const loopLen = this.loopRegion.outSec - this.loopRegion.inSec;
        const wrapped =
          this.loopRegion.inSec + ((nextPlayhead - this.loopRegion.outSec) % loopLen);
        this.playhead = wrapped;
        diagnostics.info('audio', 'loop_wrapped', {
          inSec: this.loopRegion.inSec,
          outSec: this.loopRegion.outSec,
        });
        this.rescheduleAudioFrom(wrapped);
        this.onPlayheadChange?.(this.playhead);
        this.syncVideosToPlayhead(true);
        this.renderFrame();
        this.rafId = requestAnimationFrame(tick);
        return;
      }
      const total = this.getTotalDuration();
      if (nextPlayhead >= total) {
        this.playhead = total;
        this.onPlayheadChange?.(this.playhead);
        this.pause();
        return;
      }

      this.playhead = nextPlayhead;
      this.onPlayheadChange?.(this.playhead);
      this.scheduleUpcomingClips();
      this.syncVideosToPlayhead(true);
      this.renderFrame();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private syncVideosToPlayhead(shouldPlay: boolean): void {
    for (const clip of this.clips) {
      if (clip.disabled) {
        continue;
      }
      const entry = this.entries.get(clip.id);
      if (!entry || !entry.video) {
        continue;
      }
      const video = entry.video;
      const clipDuration = Math.max(0, clip.trimEnd - clip.trimStart);
      const isActive =
        !clip.disabled &&
        this.playhead >= clip.startTime &&
        this.playhead < clip.startTime + clipDuration;

      if (!isActive) {
        video.playbackRate = 1.0;
        if (!video.paused) {
          video.pause();
        }
        const timeUntilStart = clip.startTime - this.playhead;
        if (timeUntilStart > 0 && timeUntilStart < 1.5 && video.readyState >= 1 && !video.seeking) {
          if (Math.abs(video.currentTime - clip.trimStart) > 0.1) {
            video.currentTime = clip.trimStart;
          }
        }
        continue;
      }

      const targetVideoTime = clip.trimStart + (this.playhead - clip.startTime);
      const drift = targetVideoTime - video.currentTime;

      if (shouldPlay) {
        const control = computeProportionalPlaybackRate(drift);
        if (control.action === 'seek') {
          diagnostics.verbose('video', 'video_drift_hard_seek', {
            clipId: clip.id,
            driftMs: Math.round(drift * 1000),
            readyState: video.readyState,
          });
          video.playbackRate = 1.0;
          if (video.readyState >= 1) {
            if (video.seeking) {
              entry.pendingSeekTime = targetVideoTime;
            } else {
              entry.pendingSeekTime = null;
              video.currentTime = targetVideoTime;
            }
          }
        } else {
          video.playbackRate = control.playbackRate;
        }
        if (video.paused && video.readyState >= 2) {
          void video.play().catch(() => undefined);
        }
      } else {
        video.playbackRate = 1.0;
        if (!video.paused) {
          video.pause();
        }
        if (Math.abs(drift) >= 0.015 && video.readyState >= 1) {
          if (video.seeking) {
            entry.pendingSeekTime = targetVideoTime;
          } else {
            entry.pendingSeekTime = null;
            video.currentTime = targetVideoTime;
          }
        }
      }
    }
  }

  public renderFrame(): void {
    if (!this.canvas) {
      return;
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const trackMap = new Map(this.tracks.map((t) => [t.id, t]));
    const activeTiles: ActiveVideoTile[] = [];

    const orderedClips = [...this.clips].sort((a, b) => {
      const orderA = trackMap.get(a.trackId)?.order ?? 0;
      const orderB = trackMap.get(b.trackId)?.order ?? 0;
      return orderA - orderB;
    });

    for (const clip of orderedClips) {
      if (clip.disabled) {
        continue;
      }
      const clipDuration = Math.max(0, clip.trimEnd - clip.trimStart);
      if (
        this.playhead >= clip.startTime &&
        this.playhead < clip.startTime + clipDuration
      ) {
        const entry = this.entries.get(clip.id);
        const track = trackMap.get(clip.trackId);
        if (entry && track) {
          this.captureFallbackFrame(entry);
          activeTiles.push({
            clipId: clip.id,
            track,
            video: entry.video,
            image: entry.image,
            fallbackCanvas: entry.fallbackCanvas,
            opacity: this.computeClipFade(clip),
            framing: clip.framing,
          });
        }
      }
    }

    const stageState = evaluateStageAutomation(
      this.stageAutomation,
      this.layoutMode,
      this.playhead
    );

    renderCompositeFrame(
      ctx,
      this.canvas.width,
      this.canvas.height,
      activeTiles,
      this.layoutMode,
      stageState,
      { showEmptyStageSlots: true }
    );
  }

  public dispose(): void {
    this.generation += 1;
    this.pause();
    this.clearScheduledAudio();
    for (const nodes of this.trackNodes.values()) {
      nodes.gainNode.disconnect();
      nodes.pannerNode.disconnect();
    }
    this.trackNodes.clear();
    for (const entry of this.entries.values()) {
      entry.video?.pause();
      URL.revokeObjectURL(entry.objectUrl);
    }
    this.entries.clear();
    this.loadingClips.clear();
    this.audioCache.clear();
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
      this.masterGain = null;
      this.exportDest = null;
      this.analysisTaps.clear();
    }
  }
}
