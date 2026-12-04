import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { Clip, StudioState, Track } from '../types/studio.ts';
import { writeBlobByHash } from '../storage/opfs.ts';
import { replaceFullState } from '../storage/db.ts';
import { muxWebm, type MuxedPacket } from './webmMuxer.ts';

export function shouldSuppressAutoSeed(locationSearch: string): boolean {
  try {
    const params = new URLSearchParams(locationSearch);
    const room = params.get('room');
    return Boolean(room && room.trim().length > 0);
  } catch {
    return false;
  }
}

interface SeedSpec {
  id: string;
  trackId: string;
  opfsFileName: string;
  name: string;
  performer: string;
  instrument: string;
  role: string;
  color: string;
  startTime: number;
  duration: number;
  pan: number;
  palette: [string, string, string];
  notes: number[];
  tempoSec: number;
}

const SEED_SPECS: SeedSpec[] = [
  {
    id: 'seed-clip-1',
    trackId: 'seed-track-1',
    opfsFileName: 'seed-take-01-elena.webm',
    name: 'Take 01 — Elena',
    performer: 'Elena',
    instrument: 'Alto Flute',
    role: 'Intro',
    color: '#A3B899',
    startTime: 0,
    duration: 24,
    pan: -0.25,
    palette: ['#E9EFE6', '#C9DAC3', '#526B56'],
    notes: [293.66, 329.63, 392.0, 440.0, 392.0, 329.63, 293.66, 261.63],
    tempoSec: 1.5,
  },
  {
    id: 'seed-clip-2',
    trackId: 'seed-track-2',
    opfsFileName: 'seed-take-02-marcus.webm',
    name: 'Take 02 — Marcus',
    performer: 'Marcus',
    instrument: 'Concert Flute',
    role: 'Counter-Melody',
    color: '#D4A58E',
    startTime: 8,
    duration: 28,
    pan: 0.3,
    palette: ['#F4EBE6', '#E4C8BA', '#8A5A44'],
    notes: [587.33, 659.25, 783.99, 659.25, 587.33, 523.25, 587.33, 659.25],
    tempoSec: 1.0,
  },
  {
    id: 'seed-clip-3',
    trackId: 'seed-track-3',
    opfsFileName: 'seed-take-03-sofia.webm',
    name: 'Take 03 — Sofia',
    performer: 'Sofia',
    instrument: 'Bass Flute',
    role: 'Harmonic Bed',
    color: '#9FB3C8',
    startTime: 16,
    duration: 28,
    pan: 0,
    palette: ['#EAEFF5', '#C5D5E4', '#4B647D'],
    notes: [146.83, 146.83, 196.0, 196.0, 174.61, 174.61, 146.83, 130.81],
    tempoSec: 3.5,
  },
];

function drawPerformerFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spec: SeedSpec,
  t: number
): void {
  const [bgLight, bgMid, accent] = spec.palette;
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, bgLight);
  grad.addColorStop(1, bgMid);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const noteIndex = Math.floor(t / spec.tempoSec) % spec.notes.length;
  const phaseInNote = (t % spec.tempoSec) / spec.tempoSec;
  const breathAmp = Math.sin(phaseInNote * Math.PI);

  ctx.save();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.25 + breathAmp * 0.35;
  ctx.lineWidth = 2.5;
  for (let ring = 0; ring < 3; ring += 1) {
    const radius = 58 + ring * 26 + breathAmp * 18;
    ctx.beginPath();
    ctx.arc(width * 0.5, height * 0.48, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.beginPath();
  const points = 64;
  for (let i = 0; i <= points; i += 1) {
    const x = width * 0.16 + (i / points) * (width * 0.68);
    const norm = i / points;
    const envelope = Math.sin(norm * Math.PI);
    const wave =
      Math.sin(norm * 14 + t * 5 + noteIndex) * 18 * (0.35 + breathAmp * 0.65) * envelope;
    const y = height * 0.48 + wave;
    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#1F2421';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(spec.performer, 28, 44);

  ctx.fillStyle = '#4B524D';
  ctx.font = '500 14px system-ui, -apple-system, sans-serif';
  ctx.fillText(`${spec.instrument} · ${spec.role}`, 28, 68);

  const mins = Math.floor(t / 60);
  const secs = Math.floor(t % 60);
  const tenths = Math.floor((t % 1) * 10);
  const tc = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
  ctx.fillStyle = '#1F2421';
  ctx.font = '500 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(tc, width - 88, height - 24);
}

function synthesizeFlutePcm(spec: SeedSpec, sampleRate: number): Float32Array {
  const totalSamples = Math.floor(spec.duration * sampleRate);
  const pcm = new Float32Array(totalSamples);
  let phase = 0;
  let phase2 = 0;

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    const noteIndex = Math.floor(t / spec.tempoSec) % spec.notes.length;
    const freq = spec.notes[noteIndex];
    const localT = (t % spec.tempoSec) / spec.tempoSec;
    const attack = Math.min(1, localT / 0.12);
    const release = Math.min(1, (1 - localT) / 0.18);
    const env = Math.min(attack, release) * 0.24;

    const vibrato = 1 + Math.sin(2 * Math.PI * 4.8 * t) * 0.0045;
    const f = freq * vibrato;

    phase += (2 * Math.PI * f) / sampleRate;
    phase2 += (2 * Math.PI * f * 2) / sampleRate;

    const fundamental = Math.sin(phase);
    const overtone = Math.sin(phase2) * 0.22;
    const breath = (Math.sin(i * 12.9898) * 43758.5453 - Math.floor(Math.sin(i * 12.9898) * 43758.5453) - 0.5) * 0.03;

    pcm[i] = (fundamental + overtone + breath) * env;
  }

  return pcm;
}

async function detectSeedWebCodecsContainer(
  width: number,
  height: number
): Promise<'webm' | 'mp4' | null> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
    return null;
  }
  try {
    const [vWebm, aWebm] = await Promise.all([
      VideoEncoder.isConfigSupported({
        codec: 'vp8',
        width,
        height,
        bitrate: 600_000,
        framerate: 15,
      }),
      AudioEncoder.isConfigSupported({
        codec: 'opus',
        sampleRate: 48000,
        numberOfChannels: 1,
        bitrate: 48_000,
      }),
    ]);
    if (vWebm.supported && aWebm.supported) {
      return 'webm';
    }
  } catch {
    undefined;
  }
  try {
    const [vMp4, aMp4] = await Promise.all([
      VideoEncoder.isConfigSupported({
        codec: 'avc1.42001E',
        width,
        height,
        bitrate: 600_000,
        framerate: 15,
      }),
      AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: 48000,
        numberOfChannels: 1,
        bitrate: 64_000,
      }),
    ]);
    if (vMp4.supported && aMp4.supported) {
      return 'mp4';
    }
  } catch {
    undefined;
  }
  return null;
}

async function generateWithWebCodecs(
  spec: SeedSpec,
  container: 'webm' | 'mp4'
): Promise<Blob> {
  const width = 640;
  const height = 360;
  const fps = 15;
  const sampleRate = 48000;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D context unavailable');
  }

  const packets: MuxedPacket[] = [];
  const mp4Target = container === 'mp4' ? new ArrayBufferTarget() : null;
  const mp4Muxer =
    container === 'mp4' && mp4Target
      ? new Muxer({
          target: mp4Target,
          video: { codec: 'avc', width, height },
          audio: { codec: 'aac', numberOfChannels: 1, sampleRate },
          fastStart: 'in-memory',
          firstTimestampBehavior: 'offset',
        })
      : null;

  let encoderError: unknown = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (mp4Muxer) {
        mp4Muxer.addVideoChunk(chunk, meta);
        return;
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({
        trackNumber: 1,
        timestampMs: chunk.timestamp / 1000,
        isKeyframe: chunk.type === 'key',
        data,
      });
    },
    error: (err) => {
      encoderError = err;
    },
  });

  videoEncoder.configure({
    codec: container === 'mp4' ? 'avc1.42001E' : 'vp8',
    width,
    height,
    bitrate: 600_000,
    framerate: fps,
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => {
      if (mp4Muxer) {
        mp4Muxer.addAudioChunk(chunk, meta);
        return;
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({
        trackNumber: 2,
        timestampMs: chunk.timestamp / 1000,
        isKeyframe: true,
        data,
      });
    },
    error: (err) => {
      encoderError = err;
    },
  });

  audioEncoder.configure({
    codec: container === 'mp4' ? 'mp4a.40.2' : 'opus',
    sampleRate,
    numberOfChannels: 1,
    bitrate: container === 'mp4' ? 64_000 : 48_000,
  });

  const totalFrames = spec.duration * fps;
  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx += 1) {
    const t = frameIdx / fps;
    drawPerformerFrame(ctx, width, height, spec, t);
    const timestampUs = Math.round((frameIdx * 1_000_000) / fps);
    const frame = new VideoFrame(canvas, {
      timestamp: timestampUs,
      duration: Math.round(1_000_000 / fps),
    });
    videoEncoder.encode(frame, { keyFrame: frameIdx % (fps * 2) === 0 });
    frame.close();
  }

  const pcm = synthesizeFlutePcm(spec, sampleRate);
  const chunkSamples = container === 'mp4' ? 1024 : 960;
  for (let offset = 0; offset < pcm.length; offset += chunkSamples) {
    const slice = pcm.subarray(offset, Math.min(pcm.length, offset + chunkSamples));
    const timestampUs = Math.round((offset / sampleRate) * 1_000_000);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: slice.length,
      numberOfChannels: 1,
      timestamp: timestampUs,
      data: new Float32Array(slice),
    });
    audioEncoder.encode(audioData);
    audioData.close();
  }

  await videoEncoder.flush();
  await audioEncoder.flush();
  videoEncoder.close();
  audioEncoder.close();

  if (encoderError) {
    throw encoderError;
  }

  if (mp4Muxer && mp4Target) {
    mp4Muxer.finalize();
    return new Blob([mp4Target.buffer], { type: 'video/mp4' });
  }

  return muxWebm(packets, width, height, spec.duration * 1000, sampleRate, 1);
}

async function generateWithMediaRecorder(spec: SeedSpec): Promise<Blob> {
  const width = 640;
  const height = 360;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.style.position = 'fixed';
  canvas.style.left = '-9999px';
  canvas.style.top = '0';
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.style.pointerEvents = 'none';
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    throw new Error('2D context unavailable');
  }

  drawPerformerFrame(ctx, width, height, spec, 0);

  const audioCtx = new AudioContext();
  void audioCtx.resume().catch(() => {});
  const dest = audioCtx.createMediaStreamDestination();
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = 'sine';
  gain.gain.value = 0.14;
  osc.connect(gain);
  gain.connect(dest);
  osc.start();

  const videoStream = canvas.captureStream(15);
  const combined = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4',
  ];
  const supportedMime = candidates.find((m) => MediaRecorder.isTypeSupported(m));
  const recorder = supportedMime
    ? new MediaRecorder(combined, { mimeType: supportedMime })
    : new MediaRecorder(combined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) {
      chunks.push(e.data);
    }
  };

  const startedAt = performance.now();
  let rafId = 0;
  const render = () => {
    const elapsed = (performance.now() - startedAt) / 1000;
    const noteIndex = Math.floor(elapsed / spec.tempoSec) % spec.notes.length;
    osc.frequency.setTargetAtTime(spec.notes[noteIndex], audioCtx.currentTime, 0.03);
    drawPerformerFrame(ctx, width, height, spec, elapsed);
    if (elapsed < spec.duration) {
      rafId = requestAnimationFrame(render);
    }
  };

  return await new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      cancelAnimationFrame(rafId);
      osc.stop();
      void audioCtx.close();
      canvas.remove();
      const actualType = recorder.mimeType || supportedMime || 'video/webm';
      resolve(new Blob(chunks, { type: actualType }));
    };
    recorder.start(500);
    rafId = requestAnimationFrame(render);
    window.setTimeout(() => {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    }, spec.duration * 1000);
  });
}

export async function seedDemoChain(
  onProgress?: (label: string, ratio: number) => void
): Promise<StudioState> {
  const webCodecsContainer = await detectSeedWebCodecsContainer(640, 360);
  const tracks: Track[] = [];
  const clips: Clip[] = [];

  const seededAssets = new Map<
    string,
    { sha256: string; opfsFileName: string; mimeType?: string }
  >();
  if (webCodecsContainer) {
    for (let i = 0; i < SEED_SPECS.length; i += 1) {
      const spec = SEED_SPECS[i];
      onProgress?.(`Synthesizing ${spec.name} (${spec.instrument})…`, i / SEED_SPECS.length);
      try {
        const blob = await generateWithWebCodecs(spec, webCodecsContainer);
        if (blob.size > 0) {
          const hashed = await writeBlobByHash(blob);
          seededAssets.set(spec.id, {
            sha256: hashed.sha256,
            opfsFileName: hashed.opfsFileName,
            mimeType: blob.type || undefined,
          });
          continue;
        }
      } catch {
        undefined;
      }
      const fallbackBlob = await generateWithMediaRecorder(spec);
      const hashed = await writeBlobByHash(fallbackBlob);
      seededAssets.set(spec.id, {
        sha256: hashed.sha256,
        opfsFileName: hashed.opfsFileName,
        mimeType: fallbackBlob.type || undefined,
      });
    }
  } else {
    onProgress?.('Synthesizing 3 demo flute takes in parallel (fallback)…', 0.25);
    const blobs = await Promise.all(
      SEED_SPECS.map((spec) => generateWithMediaRecorder(spec))
    );
    for (let i = 0; i < SEED_SPECS.length; i += 1) {
      const hashed = await writeBlobByHash(blobs[i]);
      seededAssets.set(SEED_SPECS[i].id, {
        sha256: hashed.sha256,
        opfsFileName: hashed.opfsFileName,
        mimeType: blobs[i].type || undefined,
      });
    }
  }

  for (let i = 0; i < SEED_SPECS.length; i += 1) {
    const spec = SEED_SPECS[i];
    const asset = seededAssets.get(spec.id);
    tracks.push({
      id: spec.trackId,
      name: spec.name,
      performer: spec.performer,
      instrument: spec.instrument,
      role: spec.role,
      color: spec.color,
      volume: 0.85,
      pan: spec.pan,
      muted: false,
      solo: false,
      order: i,
    });

    clips.push({
      id: spec.id,
      trackId: spec.trackId,
      opfsFileName: asset?.opfsFileName ?? spec.opfsFileName,
      contentHash: asset?.sha256,
      mimeType: asset?.mimeType,
      name: spec.name,
      startTime: spec.startTime,
      trimStart: 0,
      trimEnd: spec.duration,
      sourceDuration: spec.duration,
    });
  }

  onProgress?.('Saving studio timeline…', 1);

  const state: StudioState = {
    project: {
      id: 'default',
      title: 'Breath & Resonance — Chain Piece No. 1',
      layoutMode: 'auto',
      masterVolume: 0.9,
      seeded: true,
      updatedAt: Date.now(),
    },
    tracks,
    clips,
  };

  await replaceFullState(state);
  return state;
}
