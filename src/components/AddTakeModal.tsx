import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Circle,
  Headphones,
  Link2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Sliders,
  Square,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  LATENCY_OFFSET_STORAGE_KEY,
  RecorderEngine,
  computeBeatDurationSec,
  computeLatencyCompensatedTiming,
  enumerateMediaDevices,
  parseTimeSignature,
  type AudioConstraintSettings,
  type BitDepthOption,
  type CaptureMode,
  type ConditioningSettings,
  type DeviceInventory,
  type HighPassOption,
  type ResolutionPreset,
  type TimeSignature,
  type VideoBitratePreset,
} from '../engine/recorderEngine';
import type { StudioEngine } from '../engine/studioEngine';
import type { StageRole } from '../types/studio';
import { readCssVar } from '../utils/theme';
import { formatShortTime } from '../utils/time';

interface AddTakeModalProps {
  defaultStartTime: number;
  engine?: StudioEngine | null;
  onClose: () => void;
  onSaveTake: (payload: {
    blob: Blob;
    performer: string;
    instrument: string;
    role: string;
    stageRole?: StageRole;
    startTime: number;
    trimStart?: number;
    duration: number;
  }) => Promise<void>;
}

type TabMode = 'record' | 'upload' | 'url';
type BackingStartMode = 'zero' | 'playhead' | 'custom';
type CountInPreset = 'off' | '1' | '2' | '4' | 'custom';

function normalizeCloudUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('dropbox.com')) {
    return trimmed
      .replace('www.dropbox.com', 'dl.dropboxusercontent.com')
      .replace(/[?&]dl=0\b/, '');
  }
  return trimmed;
}

const SUPPORTED_MEDIA_ACCEPT =
  '.mp4,.webm,.mov,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.png,.jpg,.jpeg,.webp,video/*,audio/*,image/*';

async function probeMediaDuration(blob: Blob): Promise<number> {
  if (blob.type.startsWith('image/')) {
    return 8;
  }
  const url = URL.createObjectURL(blob);
  const el = document.createElement(blob.type.startsWith('audio/') ? 'audio' : 'video');
  el.preload = 'metadata';
  el.src = url;
  try {
    const duration = await new Promise<number>((resolve) => {
      el.onloadedmetadata = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) {
          resolve(el.duration);
        } else {
          resolve(8);
        }
      };
      el.onerror = () => resolve(8);
    });
    return Math.max(0.5, duration);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function readStoredLatencyOffset(): number {
  try {
    const raw = localStorage.getItem(LATENCY_OFFSET_STORAGE_KEY);
    if (!raw) {
      return 0;
    }
    const num = Number(raw);
    return Number.isFinite(num) ? Math.max(-300, Math.min(300, Math.round(num))) : 0;
  } catch {
    return 0;
  }
}

export function AddTakeModal({
  defaultStartTime,
  engine,
  onClose,
  onSaveTake,
}: AddTakeModalProps) {
  const [tab, setTab] = useState<TabMode>('record');
  const [performer, setPerformer] = useState('You');
  const [instrument, setInstrument] = useState('Concert Flute');
  const [role, setRole] = useState('Chain Layer');
  const [stageRole, setStageRole] = useState<StageRole>('collage');
  const [startTime, setStartTime] = useState(Number(defaultStartTime.toFixed(2)));
  const [trimStartOffset, setTrimStartOffset] = useState(0);

  const [pendingBlob, setPendingBlob] = useState<Blob | null>(null);
  const [pendingDuration, setPendingDuration] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [remoteUrl, setRemoteUrl] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [devices, setDevices] = useState<DeviceInventory>({
    audioInputs: [],
    videoInputs: [],
    audioOutputs: [],
  });
  const [constraints, setConstraints] = useState<AudioConstraintSettings>({
    audioDeviceId: '',
    videoDeviceId: '',
    outputDeviceId: '',
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: 1,
    sampleRate: 48000,
    resolution: '720p',
    fps: 30,
    bitratePreset: 'standard',
    captureMode: 'video-audio',
    wavBitDepth: 24,
    mirrorPreview: false,
  });

  const [conditioning, setConditioning] = useState<ConditioningSettings>({
    inputGainDb: 0,
    highPassHz: 'off',
    limiterEnabled: true,
    bypassConditioning: false,
    directMonitorEnabled: false,
    directMonitorVolume: 0.65,
  });

  const [backingSyncEnabled, setBackingSyncEnabled] = useState(true);
  const [backingStartMode, setBackingStartMode] = useState<BackingStartMode>('playhead');
  const [customPunchInSec, setCustomPunchInSec] = useState(Number(defaultStartTime.toFixed(1)));
  const [backingVolume, setBackingVolume] = useState(0.8);

  const [countInPreset, setCountInPreset] = useState<CountInPreset>('1');
  const [customCountInSec, setCustomCountInSec] = useState(2);
  const [bpm, setBpm] = useState(96);
  const [timeSignature, setTimeSignature] = useState<TimeSignature>('4/4');
  const [audibleClick, setAudibleClick] = useState(true);
  const [clickDuringRec, setClickDuringRec] = useState(false);
  const [beatFlash, setBeatFlash] = useState<{ beat: number; total: number; accent: boolean } | null>(null);

  const [manualLatencyMs, setManualLatencyMs] = useState<number>(() => readStoredLatencyOffset());
  const [autoLatencyMs, setAutoLatencyMs] = useState(0);
  const [calibrating, setCalibrating] = useState(false);
  const [calibrationResult, setCalibrationResult] = useState<{
    delayMs: number;
    confidence: number;
  } | null>(null);

  const [inputArmed, setInputArmed] = useState(false);
  const [countingIn, setCountingIn] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [clipped, setClipped] = useState(false);
  const [limiterReductionDb, setLimiterReductionDb] = useState(0);

  const [auditioning, setAuditioning] = useState(false);
  const [auditionMuteBacking, setAuditionMuteBacking] = useState(false);
  const [nudgeMs, setNudgeMs] = useState(0);
  const [baseRecordedStartSec, setBaseRecordedStartSec] = useState(0);

  const recorderRef = useRef<RecorderEngine | null>(null);
  if (!recorderRef.current) {
    recorderRef.current = new RecorderEngine();
  }

  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const meterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const peakHoldRef = useRef({ value: -60, expiresAt: 0 });
  const recordTimerRef = useRef<number>(0);
  const metronomeTimerRef = useRef<number>(0);
  const auditionAudioCtxRef = useRef<AudioContext | null>(null);
  const auditionSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(LATENCY_OFFSET_STORAGE_KEY, String(manualLatencyMs));
    } catch {
      return;
    }
  }, [manualLatencyMs]);

  const refreshDevices = useCallback(async () => {
    const inv = await enumerateMediaDevices();
    setDevices(inv);
  }, []);

  const stopAudition = useCallback(() => {
    if (auditionSourceRef.current) {
      try {
        auditionSourceRef.current.stop();
      } catch {
        undefined;
      }
      auditionSourceRef.current.disconnect();
      auditionSourceRef.current = null;
    }
    if (previewVideoRef.current) {
      previewVideoRef.current.pause();
    }
    engine?.pause();
    engine?.setMonitorVolumeOverride(null);
    setAuditioning(false);
  }, [engine]);

  const stopMetronomeTimers = useCallback(() => {
    window.clearInterval(metronomeTimerRef.current);
    window.clearTimeout(metronomeTimerRef.current);
    setBeatFlash(null);
  }, []);

  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  useEffect(() => {
    return () => {
      window.clearInterval(recordTimerRef.current);
      stopMetronomeTimers();
      stopAudition();
      recorderRef.current?.closeInput();
      if (auditionAudioCtxRef.current) {
        void auditionAudioCtxRef.current.close();
        auditionAudioCtxRef.current = null;
      }
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl, stopAudition, stopMetronomeTimers]);

  useEffect(() => {
    if (inputArmed) {
      recorderRef.current?.updateConditioning(conditioning);
    }
  }, [conditioning, inputArmed]);

  useEffect(() => {
    if (inputArmed && constraints.outputDeviceId) {
      void recorderRef.current?.setOutputDevice(constraints.outputDeviceId);
      void engine?.setSinkId(constraints.outputDeviceId);
    }
  }, [constraints.outputDeviceId, engine, inputArmed]);

  useEffect(() => {
    if (!inputArmed || tab !== 'record') {
      return;
    }
    let rafId = 0;
    const drawMeter = () => {
      const rec = recorderRef.current;
      const canvas = meterCanvasRef.current;
      if (rec && canvas) {
        const snap = rec.getMeterSnapshot();
        setClipped(snap.clipped);
        setLimiterReductionDb(snap.limiterReductionDb);

        const now = performance.now();
        if (snap.peakDbfs >= peakHoldRef.current.value || now > peakHoldRef.current.expiresAt) {
          peakHoldRef.current = { value: snap.peakDbfs, expiresAt: now + 1200 };
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);
          ctx.fillStyle = readCssVar('--meter-bg', '#EFECE4');
          ctx.fillRect(0, 0, w, h);

          const norm = (db: number) => Math.max(0, Math.min(1, (db + 60) / 60));
          const rmsW = norm(snap.rmsDbfs) * w;
          const peakW = norm(snap.peakDbfs) * w;
          const holdX = norm(peakHoldRef.current.value) * w;

          ctx.fillStyle = readCssVar('--meter-rms', '#526B56');
          ctx.fillRect(0, 0, rmsW, h);

          ctx.fillStyle =
            snap.peakDbfs > -3
              ? readCssVar('--meter-clip', '#C9645B')
              : snap.peakDbfs > -12
                ? readCssVar('--meter-warn', '#C49A45')
                : readCssVar('--meter-mid', '#80A083');
          ctx.fillRect(rmsW, 0, Math.max(0, peakW - rmsW), h);

          ctx.fillStyle = readCssVar('--meter-peak', '#1F2421');
          ctx.fillRect(Math.max(0, holdX - 2), 0, 2, h);
        }
      }
      rafId = requestAnimationFrame(drawMeter);
    };
    rafId = requestAnimationFrame(drawMeter);
    return () => cancelAnimationFrame(rafId);
  }, [inputArmed, tab]);

  const armInput = async (overrideConstraints?: AudioConstraintSettings) => {
    setError(null);
    const activeConstraints = overrideConstraints ?? constraints;
    try {
      const stream = await recorderRef.current!.openInput(activeConstraints, conditioning);
      setInputArmed(true);
      const lat = recorderRef.current!.getBaseAndOutputLatency();
      setAutoLatencyMs(Math.round((lat.baseLatency + lat.outputLatency) * 1000));
      await refreshDevices();
      if (liveVideoRef.current) {
        liveVideoRef.current.srcObject = stream;
        await liveVideoRef.current.play().catch(() => undefined);
      }
    } catch {
      setInputArmed(false);
      setError('Could not access selected microphone/camera with these constraints.');
    }
  };

  const getIntendedRecordingStart = (): number => {
    if (backingStartMode === 'zero') {
      return 0;
    }
    if (backingStartMode === 'custom') {
      return Math.max(0, customPunchInSec);
    }
    return Math.max(0, defaultStartTime);
  };

  const beginCaptureNow = async (intendedStart: number) => {
    const rec = recorderRef.current;
    if (!rec) {
      return;
    }
    if (backingSyncEnabled && engine) {
      engine.setMonitorVolumeOverride(backingVolume);
      engine.seek(intendedStart);
      await engine.play();
    }
    rec.startRecording(constraints);
    setRecording(true);
    setRecordSeconds(0);
    recordTimerRef.current = window.setInterval(() => {
      setRecordSeconds((s) => s + 1);
    }, 1000);
  };

  const startOverdubFlow = async () => {
    setError(null);
    stopAudition();
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setPendingBlob(null);

    if (!inputArmed) {
      await armInput();
    }
    const rec = recorderRef.current;
    if (!rec || !rec.getLiveStream()) {
      return;
    }

    const intendedStart = getIntendedRecordingStart();
    const beatSec = computeBeatDurationSec(bpm, timeSignature);
    const { beatsPerBar } = parseTimeSignature(timeSignature);

    let countInBeats = 0;
    let customMs = 0;
    if (countInPreset === '1') {
      countInBeats = beatsPerBar;
    } else if (countInPreset === '2') {
      countInBeats = beatsPerBar * 2;
    } else if (countInPreset === '4') {
      countInBeats = beatsPerBar * 4;
    } else if (countInPreset === 'custom') {
      customMs = Math.max(500, customCountInSec * 1000);
    }

    const runPostCountInClickLoop = () => {
      if (!clickDuringRec) {
        return;
      }
      let beatIdx = 0;
      metronomeTimerRef.current = window.setInterval(() => {
        const isDownbeat = beatIdx % beatsPerBar === 0;
        if (audibleClick) {
          rec.playMetronomeClick(isDownbeat);
        }
        setBeatFlash({ beat: (beatIdx % beatsPerBar) + 1, total: beatsPerBar, accent: isDownbeat });
        beatIdx += 1;
      }, beatSec * 1000);
    };

    if (countInPreset === 'off') {
      await beginCaptureNow(intendedStart);
      runPostCountInClickLoop();
      return;
    }

    setCountingIn(true);
    if (countInPreset === 'custom') {
      if (audibleClick) {
        rec.playMetronomeClick(true);
      }
      setBeatFlash({ beat: 1, total: 1, accent: true });
      metronomeTimerRef.current = window.setTimeout(() => {
        setCountingIn(false);
        setBeatFlash(null);
        void beginCaptureNow(intendedStart).then(() => runPostCountInClickLoop());
      }, customMs);
      return;
    }

    let currentBeat = 0;
    const triggerBeat = () => {
      const isDownbeat = currentBeat % beatsPerBar === 0;
      if (audibleClick) {
        rec.playMetronomeClick(isDownbeat);
      }
      setBeatFlash({
        beat: (currentBeat % beatsPerBar) + 1,
        total: beatsPerBar,
        accent: isDownbeat,
      });
      currentBeat += 1;
    };

    triggerBeat();
    metronomeTimerRef.current = window.setInterval(() => {
      if (currentBeat >= countInBeats) {
        window.clearInterval(metronomeTimerRef.current);
        setCountingIn(false);
        setBeatFlash(null);
        void beginCaptureNow(intendedStart).then(() => runPostCountInClickLoop());
        return;
      }
      triggerBeat();
    }, beatSec * 1000);
  };

  const stopRecording = async () => {
    window.clearInterval(recordTimerRef.current);
    stopMetronomeTimers();
    if (countingIn) {
      setCountingIn(false);
      return;
    }
    if (!recording) {
      return;
    }
    if (backingSyncEnabled && engine) {
      engine.pause();
      engine.setMonitorVolumeOverride(null);
    }

    const rec = recorderRef.current;
    if (!rec) {
      return;
    }
    const { blob, durationSec } = await rec.stopRecording();
    const probed = await probeMediaDuration(blob);
    const finalDuration = probed > 0.25 ? probed : durationSec;

    const lat = rec.getBaseAndOutputLatency();
    const comp = computeLatencyCompensatedTiming(
      getIntendedRecordingStart(),
      lat.baseLatency,
      lat.outputLatency,
      manualLatencyMs
    );

    setBaseRecordedStartSec(comp.startTime);
    setStartTime(comp.startTime);
    setTrimStartOffset(comp.trimStart);
    setNudgeMs(0);
    setPendingBlob(blob);
    setPendingDuration(finalDuration);
    setPreviewUrl(URL.createObjectURL(blob));
    setRecording(false);
  };

  const handleRunCalibration = async () => {
    setError(null);
    if (!inputArmed) {
      await armInput();
    }
    const rec = recorderRef.current;
    if (!rec) {
      return;
    }
    setCalibrating(true);
    try {
      const res = await rec.runLoopbackCalibration();
      setCalibrationResult(res);
    } catch {
      setError('Calibration requires active microphone and speaker access.');
    } finally {
      setCalibrating(false);
    }
  };

  const toggleAudition = async () => {
    if (!pendingBlob) {
      return;
    }
    if (auditioning) {
      stopAudition();
      return;
    }

    const effectiveStart = Math.max(0, baseRecordedStartSec + nudgeMs / 1000);
    setStartTime(Number(effectiveStart.toFixed(3)));

    const ctx = auditionAudioCtxRef.current ?? new AudioContext();
    auditionAudioCtxRef.current = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    try {
      const buf = await ctx.decodeAudioData((await pendingBlob.arrayBuffer()).slice(0));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      auditionSourceRef.current = src;

      if (engine && !auditionMuteBacking) {
        engine.setMonitorVolumeOverride(backingVolume);
        engine.seek(effectiveStart);
        await engine.play();
      }
      if (previewVideoRef.current) {
        previewVideoRef.current.currentTime = trimStartOffset;
        previewVideoRef.current.muted = true;
        void previewVideoRef.current.play().catch(() => undefined);
      }

      src.onended = () => {
        stopAudition();
      };
      const playDur = Math.max(0.1, buf.duration - trimStartOffset);
      src.start(ctx.currentTime + 0.015, trimStartOffset, playDur);
      setAuditioning(true);
    } catch {
      if (previewVideoRef.current) {
        previewVideoRef.current.muted = false;
        previewVideoRef.current.currentTime = trimStartOffset;
        void previewVideoRef.current.play().catch(() => undefined);
        if (engine && !auditionMuteBacking) {
          engine.setMonitorVolumeOverride(backingVolume);
          engine.seek(effectiveStart);
          await engine.play();
        }
        setAuditioning(true);
      }
    }
  };

  const handleNudgeChange = (nextMs: number) => {
    setNudgeMs(nextMs);
    const shifted = Math.max(0, baseRecordedStartSec + nextMs / 1000);
    setStartTime(Number(shifted.toFixed(3)));
  };

  const handleFileChange = async (file: File | null) => {
    if (!file) {
      return;
    }
    setError(null);
    stopAudition();
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    const duration = await probeMediaDuration(file);
    setPendingBlob(file);
    setPendingDuration(duration);
    setPreviewUrl(URL.createObjectURL(file));
    setBaseRecordedStartSec(startTime);
    setTrimStartOffset(0);
  };

  const handleFetchUrl = async () => {
    if (!remoteUrl.trim()) {
      return;
    }
    setError(null);
    setFetchingUrl(true);
    try {
      const target = normalizeCloudUrl(remoteUrl);
      const response = await fetch(target);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      if (!blob.type.startsWith('video/') && !blob.type.startsWith('audio/') && blob.size < 1024) {
        throw new Error('Response is not a media stream');
      }
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
      const duration = await probeMediaDuration(blob);
      setPendingBlob(blob);
      setPendingDuration(duration);
      setPreviewUrl(URL.createObjectURL(blob));
      setBaseRecordedStartSec(startTime);
      setTrimStartOffset(0);
    } catch {
      setError(
        'Could not fetch this URL directly (Google Drive and iCloud web links block browser CORS). For testing, use your local iCloud Drive / Google Drive Desktop / Dropbox sync folder in the Upload tab, or a direct CORS-enabled URL.'
      );
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingBlob) {
      return;
    }
    stopAudition();
    recorderRef.current?.closeInput();
    setSaving(true);
    try {
      await onSaveTake({
        blob: pendingBlob,
        performer: performer.trim() || 'Flutist',
        instrument: instrument.trim() || 'Flute',
        role: role.trim() || 'Layer',
        stageRole,
        startTime: Math.max(0, startTime),
        trimStart: trimStartOffset,
        duration: pendingDuration,
      });
      onClose();
    } catch {
      setError('Failed to store take in local OPFS storage.');
      setSaving(false);
    }
  };

  const isAudioTake =
    pendingBlob?.type.startsWith('audio/') ||
    constraints.captureMode === 'lossless-wav' ||
    constraints.resolution === 'audio-only';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 backdrop-blur-xs">
      <div className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl">
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex items-center gap-2">
            <Mic className="h-4 w-4 text-[var(--accent-loop)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Add Flute Take — Acoustic Overdub Suite
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              stopAudition();
              stopMetronomeTimers();
              recorderRef.current?.closeInput();
              onClose();
            }}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                onClick={() => setTab('record')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  tab === 'record'
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Video className="h-3.5 w-3.5" />
                <span>Record Acoustic Overdub</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  stopMetronomeTimers();
                  stopAudition();
                  recorderRef.current?.closeInput();
                  setInputArmed(false);
                  setTab('upload');
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  tab === 'upload'
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Upload File</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  stopMetronomeTimers();
                  stopAudition();
                  recorderRef.current?.closeInput();
                  setInputArmed(false);
                  setTab('url');
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  tab === 'url'
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>Import URL</span>
              </button>
            </div>

            {tab === 'record' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] px-3 py-2 text-xs text-[var(--accent-solo)]">
                  <div className="flex items-center gap-2">
                    <Headphones className="h-4 w-4 shrink-0" />
                    <span>
                      Headphone monitoring recommended for overdubs. Click track routes strictly to headphones.
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium">
                      <input
                        type="checkbox"
                        checked={conditioning.directMonitorEnabled}
                        onChange={(e) =>
                          setConditioning((c) => ({
                            ...c,
                            directMonitorEnabled: e.target.checked,
                          }))
                        }
                      />
                      <span>Direct Mic Monitor</span>
                    </label>
                    {conditioning.directMonitorEnabled && (
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={conditioning.directMonitorVolume}
                        onChange={(e) =>
                          setConditioning((c) => ({
                            ...c,
                            directMonitorVolume: Number(e.target.value),
                          }))
                        }
                        className="w-16 cursor-pointer"
                        title="Direct monitor volume"
                      />
                    )}
                  </div>
                </div>

                <div className="relative aspect-video max-h-64 w-full overflow-hidden rounded-lg bg-[var(--bg-stage)]">
                  {previewUrl ? (
                    pendingBlob?.type.startsWith('audio/') ? (
                      <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-[#F6F5F1]">
                        <Activity className="h-8 w-8 text-[#9DB49E]" />
                        <span className="text-xs font-medium">
                          Lossless Acoustic Take Ready ({pendingDuration.toFixed(2)}s)
                        </span>
                        <audio src={previewUrl} controls className="w-full max-w-md" />
                      </div>
                    ) : (
                      <video
                        ref={previewVideoRef}
                        src={previewUrl}
                        controls
                        className="h-full w-full object-contain"
                      />
                    )
                  ) : isAudioTake ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-[#9AA39C]">
                      <Mic className="h-8 w-8 text-[#9DB49E]" />
                      <span className="text-xs font-medium text-[#F6F5F1]">
                        {constraints.captureMode === 'lossless-wav'
                          ? `Lossless ${constraints.wavBitDepth}-bit PCM (.wav) Acoustic Mode`
                          : 'Audio-Only Capture Mode'}
                      </span>
                      <span className="text-[11px] text-[#9AA39C]">
                        {inputArmed ? 'Input armed and metering below' : 'Click Arm Input or Start Overdub'}
                      </span>
                    </div>
                  ) : (
                    <video
                      ref={liveVideoRef}
                      muted
                      playsInline
                      className={`h-full w-full object-cover ${
                        constraints.mirrorPreview ? '-scale-x-100' : ''
                      }`}
                    />
                  )}

                  {recording && (
                    <div className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-md bg-[#0D0E11]/85 px-2.5 py-1 font-mono text-xs text-[#F6F5F1]">
                      <span className="h-2 w-2 rounded-full bg-[#C9645B] animate-pulse" />
                      <span>REC {formatShortTime(recordSeconds)}</span>
                    </div>
                  )}

                  {beatFlash && (
                    <div
                      className={`absolute top-3 right-3 rounded-md px-3 py-1 font-mono text-xs font-semibold transition ${
                        beatFlash.accent
                          ? 'bg-[#E9EFE6] text-[#1F2421]'
                          : 'bg-[#0D0E11]/85 text-[#F6F5F1]'
                      }`}
                    >
                      {countingIn ? 'COUNT-IN' : 'CLICK'} {beatFlash.beat}/{beatFlash.total}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[var(--text-secondary)]">
                      Input Meter (dBFS · Peak Hold)
                    </span>
                    <div className="flex items-center gap-2">
                      {conditioning.limiterEnabled && !conditioning.bypassConditioning && (
                        <span className="font-mono text-[var(--text-muted)]">
                          GR {limiterReductionDb.toFixed(1)} dB
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          recorderRef.current?.resetClip();
                          setClipped(false);
                        }}
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold cursor-pointer ${
                          clipped
                            ? 'bg-[var(--meter-clip)] text-white'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                        }`}
                        title="Click to reset clip indicator"
                      >
                        {clipped ? 'CLIP (Reset)' : 'SAFE'}
                      </button>
                    </div>
                  </div>
                  <canvas
                    ref={meterCanvasRef}
                    width={640}
                    height={14}
                    className="h-3.5 w-full rounded bg-[var(--meter-bg)]"
                  />
                  <div className="mt-1 flex justify-between font-mono text-[9px] text-[var(--text-muted)]">
                    <span>-60</span>
                    <span>-36</span>
                    <span>-18</span>
                    <span>-6</span>
                    <span>0 dBFS</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void armInput()}
                      disabled={recording || countingIn}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>{inputArmed ? 'Re-arm Input' : 'Arm Input'}</span>
                    </button>

                    {!recording && !countingIn ? (
                      <button
                        type="button"
                        onClick={() => void startOverdubFlow()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3.5 py-2 text-xs font-medium text-[var(--accent-primary-fg)] hover:opacity-90 cursor-pointer"
                      >
                        <Circle className="h-3.5 w-3.5 fill-current text-[#D48C84]" />
                        <span>{pendingBlob ? 'Re-record Take' : 'Start Recording'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void stopRecording()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-danger)] px-3.5 py-2 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
                      >
                        <Square className="h-3.5 w-3.5 fill-current" />
                        <span>{countingIn ? 'Cancel Count-In' : 'Stop Recording'}</span>
                      </button>
                    )}
                  </div>

                  {pendingBlob && (
                    <span className="font-mono text-xs text-[var(--text-muted)]">
                      Captured {pendingDuration.toFixed(2)}s
                    </span>
                  )}
                </div>

                {pendingBlob && (
                  <div className="space-y-2 rounded-lg border border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--accent-solo)]">
                        Post-Take Audition &amp; Micro-Alignment
                      </span>
                      <div className="flex items-center gap-2">
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={auditionMuteBacking}
                            onChange={(e) => setAuditionMuteBacking(e.target.checked)}
                          />
                          <span>Solo Take</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => void toggleAudition()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary-fg)] hover:opacity-90 cursor-pointer"
                        >
                          {auditioning ? (
                            <>
                              <Pause className="h-3.5 w-3.5" />
                              <span>Stop Audition</span>
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" />
                              <span>A/B Audition with Timeline</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="w-24 text-[11px] text-[var(--text-secondary)]">
                        Micro-Nudge:
                      </span>
                      <input
                        type="range"
                        min={-250}
                        max={250}
                        step={1}
                        value={nudgeMs}
                        onChange={(e) => handleNudgeChange(Number(e.target.value))}
                        className="flex-1 cursor-pointer"
                      />
                      <span className="w-16 text-right font-mono text-[11px] text-[var(--text-primary)]">
                        {nudgeMs >= 0 ? `+${nudgeMs}` : nudgeMs} ms
                      </span>
                    </div>
                  </div>
                )}

                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                      <Sliders className="h-3.5 w-3.5 text-[var(--accent-loop)]" />
                      <span>Devices &amp; Raw Capture (DSP Off by Default)</span>
                    </div>

                    <div className="grid grid-cols-1 gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[var(--text-muted)]">Audio Input</span>
                        <select
                          value={constraints.audioDeviceId}
                          onChange={(e) => {
                            const next = { ...constraints, audioDeviceId: e.target.value };
                            setConstraints(next);
                            if (inputArmed) void armInput(next);
                          }}
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                        >
                          <option value="">System Default Microphone</option>
                          {devices.audioInputs.map((d, i) => (
                            <option key={d.deviceId || i} value={d.deviceId}>
                              {d.label || `Mic ${i + 1}`}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[var(--text-muted)]">Video Input</span>
                        <select
                          value={constraints.videoDeviceId}
                          onChange={(e) => {
                            const next = { ...constraints, videoDeviceId: e.target.value };
                            setConstraints(next);
                            if (inputArmed) void armInput(next);
                          }}
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                        >
                          <option value="">System Default Camera</option>
                          {devices.videoInputs.map((d, i) => (
                            <option key={d.deviceId || i} value={d.deviceId}>
                              {d.label || `Camera ${i + 1}`}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[var(--text-muted)]">Audio Output (Headphones)</span>
                        <select
                          value={constraints.outputDeviceId}
                          onChange={(e) =>
                            setConstraints((c) => ({ ...c, outputDeviceId: e.target.value }))
                          }
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                        >
                          <option value="">System Default Output</option>
                          {devices.audioOutputs.map((d, i) => (
                            <option key={d.deviceId || i} value={d.deviceId}>
                              {d.label || `Output ${i + 1}`}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-[var(--text-secondary)]">
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={constraints.echoCancellation}
                          onChange={(e) =>
                            setConstraints((c) => ({ ...c, echoCancellation: e.target.checked }))
                          }
                        />
                        <span>Echo Cancel</span>
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={constraints.noiseSuppression}
                          onChange={(e) =>
                            setConstraints((c) => ({ ...c, noiseSuppression: e.target.checked }))
                          }
                        />
                        <span>Noise Supp</span>
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={constraints.autoGainControl}
                          onChange={(e) =>
                            setConstraints((c) => ({ ...c, autoGainControl: e.target.checked }))
                          }
                        />
                        <span>AGC</span>
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={constraints.mirrorPreview}
                          onChange={(e) =>
                            setConstraints((c) => ({ ...c, mirrorPreview: e.target.checked }))
                          }
                        />
                        <span>Mirror Preview</span>
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[var(--text-muted)]">Capture Mode</span>
                        <select
                          value={constraints.captureMode}
                          onChange={(e) =>
                            setConstraints((c) => ({
                              ...c,
                              captureMode: e.target.value as CaptureMode,
                            }))
                          }
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                        >
                          <option value="video-audio">Video + Audio</option>
                          <option value="lossless-wav">Lossless Audio (.wav)</option>
                        </select>
                      </label>

                      {constraints.captureMode === 'lossless-wav' ? (
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-[var(--text-muted)]">PCM Bit Depth</span>
                          <select
                            value={constraints.wavBitDepth}
                            onChange={(e) =>
                              setConstraints((c) => ({
                                ...c,
                                wavBitDepth: Number(e.target.value) as BitDepthOption,
                              }))
                            }
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                          >
                            <option value={24}>24-bit PCM</option>
                            <option value={16}>16-bit PCM</option>
                          </select>
                        </label>
                      ) : (
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-[var(--text-muted)]">Resolution</span>
                          <select
                            value={constraints.resolution}
                            onChange={(e) =>
                              setConstraints((c) => ({
                                ...c,
                                resolution: e.target.value as ResolutionPreset,
                              }))
                            }
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                          >
                            <option value="720p">720p HD</option>
                            <option value="1080p">1080p Full HD</option>
                            <option value="audio-only">Audio-Only</option>
                          </select>
                        </label>
                      )}

                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[var(--text-muted)]">Channels</span>
                        <select
                          value={constraints.channelCount}
                          onChange={(e) =>
                            setConstraints((c) => ({
                              ...c,
                              channelCount: Number(e.target.value) as 1 | 2,
                            }))
                          }
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                        >
                          <option value={1}>Mono (Flute Mic)</option>
                          <option value={2}>Stereo Pair</option>
                        </select>
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[var(--text-muted)]">Sample Rate</span>
                        <select
                          value={constraints.sampleRate}
                          onChange={(e) =>
                            setConstraints((c) => ({
                              ...c,
                              sampleRate: Number(e.target.value) as 48000 | 44100,
                            }))
                          }
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                        >
                          <option value={48000}>48000 Hz</option>
                          <option value={44100}>44100 Hz</option>
                        </select>
                      </label>

                      {constraints.captureMode === 'video-audio' &&
                        constraints.resolution !== 'audio-only' && (
                          <>
                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-[var(--text-muted)]">Target FPS</span>
                              <select
                                value={constraints.fps}
                                onChange={(e) =>
                                  setConstraints((c) => ({
                                    ...c,
                                    fps: Number(e.target.value) as 30 | 60,
                                  }))
                                }
                                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                              >
                                <option value={30}>30 fps</option>
                                <option value={60}>60 fps</option>
                              </select>
                            </label>

                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-[var(--text-muted)]">Video Bitrate</span>
                              <select
                                value={constraints.bitratePreset}
                                onChange={(e) =>
                                  setConstraints((c) => ({
                                    ...c,
                                    bitratePreset: e.target.value as VideoBitratePreset,
                                  }))
                                }
                                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                              >
                                <option value="low">2.5 Mbps</option>
                                <option value="standard">5.0 Mbps</option>
                                <option value="high">10.0 Mbps</option>
                              </select>
                            </label>
                          </>
                        )}
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--text-primary)]">
                          Input Conditioning Chain
                        </span>
                        <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={conditioning.bypassConditioning}
                            onChange={(e) =>
                              setConditioning((c) => ({
                                ...c,
                                bypassConditioning: e.target.checked,
                              }))
                            }
                          />
                          <span>Bypass (Raw Mic)</span>
                        </label>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="w-20 text-[11px] text-[var(--text-muted)]">Gain / Trim</span>
                        <input
                          type="range"
                          min={-24}
                          max={24}
                          step={0.5}
                          disabled={conditioning.bypassConditioning}
                          value={conditioning.inputGainDb}
                          onChange={(e) =>
                            setConditioning((c) => ({
                              ...c,
                              inputGainDb: Number(e.target.value),
                            }))
                          }
                          className="flex-1 cursor-pointer"
                        />
                        <span className="w-14 text-right font-mono text-[11px] text-[var(--text-primary)]">
                          {conditioning.inputGainDb >= 0
                            ? `+${conditioning.inputGainDb.toFixed(1)}`
                            : conditioning.inputGainDb.toFixed(1)}{' '}
                          dB
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2">
                          <span className="text-[11px] text-[var(--text-muted)]">High-Pass Cut</span>
                          <select
                            disabled={conditioning.bypassConditioning}
                            value={conditioning.highPassHz}
                            onChange={(e) => {
                              const val = e.target.value;
                              setConditioning((c) => ({
                                ...c,
                                highPassHz:
                                  val === 'off' ? 'off' : (Number(val) as HighPassOption),
                              }));
                            }}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                          >
                            <option value="off">Off (Full Range)</option>
                            <option value={60}>60 Hz</option>
                            <option value={80}>80 Hz (Bass Flute Safe)</option>
                            <option value={120}>120 Hz (Concert Flute)</option>
                          </select>
                        </label>

                        <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={conditioning.bypassConditioning}
                            checked={conditioning.limiterEnabled}
                            onChange={(e) =>
                              setConditioning((c) => ({
                                ...c,
                                limiterEnabled: e.target.checked,
                              }))
                            }
                          />
                          <span>Safety Limiter (-1 dBFS)</span>
                        </label>
                      </div>
                    </div>

                    <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--text-primary)]">
                          Backing Sync &amp; Count-In Metronome
                        </span>
                        <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={backingSyncEnabled}
                            onChange={(e) => setBackingSyncEnabled(e.target.checked)}
                          />
                          <span>Play Backing</span>
                        </label>
                      </div>

                      {backingSyncEnabled && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <select
                            value={backingStartMode}
                            onChange={(e) =>
                              setBackingStartMode(e.target.value as BackingStartMode)
                            }
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-primary)]"
                          >
                            <option value="zero">From 00:00</option>
                            <option value="playhead">From Playhead ({defaultStartTime.toFixed(1)}s)</option>
                            <option value="custom">Custom Punch-In</option>
                          </select>
                          {backingStartMode === 'custom' && (
                            <input
                              type="number"
                              min={0}
                              step={0.1}
                              value={customPunchInSec}
                              onChange={(e) => setCustomPunchInSec(Number(e.target.value))}
                              className="w-16 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 font-mono text-[var(--text-primary)]"
                            />
                          )}
                          <label className="flex flex-1 items-center gap-1.5">
                            <span className="text-[var(--text-muted)]">Mix</span>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.05}
                              value={backingVolume}
                              onChange={(e) => setBackingVolume(Number(e.target.value))}
                              className="w-full cursor-pointer"
                            />
                          </label>
                        </div>
                      )}

                      <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                        <label className="flex flex-col gap-0.5">
                          <span className="text-[var(--text-muted)]">Count-In</span>
                          <select
                            value={countInPreset}
                            onChange={(e) => setCountInPreset(e.target.value as CountInPreset)}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[var(--text-primary)]"
                          >
                            <option value="off">Off</option>
                            <option value="1">1 Bar</option>
                            <option value="2">2 Bars</option>
                            <option value="4">4 Bars</option>
                            <option value="custom">Custom sec</option>
                          </select>
                        </label>
                        <label className="flex flex-col gap-0.5">
                          <span className="text-[var(--text-muted)]">BPM</span>
                          <input
                            type="number"
                            min={40}
                            max={240}
                            value={bpm}
                            onChange={(e) => setBpm(Number(e.target.value))}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 font-mono text-[var(--text-primary)]"
                          />
                        </label>
                        <label className="flex flex-col gap-0.5">
                          <span className="text-[var(--text-muted)]">Meter</span>
                          <select
                            value={timeSignature}
                            onChange={(e) => setTimeSignature(e.target.value as TimeSignature)}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[var(--text-primary)]"
                          >
                            <option value="2/4">2/4</option>
                            <option value="3/4">3/4</option>
                            <option value="4/4">4/4</option>
                            <option value="5/4">5/4</option>
                            <option value="6/8">6/8</option>
                          </select>
                        </label>
                      </div>

                      {countInPreset === 'custom' && (
                        <label className="flex items-center gap-2 text-[11px]">
                          <span className="text-[var(--text-muted)]">Custom Count-In (s):</span>
                          <input
                            type="number"
                            min={0.5}
                            max={20}
                            step={0.5}
                            value={customCountInSec}
                            onChange={(e) => setCustomCountInSec(Number(e.target.value))}
                            className="w-16 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[var(--text-primary)]"
                          />
                        </label>
                      )}

                      <div className="flex flex-wrap gap-3 pt-0.5 text-[11px] text-[var(--text-secondary)]">
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={audibleClick}
                            onChange={(e) => setAudibleClick(e.target.checked)}
                          />
                          <span>Audible Click</span>
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={clickDuringRec}
                            onChange={(e) => setClickDuringRec(e.target.checked)}
                          />
                          <span>Continue Click During Recording</span>
                        </label>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-[var(--text-primary)]">
                        Latency Compensation &amp; Loopback Calibration
                      </span>
                      <span className="ml-2 font-mono text-[11px] text-[var(--text-muted)]">
                        Hardware Base+Out: {autoLatencyMs} ms
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={calibrating || recording}
                      onClick={() => void handleRunCalibration()}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                    >
                      {calibrating ? 'Listening for Chirp…' : 'Loopback Click Calibration'}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-[11px] text-[var(--text-muted)]">Manual Latency Offset:</span>
                    <input
                      type="range"
                      min={-300}
                      max={300}
                      step={1}
                      value={manualLatencyMs}
                      onChange={(e) => setManualLatencyMs(Number(e.target.value))}
                      className="flex-1 cursor-pointer"
                    />
                    <span className="w-16 text-right font-mono text-[11px] text-[var(--text-primary)]">
                      {manualLatencyMs >= 0 ? `+${manualLatencyMs}` : manualLatencyMs} ms
                    </span>
                  </div>

                  {calibrationResult && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-[var(--accent-solo-bg)] px-2.5 py-1.5 text-[11px] text-[var(--accent-solo)]">
                      <span>
                        Detected round-trip delay: <strong>{calibrationResult.delayMs} ms</strong>{' '}
                        (confidence {Math.round(calibrationResult.confidence * 100)}%)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setManualLatencyMs(
                            Math.max(-300, Math.min(300, calibrationResult.delayMs - autoLatencyMs))
                          )
                        }
                        className="rounded bg-[var(--accent-primary)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-primary-fg)] cursor-pointer"
                      >
                        Apply Offset
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : tab === 'upload' ? (
              <div className="space-y-3">
                <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] px-4 py-8 text-center transition hover:bg-[var(--bg-hover)]">
                  <Upload className="mb-2 h-5 w-5 text-[var(--text-muted)]" />
                  <span className="text-xs font-medium text-[var(--text-primary)]">
                    Choose a video, audio, or image file
                  </span>
                  <span className="mt-1 text-[11px] text-[var(--text-muted)]">
                    Works with local disk, iCloud Drive, Google Drive Desktop, or Dropbox folders
                  </span>
                  <input
                    type="file"
                    accept={SUPPORTED_MEDIA_ACCEPT}
                    className="hidden"
                    onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
                  />
                </label>
                {previewUrl &&
                  (pendingBlob?.type.startsWith('image/') ? (
                    <img
                      src={previewUrl}
                      alt="Take preview"
                      className="aspect-video max-h-56 w-full rounded-lg bg-[var(--bg-stage)] object-contain"
                    />
                  ) : pendingBlob?.type.startsWith('audio/') ? (
                    <audio src={previewUrl} controls className="w-full" />
                  ) : (
                    <video
                      src={previewUrl}
                      controls
                      className="aspect-video max-h-56 w-full rounded-lg bg-[var(--bg-stage)] object-contain"
                    />
                  ))}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex gap-2">
                  <input
                    type="url"
                    placeholder="https://www.dropbox.com/... or direct .mp4/.webm URL"
                    value={remoteUrl}
                    onChange={(e) => setRemoteUrl(e.target.value)}
                    className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                  <button
                    type="button"
                    disabled={!remoteUrl.trim() || fetchingUrl}
                    onClick={() => void handleFetchUrl()}
                    className="rounded-lg bg-[var(--accent-primary)] px-3.5 py-2 text-xs font-medium text-[var(--accent-primary-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
                  >
                    {fetchingUrl ? 'Loading…' : 'Load'}
                  </button>
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Direct CORS-enabled links (e.g. Dropbox share links or CDN/R2) load directly into OPFS. For Google Drive or iCloud, pick the file from your Mac&apos;s synced folder in the Upload tab.
                </p>
                {previewUrl && (
                  <video
                    src={previewUrl}
                    controls
                    className="aspect-video w-full rounded-lg bg-[var(--bg-stage)] object-contain"
                  />
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--text-muted)]">Performer</span>
                <input
                  type="text"
                  value={performer}
                  onChange={(e) => setPerformer(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[var(--text-primary)]"
                  required
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--text-muted)]">Instrument</span>
                <input
                  type="text"
                  value={instrument}
                  onChange={(e) => setInstrument(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[var(--text-primary)]"
                  required
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--text-muted)]">Part / Role</span>
                <input
                  type="text"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[var(--text-primary)]"
                  required
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--text-muted)]">Stage Role</span>
                <select
                  value={stageRole}
                  onChange={(e) => setStageRole(e.target.value as StageRole)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[var(--text-primary)]"
                >
                  <option value="collage">Grid (Collage)</option>
                  <option value="soloist">Solo (Foreground)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--text-muted)]">Offset (sec)</span>
                <input
                  type="number"
                  min={0}
                  step={0.01}
                  value={startTime}
                  onChange={(e) => setStartTime(Number(e.target.value))}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[var(--text-primary)]"
                  required
                />
              </label>
            </div>

            {error && (
              <div className="rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3 py-2 text-xs text-[var(--accent-danger)]">
                {error}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 sm:px-5">
            <button
              type="button"
              onClick={() => {
                stopAudition();
                stopMetronomeTimers();
                recorderRef.current?.closeInput();
                onClose();
              }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!pendingBlob || saving || recording || countingIn}
              className="rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-primary-fg)] transition hover:opacity-90 disabled:opacity-40 cursor-pointer"
            >
              {saving ? 'Saving to OPFS…' : 'Add to Chain'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
