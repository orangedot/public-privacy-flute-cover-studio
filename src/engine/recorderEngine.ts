import { diagnostics } from '../utils/diagnostics.ts';

export type HighPassOption = 'off' | 60 | 80 | 120;
export type ResolutionPreset = '720p' | '1080p' | 'audio-only';
export type CaptureMode = 'video-audio' | 'lossless-wav';
export type BitDepthOption = 16 | 24;
export type VideoBitratePreset = 'low' | 'standard' | 'high';
export type TimeSignature = '2/4' | '3/4' | '4/4' | '5/4' | '6/8';

export const LATENCY_OFFSET_STORAGE_KEY = 'flute-chain-latency-offset-ms';

export const VIDEO_BITRATE_MAP: Record<VideoBitratePreset, number> = {
  low: 2_500_000,
  standard: 5_000_000,
  high: 10_000_000,
};

export interface AudioConstraintSettings {
  audioDeviceId: string;
  videoDeviceId: string;
  outputDeviceId: string;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  channelCount: 1 | 2;
  sampleRate: 48000 | 44100;
  resolution: ResolutionPreset;
  fps: 30 | 60;
  bitratePreset: VideoBitratePreset;
  captureMode: CaptureMode;
  wavBitDepth: BitDepthOption;
  mirrorPreview: boolean;
}

export interface ConditioningSettings {
  inputGainDb: number;
  highPassHz: HighPassOption;
  limiterEnabled: boolean;
  bypassConditioning: boolean;
  directMonitorEnabled: boolean;
  directMonitorVolume: number;
}

export interface MeterSnapshot {
  peakDbfs: number;
  rmsDbfs: number;
  clipped: boolean;
  limiterReductionDb: number;
}

export interface DeviceInventory {
  audioInputs: MediaDeviceInfo[];
  videoInputs: MediaDeviceInfo[];
  audioOutputs: MediaDeviceInfo[];
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDbfs(linear: number): number {
  if (linear <= 1e-6) {
    return -60;
  }
  return Math.max(-60, Math.min(0, 20 * Math.log10(linear)));
}

export function parseTimeSignature(sig: TimeSignature): {
  beatsPerBar: number;
  beatUnit: number;
} {
  const [numStr, denStr] = sig.split('/');
  const beatsPerBar = Math.max(1, Number(numStr) || 4);
  const beatUnit = Math.max(1, Number(denStr) || 4);
  return { beatsPerBar, beatUnit };
}

export function computeBeatDurationSec(bpm: number, sig: TimeSignature): number {
  const safeBpm = Math.max(40, Math.min(240, bpm));
  const { beatUnit } = parseTimeSignature(sig);
  return beatUnit === 8 ? (60 / safeBpm) * 0.5 : 60 / safeBpm;
}

export function computeLatencyCompensatedTiming(
  intendedStartSec: number,
  baseLatencySec: number,
  outputLatencySec: number,
  manualOffsetMs: number
): { startTime: number; trimStart: number; totalCompSec: number } {
  const totalCompSec =
    Math.max(0, baseLatencySec) + Math.max(0, outputLatencySec) + manualOffsetMs / 1000;
  const shifted = intendedStartSec - totalCompSec;
  if (shifted >= 0) {
    return {
      startTime: Number(shifted.toFixed(4)),
      trimStart: 0,
      totalCompSec,
    };
  }
  return {
    startTime: 0,
    trimStart: Number(Math.abs(shifted).toFixed(4)),
    totalCompSec,
  };
}

export function encodeWavPcm(
  channels: Float32Array[],
  sampleRate: number,
  bitDepth: BitDepthOption
): Blob {
  const numChannels = Math.max(1, channels.length);
  const numFrames = channels[0]?.length ?? 0;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let writeOffset = 44;
  for (let i = 0; i < numFrames; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i] ?? 0));
      if (bitDepth === 16) {
        const int16 = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
        view.setInt16(writeOffset, Math.max(-32768, Math.min(32767, int16)), true);
        writeOffset += 2;
      } else {
        let int24 = sample < 0 ? Math.round(sample * 8388608) : Math.round(sample * 8388607);
        int24 = Math.max(-8388608, Math.min(8388607, int24));
        const unsigned = int24 < 0 ? int24 + 16777216 : int24;
        bytes[writeOffset] = unsigned & 0xff;
        bytes[writeOffset + 1] = (unsigned >> 8) & 0xff;
        bytes[writeOffset + 2] = (unsigned >> 16) & 0xff;
        writeOffset += 3;
      }
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export function generateCalibrationChirp(
  sampleRate: number,
  durationSec = 0.08
): Float32Array {
  const length = Math.max(64, Math.floor(sampleRate * durationSec));
  const out = new Float32Array(length);
  const f0 = 420;
  const f1 = 3400;
  const k = Math.log(f1 / f0) / durationSec;

  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const phase = (2 * Math.PI * f0 * (Math.exp(k * t) - 1)) / k;
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (length - 1)));
    out[i] = Math.sin(phase) * window * 0.7;
  }
  return out;
}

export function findLoopbackDelayMs(
  reference: Float32Array,
  recorded: Float32Array,
  sampleRate: number,
  maxSearchMs = 450
): { delayMs: number; confidence: number } {
  const refLen = reference.length;
  const recLen = recorded.length;
  if (refLen === 0 || recLen <= refLen) {
    return { delayMs: 0, confidence: 0 };
  }

  let refEnergy = 0;
  for (let i = 0; i < refLen; i += 1) {
    refEnergy += reference[i] * reference[i];
  }
  if (refEnergy <= 1e-9) {
    return { delayMs: 0, confidence: 0 };
  }

  const maxLag = Math.min(recLen - refLen, Math.floor((maxSearchMs / 1000) * sampleRate));
  let bestLag = 0;
  let bestCorr = 0;

  for (let lag = 0; lag <= maxLag; lag += 1) {
    let dot = 0;
    let segEnergy = 0;
    for (let j = 0; j < refLen; j += 1) {
      const r = recorded[lag + j];
      dot += reference[j] * r;
      segEnergy += r * r;
    }
    const denom = Math.sqrt(refEnergy * Math.max(1e-9, segEnergy));
    const norm = denom > 0 ? dot / denom : 0;
    if (norm > bestCorr) {
      bestCorr = norm;
      bestLag = lag;
    }
  }

  return {
    delayMs: Math.round((bestLag / sampleRate) * 1000),
    confidence: Number(bestCorr.toFixed(3)),
  };
}

const PCM_CAPTURE_WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capturing = false;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.capturing === 'boolean') {
        this.capturing = e.data.capturing;
      }
    };
  }
  process(inputs) {
    if (!this.capturing) {
      return true;
    }
    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }
    const copies = [];
    const transfers = [];
    for (let ch = 0; ch < input.length; ch += 1) {
      const copy = new Float32Array(input[ch].length);
      copy.set(input[ch]);
      copies.push(copy);
      transfers.push(copy.buffer);
    }
    this.port.postMessage(copies, transfers);
    return true;
  }
}
registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
`;

export async function enumerateMediaDevices(): Promise<DeviceInventory> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return {
    audioInputs: devices.filter((d) => d.kind === 'audioinput'),
    videoInputs: devices.filter((d) => d.kind === 'videoinput'),
    audioOutputs: devices.filter((d) => d.kind === 'audiooutput'),
  };
}

export class RecorderEngine {
  private audioCtx: AudioContext | null = null;
  private rawStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private inputGain: GainNode | null = null;
  private highPass: BiquadFilterNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private directMonitorGain: GainNode | null = null;
  private recordDest: MediaStreamAudioDestinationNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private fallbackScriptNode: ScriptProcessorNode | null = null;
  private silentSink: GainNode | null = null;

  private mediaRecorder: MediaRecorder | null = null;
  private recordedVideoChunks: Blob[] = [];
  private capturedPcmChunks: Float32Array[][] = [];
  private recordingStartMs = 0;
  private activeCaptureMode: CaptureMode = 'video-audio';
  private activeWavBitDepth: BitDepthOption = 24;
  private activeChannelCount: 1 | 2 = 1;

  private meterBuffer = new Float32Array(2048);
  private clippedLatch = false;
  private currentConditioning: ConditioningSettings = {
    inputGainDb: 0,
    highPassHz: 'off',
    limiterEnabled: true,
    bypassConditioning: false,
    directMonitorEnabled: false,
    directMonitorVolume: 0.7,
  };

  public getBaseAndOutputLatency(): { baseLatency: number; outputLatency: number } {
    if (!this.audioCtx) {
      return { baseLatency: 0, outputLatency: 0 };
    }
    const ctxWithLatency = this.audioCtx as AudioContext & { outputLatency?: number };
    return {
      baseLatency: Number.isFinite(ctxWithLatency.baseLatency) ? ctxWithLatency.baseLatency : 0,
      outputLatency: Number.isFinite(ctxWithLatency.outputLatency)
        ? ctxWithLatency.outputLatency ?? 0
        : 0,
    };
  }

  public getSampleRate(): number {
    return this.audioCtx?.sampleRate ?? 48000;
  }

  public getLiveStream(): MediaStream | null {
    return this.rawStream;
  }

  public async setOutputDevice(outputDeviceId: string): Promise<void> {
    if (!this.audioCtx || !outputDeviceId) {
      return;
    }
    const ctx = this.audioCtx as AudioContext & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (typeof ctx.setSinkId === 'function') {
      try {
        await ctx.setSinkId(outputDeviceId);
      } catch {
        return;
      }
    }
  }

  public async openInput(
    constraints: AudioConstraintSettings,
    conditioning: ConditioningSettings
  ): Promise<MediaStream> {
    this.closeInput();
    this.currentConditioning = conditioning;

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: constraints.echoCancellation,
      noiseSuppression: constraints.noiseSuppression,
      autoGainControl: constraints.autoGainControl,
      channelCount: { ideal: constraints.channelCount },
      sampleRate: { ideal: constraints.sampleRate },
      ...(constraints.audioDeviceId ? { deviceId: { exact: constraints.audioDeviceId } } : {}),
    };

    const wantVideo =
      constraints.captureMode === 'video-audio' && constraints.resolution !== 'audio-only';
    const videoConstraints: boolean | MediaTrackConstraints = wantVideo
      ? {
          width: { ideal: constraints.resolution === '1080p' ? 1920 : 1280 },
          height: { ideal: constraints.resolution === '1080p' ? 1080 : 720 },
          frameRate: { ideal: constraints.fps },
          ...(constraints.videoDeviceId
            ? { deviceId: { exact: constraints.videoDeviceId } }
            : {}),
        }
      : false;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: videoConstraints,
      });
    } catch (err) {
      diagnostics.error('recorder', 'open_input_failed', {
        error: err instanceof Error ? err.message : String(err),
        captureMode: constraints.captureMode,
        resolution: constraints.resolution,
      });
      throw err;
    }
    this.rawStream = stream;

    const audioTrack = stream.getAudioTracks()[0];
    const videoTrack = stream.getVideoTracks()[0];
    const audioSettings = audioTrack?.getSettings?.() ?? {};
    const videoSettings = videoTrack?.getSettings?.() ?? {};
    let calibratedOffsetMs = 0;
    try {
      calibratedOffsetMs = Number(localStorage.getItem(LATENCY_OFFSET_STORAGE_KEY) ?? '0') || 0;
    } catch {
      calibratedOffsetMs = 0;
    }
    const appliedSettings: Record<string, unknown> = {
      audioLabel: audioTrack?.label || 'default',
      videoLabel: videoTrack?.label || (wantVideo ? 'default' : 'none'),
      sampleRate: audioSettings.sampleRate ?? constraints.sampleRate,
      channelCount: audioSettings.channelCount ?? constraints.channelCount,
      echoCancellation: audioSettings.echoCancellation ?? constraints.echoCancellation,
      noiseSuppression: audioSettings.noiseSuppression ?? constraints.noiseSuppression,
      autoGainControl: audioSettings.autoGainControl ?? constraints.autoGainControl,
      videoWidth: videoSettings.width ?? null,
      videoHeight: videoSettings.height ?? null,
      frameRate: videoSettings.frameRate ?? null,
      captureMode: constraints.captureMode === 'lossless-wav' ? 'WAV' : 'WebM/MP4',
      calibratedOffsetMs,
    };
    diagnostics.recordRecorderSettings(appliedSettings);
    diagnostics.info('recorder', 'input_opened', appliedSettings);

    const audioCtx = new AudioContext({ sampleRate: constraints.sampleRate });
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    this.audioCtx = audioCtx;
    if (constraints.outputDeviceId) {
      await this.setOutputDevice(constraints.outputDeviceId);
    }

    this.micSource = audioCtx.createMediaStreamSource(stream);
    this.inputGain = audioCtx.createGain();
    this.highPass = audioCtx.createBiquadFilter();
    this.highPass.type = 'highpass';
    this.highPass.Q.value = 0.707;
    this.limiter = audioCtx.createDynamicsCompressor();
    this.limiter.threshold.value = -1;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.05;

    this.analyser = audioCtx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.meterBuffer = new Float32Array(this.analyser.fftSize);

    this.directMonitorGain = audioCtx.createGain();
    this.recordDest = audioCtx.createMediaStreamDestination();
    this.silentSink = audioCtx.createGain();
    this.silentSink.gain.value = 0;
    this.silentSink.connect(audioCtx.destination);

    await this.setupPcmTap(audioCtx, constraints.channelCount);
    this.rebuildAudioRouting();
    return stream;
  }

  private async setupPcmTap(audioCtx: AudioContext, channelCount: 1 | 2): Promise<void> {
    if (audioCtx.audioWorklet) {
      try {
        const blob = new Blob([PCM_CAPTURE_WORKLET_CODE], {
          type: 'application/javascript',
        });
        const url = URL.createObjectURL(blob);
        try {
          await audioCtx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        const node = new AudioWorkletNode(audioCtx, 'pcm-capture-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount,
          channelCountMode: 'explicit',
        });
        node.port.onmessage = (event: MessageEvent<Float32Array[]>) => {
          if (Array.isArray(event.data)) {
            this.capturedPcmChunks.push(event.data);
          }
        };
        if (this.silentSink) {
          node.connect(this.silentSink);
        }
        this.workletNode = node;
        return;
      } catch {
        this.workletNode = null;
      }
    }

    const scriptNode = audioCtx.createScriptProcessor(2048, channelCount, channelCount);
    scriptNode.onaudioprocess = (event) => {
      if (this.activeCaptureMode !== 'lossless-wav' || this.recordingStartMs === 0) {
        return;
      }
      const channels: Float32Array[] = [];
      for (let ch = 0; ch < channelCount; ch += 1) {
        const data = event.inputBuffer.getChannelData(Math.min(ch, event.inputBuffer.numberOfChannels - 1));
        const copy = new Float32Array(data.length);
        copy.set(data);
        channels.push(copy);
      }
      this.capturedPcmChunks.push(channels);
    };
    if (this.silentSink) {
      scriptNode.connect(this.silentSink);
    }
    this.fallbackScriptNode = scriptNode;
  }

  public updateConditioning(settings: ConditioningSettings): void {
    this.currentConditioning = settings;
    this.rebuildAudioRouting();
  }

  private rebuildAudioRouting(): void {
    if (
      !this.audioCtx ||
      !this.micSource ||
      !this.inputGain ||
      !this.highPass ||
      !this.limiter ||
      !this.analyser ||
      !this.directMonitorGain ||
      !this.recordDest
    ) {
      return;
    }

    this.micSource.disconnect();
    this.inputGain.disconnect();
    this.highPass.disconnect();
    this.limiter.disconnect();
    this.analyser.disconnect();
    this.directMonitorGain.disconnect();

    const now = this.audioCtx.currentTime;
    const s = this.currentConditioning;

    this.inputGain.gain.setTargetAtTime(dbToGain(s.inputGainDb), now, 0.01);
    if (s.highPassHz !== 'off') {
      this.highPass.frequency.setTargetAtTime(s.highPassHz, now, 0.01);
    }

    const monitorGain = s.directMonitorEnabled ? Math.max(0, Math.min(1, s.directMonitorVolume)) : 0;
    this.directMonitorGain.gain.setTargetAtTime(monitorGain, now, 0.01);

    let head: AudioNode = this.micSource;
    if (!s.bypassConditioning) {
      head.connect(this.inputGain);
      head = this.inputGain;
      if (s.highPassHz !== 'off') {
        head.connect(this.highPass);
        head = this.highPass;
      }
      if (s.limiterEnabled) {
        head.connect(this.limiter);
        head = this.limiter;
      }
    }

    head.connect(this.analyser);
    head.connect(this.recordDest);
    if (this.workletNode) {
      head.connect(this.workletNode);
    } else if (this.fallbackScriptNode) {
      head.connect(this.fallbackScriptNode);
    }

    head.connect(this.directMonitorGain);
    this.directMonitorGain.connect(this.audioCtx.destination);
  }

  public resetClip(): void {
    this.clippedLatch = false;
  }

  public getMeterSnapshot(): MeterSnapshot {
    if (!this.analyser) {
      return { peakDbfs: -60, rmsDbfs: -60, clipped: this.clippedLatch, limiterReductionDb: 0 };
    }
    this.analyser.getFloatTimeDomainData(this.meterBuffer);
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < this.meterBuffer.length; i += 1) {
      const abs = Math.abs(this.meterBuffer[i]);
      if (abs > peak) {
        peak = abs;
      }
      sumSq += abs * abs;
    }
    const rms = Math.sqrt(sumSq / this.meterBuffer.length);
    const peakDbfs = gainToDbfs(peak);
    const rmsDbfs = gainToDbfs(rms);
    if (peakDbfs >= -0.3) {
      this.clippedLatch = true;
    }
    const reduction =
      this.currentConditioning.limiterEnabled &&
      !this.currentConditioning.bypassConditioning &&
      this.limiter
        ? this.limiter.reduction
        : 0;

    return {
      peakDbfs,
      rmsDbfs,
      clipped: this.clippedLatch,
      limiterReductionDb: reduction,
    };
  }

  public playMetronomeClick(accent: boolean): void {
    if (!this.audioCtx) {
      return;
    }
    const now = this.audioCtx.currentTime;
    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
    gain.gain.setValueAtTime(accent ? 0.35 : 0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
    osc.connect(gain);
    gain.connect(this.audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.036);
  }

  public async runLoopbackCalibration(): Promise<{ delayMs: number; confidence: number }> {
    if (!this.audioCtx || !this.micSource) {
      throw new Error('Open an audio input device first');
    }
    const audioCtx = this.audioCtx;
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    const sampleRate = audioCtx.sampleRate;
    const chirp = generateCalibrationChirp(sampleRate, 0.08);
    const captureSamples: Float32Array[] = [];

    const collector = audioCtx.createScriptProcessor(1024, 1, 1);
    const silentOut = audioCtx.createGain();
    silentOut.gain.value = 0;

    let collecting = true;
    collector.onaudioprocess = (event) => {
      if (!collecting) {
        return;
      }
      const ch = event.inputBuffer.getChannelData(0);
      const copy = new Float32Array(ch.length);
      copy.set(ch);
      captureSamples.push(copy);
    };

    this.micSource.connect(collector);
    collector.connect(silentOut);
    silentOut.connect(audioCtx.destination);

    const chirpBuffer = audioCtx.createBuffer(1, chirp.length, sampleRate);
    chirpBuffer.getChannelData(0).set(chirp);
    const chirpSource = audioCtx.createBufferSource();
    chirpSource.buffer = chirpBuffer;
    chirpSource.connect(audioCtx.destination);
    chirpSource.start(audioCtx.currentTime + 0.04);

    await new Promise((resolve) => window.setTimeout(resolve, 600));
    collecting = false;
    try {
      this.micSource.disconnect(collector);
      collector.disconnect();
      silentOut.disconnect();
    } catch {
      undefined;
    }

    let totalLen = 0;
    for (const chunk of captureSamples) {
      totalLen += chunk.length;
    }
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const chunk of captureSamples) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    const leadIgnoreSamples = Math.floor(0.04 * sampleRate);
    const trimmed = merged.subarray(Math.min(merged.length, leadIgnoreSamples));
    return findLoopbackDelayMs(chirp, trimmed, sampleRate, 450);
  }

  public startRecording(constraints: AudioConstraintSettings): void {
    if (!this.rawStream || !this.recordDest) {
      throw new Error('Input stream is not ready');
    }
    this.activeCaptureMode = constraints.captureMode;
    this.activeWavBitDepth = constraints.wavBitDepth;
    this.activeChannelCount = constraints.channelCount;
    this.recordedVideoChunks = [];
    this.capturedPcmChunks = [];
    this.recordingStartMs = performance.now();

    if (constraints.captureMode === 'lossless-wav') {
      if (this.workletNode) {
        this.workletNode.port.postMessage({ capturing: true });
      }
      diagnostics.info('recorder', 'recording_started', {
        mode: 'WAV',
        bitDepth: constraints.wavBitDepth,
        channelCount: constraints.channelCount,
        sampleRate: this.getSampleRate(),
      });
      return;
    }

    const videoTracks =
      constraints.resolution === 'audio-only' ? [] : this.rawStream.getVideoTracks();
    const audioTracks = this.currentConditioning.bypassConditioning
      ? this.rawStream.getAudioTracks()
      : this.recordDest.stream.getAudioTracks();
    const recordStream = new MediaStream([...videoTracks, ...audioTracks]);

    const mimeCandidates =
      videoTracks.length > 0
        ? ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
        : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    const supportedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
    const bps = VIDEO_BITRATE_MAP[constraints.bitratePreset];

    const recorder = new MediaRecorder(recordStream, {
      ...(supportedMime ? { mimeType: supportedMime } : {}),
      ...(videoTracks.length > 0 ? { videoBitsPerSecond: bps } : {}),
    });

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) {
        this.recordedVideoChunks.push(e.data);
      }
    };
    recorder.onerror = (e) => {
      diagnostics.error('recorder', 'media_recorder_error', {
        error: String((e as { error?: unknown }).error ?? 'MediaRecorder error'),
      });
    };
    this.mediaRecorder = recorder;
    recorder.start(250);
    diagnostics.info('recorder', 'recording_started', {
      mode: 'WebM/MP4',
      mimeType: recorder.mimeType || supportedMime || 'default',
      videoTracks: videoTracks.length,
      audioTracks: audioTracks.length,
    });
  }

  public async stopRecording(): Promise<{ blob: Blob; durationSec: number }> {
    const elapsedSec = Math.max(0.25, (performance.now() - this.recordingStartMs) / 1000);
    this.recordingStartMs = 0;

    if (this.activeCaptureMode === 'lossless-wav') {
      if (this.workletNode) {
        this.workletNode.port.postMessage({ capturing: false });
        await new Promise((resolve) => window.setTimeout(resolve, 40));
      }
      const chunks = this.capturedPcmChunks;
      this.capturedPcmChunks = [];
      let totalFrames = 0;
      for (const chunk of chunks) {
        totalFrames += chunk[0]?.length ?? 0;
      }
      const chCount = this.activeChannelCount;
      const merged: Float32Array[] = Array.from(
        { length: chCount },
        () => new Float32Array(totalFrames)
      );
      let frameOffset = 0;
      for (const chunk of chunks) {
        const len = chunk[0]?.length ?? 0;
        for (let ch = 0; ch < chCount; ch += 1) {
          const src = chunk[Math.min(ch, chunk.length - 1)];
          if (src) {
            merged[ch].set(src, frameOffset);
          }
        }
        frameOffset += len;
      }
      const sampleRate = this.getSampleRate();
      const blob = encodeWavPcm(merged, sampleRate, this.activeWavBitDepth);
      const wavDuration = totalFrames > 0 ? totalFrames / sampleRate : elapsedSec;
      diagnostics.info('recorder', 'recording_stopped', {
        mode: 'WAV',
        durationSec: Number(Math.max(0.25, wavDuration).toFixed(2)),
        bytes: blob.size,
      });
      return { blob, durationSec: Math.max(0.25, wavDuration) };
    }

    const recorder = this.mediaRecorder;
    this.mediaRecorder = null;
    if (!recorder || recorder.state === 'inactive') {
      return {
        blob: new Blob(this.recordedVideoChunks, { type: 'video/webm' }),
        durationSec: elapsedSec,
      };
    }

    return await new Promise<{ blob: Blob; durationSec: number }>((resolve) => {
      recorder.onstop = () => {
        const mime = recorder.mimeType || 'video/webm';
        const blob = new Blob(this.recordedVideoChunks, { type: mime });
        this.recordedVideoChunks = [];
        diagnostics.info('recorder', 'recording_stopped', {
          mode: 'WebM/MP4',
          mimeType: mime,
          durationSec: Number(elapsedSec.toFixed(2)),
          bytes: blob.size,
        });
        resolve({ blob, durationSec: elapsedSec });
      };
      recorder.stop();
    });
  }

  public closeInput(): void {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        undefined;
      }
    }
    this.mediaRecorder = null;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ capturing: false });
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.fallbackScriptNode) {
      this.fallbackScriptNode.disconnect();
      this.fallbackScriptNode = null;
    }
    this.micSource?.disconnect();
    this.inputGain?.disconnect();
    this.highPass?.disconnect();
    this.limiter?.disconnect();
    this.analyser?.disconnect();
    this.directMonitorGain?.disconnect();
    this.silentSink?.disconnect();
    this.micSource = null;
    this.inputGain = null;
    this.highPass = null;
    this.limiter = null;
    this.analyser = null;
    this.directMonitorGain = null;
    this.recordDest = null;
    this.silentSink = null;

    if (this.rawStream) {
      for (const track of this.rawStream.getTracks()) {
        track.stop();
      }
      this.rawStream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
  }
}
