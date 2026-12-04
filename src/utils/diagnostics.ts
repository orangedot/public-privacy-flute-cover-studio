export type DiagnosticLevel = 'info' | 'warn' | 'error' | 'verbose';

export type DiagnosticSubsystem =
  | 'audio'
  | 'video'
  | 'recorder'
  | 'storage'
  | 'sync'
  | 'export'
  | 'ui';

export interface DiagnosticEntry {
  id: number;
  timestampIso: string;
  relativeTime: string;
  level: DiagnosticLevel;
  subsystem: DiagnosticSubsystem;
  event: string;
  data?: Record<string, unknown>;
}

export interface SelfCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface SelfCheckReport {
  ranAtIso: string;
  durationMs: number;
  items: SelfCheckItem[];
}

export interface DiagnosticRuntimeContext {
  engineState: 'playing' | 'paused' | 'idle';
  audioCtxState: string;
  audioSampleRate: number;
  audioBaseLatency: number;
  audioOutputLatency: number;
  trackCount: number;
  activeTrackCount: number;
  clipCount: number;
  layoutMode: string;
  displacementPct: number;
  pcmCacheMb: number;
  storageBackend: 'OPFS' | 'IndexedDB' | 'unknown';
  storageUsedBytes: number | null;
  storageQuotaBytes: number | null;
  syncMode: 'local' | 'edit' | 'view';
  syncStatus: string;
  roomId: string | null;
  ntpOffsetMs: number | null;
  ntpRttMs: number | null;
  latencyOffsetMs: number;
  activeTheme: string;
  lastRecorderSettings: Record<string, unknown> | null;
  webCodecsH264: boolean | null;
  webCodecsAac: boolean | null;
}

export interface DiagnosticSnapshot {
  entries: DiagnosticEntry[];
  verboseEnabled: boolean;
  errorCount: number;
  warnCount: number;
  lastSelfCheck: SelfCheckReport | null;
}

export const VERBOSE_LOGS_STORAGE_KEY = 'flute-chain-verbose-logs';
export const MAX_DIAGNOSTIC_ENTRIES = 500;
const REPORT_LOG_TAIL_LIMIT = 150;
const APP_VERSION = '1.0.0';

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

function pad3(n: number): string {
  return String(Math.floor(n)).padStart(3, '0');
}

export function formatRelativeTime(elapsedMs: number): string {
  const safeMs = Math.max(0, Math.floor(elapsedMs));
  const minutes = Math.floor(safeMs / 60000);
  const seconds = Math.floor((safeMs % 60000) / 1000);
  const millis = safeMs % 1000;
  return `${pad2(minutes)}:${pad2(seconds)}.${pad3(millis)}`;
}

export function sanitizeDiagnosticText(input: string): string {
  return input
    .replace(/(#k=)[^&\s"'`]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|key|secret|auth)=)[^&\s"'`]+/gi, '$1[REDACTED]')
    .replace(/("(?:token|editToken|viewToken|secret|authorization)"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2');
}

function readPersistedVerbose(): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(VERBOSE_LOGS_STORAGE_KEY) === 'true';
    }
  } catch {
    return false;
  }
  return false;
}

function writePersistedVerbose(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(VERBOSE_LOGS_STORAGE_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    return;
  }
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) {
    return 'unknown';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function safeJsonCompact(data: Record<string, unknown>): string {
  try {
    return sanitizeDiagnosticText(JSON.stringify(data));
  } catch {
    return '{}';
  }
}

const DEFAULT_RUNTIME_CONTEXT: DiagnosticRuntimeContext = {
  engineState: 'idle',
  audioCtxState: 'uninitialized',
  audioSampleRate: 0,
  audioBaseLatency: 0,
  audioOutputLatency: 0,
  trackCount: 0,
  activeTrackCount: 0,
  clipCount: 0,
  layoutMode: 'auto',
  displacementPct: 0,
  pcmCacheMb: 0,
  storageBackend: 'unknown',
  storageUsedBytes: null,
  storageQuotaBytes: null,
  syncMode: 'local',
  syncStatus: 'disconnected',
  roomId: null,
  ntpOffsetMs: null,
  ntpRttMs: null,
  latencyOffsetMs: 0,
  activeTheme: 'system',
  lastRecorderSettings: null,
  webCodecsH264: null,
  webCodecsAac: null,
};

export class DiagnosticsStore {
  private readonly sessionStartMs = Date.now();
  private readonly maxEntries: number;
  private entries: DiagnosticEntry[] = [];
  private nextId = 1;
  private verboseEnabled = readPersistedVerbose();
  private errorCount = 0;
  private warnCount = 0;
  private lastSelfCheck: SelfCheckReport | null = null;
  private listeners = new Set<() => void>();
  private snapshot: DiagnosticSnapshot;
  private listenersInstalled = false;
  private forwardingConsole = false;
  private contextProvider: (() => Partial<DiagnosticRuntimeContext>) | null = null;
  private lastStorageEstimate: {
    backend: 'OPFS' | 'IndexedDB' | 'unknown';
    used: number | null;
    quota: number | null;
  } = { backend: 'unknown', used: null, quota: null };
  private lastCodecProbe: { h264: boolean | null; aac: boolean | null } = {
    h264: null,
    aac: null,
  };
  private lastRecorderSettings: Record<string, unknown> | null = null;

  constructor(maxEntries = MAX_DIAGNOSTIC_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
    this.snapshot = {
      entries: this.entries,
      verboseEnabled: this.verboseEnabled,
      errorCount: this.errorCount,
      warnCount: this.warnCount,
      lastSelfCheck: this.lastSelfCheck,
    };
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): DiagnosticSnapshot => {
    return this.snapshot;
  };

  private emit(): void {
    this.snapshot = {
      entries: this.entries.slice(),
      verboseEnabled: this.verboseEnabled,
      errorCount: this.errorCount,
      warnCount: this.warnCount,
      lastSelfCheck: this.lastSelfCheck,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }

  public isVerboseEnabled(): boolean {
    return this.verboseEnabled;
  }

  public setVerboseEnabled(enabled: boolean): void {
    if (this.verboseEnabled === enabled) {
      return;
    }
    this.verboseEnabled = enabled;
    writePersistedVerbose(enabled);
    this.log('info', 'ui', 'verbose_logging_toggled', { enabled });
  }

  public registerRuntimeContextProvider(
    provider: () => Partial<DiagnosticRuntimeContext>
  ): void {
    this.contextProvider = provider;
  }

  public recordRecorderSettings(settings: Record<string, unknown>): void {
    this.lastRecorderSettings = settings;
  }

  public recordStorageBackend(backend: 'OPFS' | 'IndexedDB'): void {
    this.lastStorageEstimate.backend = backend;
  }

  public getRuntimeContext(): DiagnosticRuntimeContext {
    const provided = this.contextProvider ? this.contextProvider() : {};
    return {
      ...DEFAULT_RUNTIME_CONTEXT,
      storageBackend: this.lastStorageEstimate.backend,
      storageUsedBytes: this.lastStorageEstimate.used,
      storageQuotaBytes: this.lastStorageEstimate.quota,
      lastRecorderSettings: this.lastRecorderSettings,
      webCodecsH264: this.lastCodecProbe.h264,
      webCodecsAac: this.lastCodecProbe.aac,
      ...provided,
    };
  }

  public log(
    level: DiagnosticLevel,
    subsystem: DiagnosticSubsystem,
    event: string,
    data?: Record<string, unknown>
  ): void {
    if (level === 'verbose' && !this.verboseEnabled) {
      return;
    }
    const now = Date.now();
    const entry: DiagnosticEntry = {
      id: this.nextId,
      timestampIso: new Date(now).toISOString(),
      relativeTime: formatRelativeTime(now - this.sessionStartMs),
      level,
      subsystem,
      event,
      ...(data ? { data } : {}),
    };
    this.nextId += 1;

    if (level === 'error') {
      this.errorCount += 1;
    } else if (level === 'warn') {
      this.warnCount += 1;
    }

    if (this.entries.length >= this.maxEntries) {
      this.entries = [...this.entries.slice(this.entries.length - this.maxEntries + 1), entry];
    } else {
      this.entries = [...this.entries, entry];
    }
    this.emit();
  }

  public info(
    subsystem: DiagnosticSubsystem,
    event: string,
    data?: Record<string, unknown>
  ): void {
    this.log('info', subsystem, event, data);
  }

  public warn(
    subsystem: DiagnosticSubsystem,
    event: string,
    data?: Record<string, unknown>
  ): void {
    this.log('warn', subsystem, event, data);
  }

  public error(
    subsystem: DiagnosticSubsystem,
    event: string,
    data?: Record<string, unknown>
  ): void {
    this.log('error', subsystem, event, data);
  }

  public verbose(
    subsystem: DiagnosticSubsystem,
    event: string,
    data?: Record<string, unknown>
  ): void {
    if (!this.verboseEnabled) {
      return;
    }
    this.log('verbose', subsystem, event, data);
  }

  public clear(): void {
    this.entries = [];
    this.errorCount = 0;
    this.warnCount = 0;
    this.emit();
  }

  public installGlobalListeners(): void {
    if (this.listenersInstalled) {
      return;
    }
    this.listenersInstalled = true;

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('error', (event) => {
        this.error('ui', 'window_error', {
          message: event.message || 'Unknown error',
          filename: event.filename || '',
          lineno: event.lineno || 0,
          colno: event.colno || 0,
        });
      });

      window.addEventListener('unhandledrejection', (event) => {
        const reason =
          event.reason instanceof Error
            ? event.reason.message
            : typeof event.reason === 'string'
              ? event.reason
              : String(event.reason);
        this.error('ui', 'unhandled_rejection', { reason });
      });
    }

    if (typeof console !== 'undefined') {
      const origError = console.error.bind(console);
      const origWarn = console.warn.bind(console);

      console.error = (...args: unknown[]) => {
        origError(...args);
        if (this.forwardingConsole) {
          return;
        }
        this.forwardingConsole = true;
        try {
          const message = args
            .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : String(a)))
            .join(' ')
            .slice(0, 400);
          this.error('ui', 'console_error', { message });
        } finally {
          this.forwardingConsole = false;
        }
      };

      console.warn = (...args: unknown[]) => {
        origWarn(...args);
        if (this.forwardingConsole) {
          return;
        }
        this.forwardingConsole = true;
        try {
          const message = args
            .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : String(a)))
            .join(' ')
            .slice(0, 400);
          this.warn('ui', 'console_warn', { message });
        } finally {
          this.forwardingConsole = false;
        }
      };
    }
  }

  public async runPipelineSelfCheck(): Promise<SelfCheckReport> {
    const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const items: SelfCheckItem[] = [];

    const audioCheck = async (): Promise<SelfCheckItem> => {
      const Ctx =
        typeof AudioContext !== 'undefined'
          ? AudioContext
          : typeof window !== 'undefined'
            ? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
            : undefined;
      if (!Ctx) {
        return {
          id: 'audio',
          label: 'AudioContext',
          status: 'fail',
          detail: 'AudioContext API unavailable',
        };
      }
      const ctx = this.contextProvider?.();
      if (ctx?.audioCtxState && ctx.audioCtxState !== 'uninitialized' && ctx.audioSampleRate) {
        return {
          id: 'audio',
          label: 'AudioContext',
          status: ctx.audioCtxState === 'running' ? 'pass' : 'warn',
          detail: `${ctx.audioCtxState}, ${ctx.audioSampleRate} Hz, outputLatency ${Math.round((ctx.audioOutputLatency ?? 0) * 1000)} ms`,
        };
      }
      let probeCtx: AudioContext | null = null;
      try {
        probeCtx = new Ctx();
        const withLatency = probeCtx as AudioContext & { outputLatency?: number };
        const outLat = Number.isFinite(withLatency.outputLatency)
          ? Math.round((withLatency.outputLatency ?? 0) * 1000)
          : 0;
        const state = probeCtx.state;
        const rate = probeCtx.sampleRate;
        return {
          id: 'audio',
          label: 'AudioContext',
          status: state === 'running' || state === 'suspended' ? 'pass' : 'warn',
          detail: `${state}, ${rate} Hz, outputLatency ${outLat} ms`,
        };
      } catch (err) {
        return {
          id: 'audio',
          label: 'AudioContext',
          status: 'fail',
          detail: err instanceof Error ? err.message : 'Failed to create AudioContext',
        };
      } finally {
        if (probeCtx) {
          void probeCtx.close().catch(() => undefined);
        }
      }
    };

    const storageCheck = async (): Promise<SelfCheckItem> => {
      let backend: 'OPFS' | 'IndexedDB' | 'unknown' = 'unknown';
      let opfsWritable = false;

      if (typeof navigator !== 'undefined' && navigator.storage?.getDirectory) {
        try {
          const root = await Promise.race([
            navigator.storage.getDirectory(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 150)),
          ]);
          if (root) {
            const probeHandle = await root.getFileHandle('.diag-selfcheck', { create: true });
            if (typeof probeHandle.createWritable === 'function') {
              const w = await probeHandle.createWritable();
              await w.write('ok');
              await w.close();
              await root.removeEntry('.diag-selfcheck');
              opfsWritable = true;
              backend = 'OPFS';
            }
          }
        } catch {
          opfsWritable = false;
        }
      }

      if (!opfsWritable && typeof indexedDB !== 'undefined') {
        backend = 'IndexedDB';
      }

      let used: number | null = null;
      let quota: number | null = null;
      if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
        try {
          const est = await Promise.race([
            navigator.storage.estimate(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 120)),
          ]);
          if (est) {
            used = est.usage ?? null;
            quota = est.quota ?? null;
          }
        } catch {
          used = null;
          quota = null;
        }
      }

      this.lastStorageEstimate = { backend, used, quota };
      const quotaText =
        used !== null && quota !== null
          ? `${formatBytes(used)} / ${formatBytes(quota)}`
          : 'quota unavailable';

      return {
        id: 'storage',
        label: 'Storage Backend',
        status: backend === 'OPFS' ? 'pass' : backend === 'IndexedDB' ? 'warn' : 'fail',
        detail:
          backend === 'OPFS'
            ? `OPFS writable (${quotaText})`
            : backend === 'IndexedDB'
              ? `IndexedDB fallback (${quotaText})`
              : 'No persistent storage backend available',
      };
    };

    const webCodecsCheck = async (): Promise<SelfCheckItem> => {
      if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
        this.lastCodecProbe = { h264: false, aac: false };
        return {
          id: 'webcodecs',
          label: 'WebCodecs (H.264 / AAC)',
          status: 'warn',
          detail: 'Unavailable (MediaRecorder fallback will be used)',
        };
      }
      let h264 = false;
      let aac = false;
      try {
        const vRes = await VideoEncoder.isConfigSupported({
          codec: 'avc1.4d002a',
          width: 1280,
          height: 720,
          bitrate: 5_000_000,
          framerate: 30,
        });
        h264 = Boolean(vRes.supported);
      } catch {
        h264 = false;
      }
      try {
        const aRes = await AudioEncoder.isConfigSupported({
          codec: 'mp4a.40.2',
          sampleRate: 48000,
          numberOfChannels: 2,
          bitrate: 192_000,
        });
        aac = Boolean(aRes.supported);
      } catch {
        aac = false;
      }
      this.lastCodecProbe = { h264, aac };
      return {
        id: 'webcodecs',
        label: 'WebCodecs (H.264 / AAC)',
        status: h264 && aac ? 'pass' : 'warn',
        detail: `H.264: ${h264 ? 'yes' : 'no'}, AAC: ${aac ? 'yes' : 'no'}`,
      };
    };

    const permissionsCheck = async (): Promise<SelfCheckItem> => {
      const hasMediaDevices =
        typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
      if (!hasMediaDevices) {
        return {
          id: 'media',
          label: 'Media Devices & Permissions',
          status: 'fail',
          detail: 'navigator.mediaDevices unavailable',
        };
      }
      let micState = 'unknown';
      let camState = 'unknown';
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        try {
          const mic = await navigator.permissions.query({
            name: 'microphone' as PermissionName,
          });
          micState = mic.state;
        } catch {
          micState = 'unsupported';
        }
        try {
          const cam = await navigator.permissions.query({
            name: 'camera' as PermissionName,
          });
          camState = cam.state;
        } catch {
          camState = 'unsupported';
        }
      }
      return {
        id: 'media',
        label: 'Media Devices & Permissions',
        status: micState === 'denied' || camState === 'denied' ? 'warn' : 'pass',
        detail: `mic: ${micState}, camera: ${camState}`,
      };
    };

    const results = await Promise.all([
      audioCheck(),
      storageCheck(),
      webCodecsCheck(),
      permissionsCheck(),
    ]);
    items.push(...results);

    const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const durationMs = Math.max(1, Math.round(endMs - startMs));
    const report: SelfCheckReport = {
      ranAtIso: new Date().toISOString(),
      durationMs,
      items,
    };
    this.lastSelfCheck = report;
    this.info('ui', 'pipeline_self_check', {
      durationMs,
      results: items.map((i) => `${i.id}:${i.status}`).join(', '),
    });
    return report;
  }

  public buildDiagnosticReport(): string {
    const ctx = this.getRuntimeContext();
    const now = new Date();
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
    const platform = typeof navigator !== 'undefined' ? navigator.platform : 'unknown';
    const viewport =
      typeof window !== 'undefined'
        ? `${window.innerWidth}x${window.innerHeight}`
        : 'unknown';
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const rawUrl = typeof window !== 'undefined' ? window.location.href : 'node://local';
    const safeUrl = sanitizeDiagnosticText(rawUrl);

    const lines: string[] = [
      '# Public Privacy #1 Flute Cover Studio — Diagnostic Report',
      '',
      '## Environment',
      `- App Version: ${APP_VERSION}`,
      `- UTC Time: ${now.toISOString()}`,
      `- Local Time: ${now.toLocaleString()}`,
      `- URL: ${safeUrl}`,
      `- User-Agent: ${ua}`,
      `- Platform: ${platform}`,
      `- Viewport / DPR: ${viewport} @ ${dpr}x`,
      `- Active Theme: ${ctx.activeTheme}`,
      `- Verbose Logging: ${this.verboseEnabled ? 'enabled' : 'disabled'}`,
      '',
      '## Live Engine Snapshot',
      `- Engine State: ${ctx.engineState}`,
      `- AudioContext: ${ctx.audioCtxState} (${ctx.audioSampleRate ? `${(ctx.audioSampleRate / 1000).toFixed(1)} kHz` : 'n/a'}, baseLatency ${Math.round(ctx.audioBaseLatency * 1000)} ms, outputLatency ${Math.round(ctx.audioOutputLatency * 1000)} ms)`,
      `- Tracks / Clips: ${ctx.trackCount} tracks (${ctx.activeTrackCount} active), ${ctx.clipCount} clips`,
      `- Stage Layout: ${ctx.layoutMode} (displacement ${Math.round(ctx.displacementPct)}%)`,
      `- PCM Cache: ${ctx.pcmCacheMb.toFixed(1)} MB / 150.0 MB`,
      `- Storage: ${ctx.storageBackend} (used ${formatBytes(ctx.storageUsedBytes)} / quota ${formatBytes(ctx.storageQuotaBytes)})`,
      `- Sync: ${ctx.syncMode}${ctx.roomId ? ` (${ctx.roomId}, ${ctx.syncStatus})` : ''}${ctx.ntpOffsetMs !== null ? `, NTP offset ${ctx.ntpOffsetMs} ms (RTT ${ctx.ntpRttMs ?? 0} ms)` : ''}`,
      '',
      '## Recorder & Codec Capabilities',
      `- Latency Calibration Offset: ${ctx.latencyOffsetMs} ms`,
      `- WebCodecs Support: H.264=${ctx.webCodecsH264 === null ? 'unprobed' : ctx.webCodecsH264 ? 'yes' : 'no'}, AAC=${ctx.webCodecsAac === null ? 'unprobed' : ctx.webCodecsAac ? 'yes' : 'no'}`,
      `- Last Active Recorder Settings: ${ctx.lastRecorderSettings ? safeJsonCompact(ctx.lastRecorderSettings) : 'none'}`,
    ];

    if (this.lastSelfCheck) {
      lines.push('', `## Latest Self-Check (${this.lastSelfCheck.durationMs} ms at ${this.lastSelfCheck.ranAtIso})`);
      for (const item of this.lastSelfCheck.items) {
        lines.push(`- [${item.status.toUpperCase()}] ${item.label}: ${item.detail}`);
      }
    }

    const tail = this.entries.slice(-REPORT_LOG_TAIL_LIMIT);
    lines.push('', `## Chronological Event Log (${tail.length} of ${this.entries.length} entries)`);
    if (tail.length === 0) {
      lines.push('(no events recorded)');
    } else {
      for (const entry of tail) {
        const timePart = entry.timestampIso.slice(11, 23);
        const levelPart = entry.level.toUpperCase().padEnd(7, ' ');
        const dataPart = entry.data ? ` ${safeJsonCompact(entry.data)}` : '';
        lines.push(`[${timePart}] [${levelPart.trim()}] [${entry.subsystem}] ${entry.event}${dataPart}`);
      }
    }

    return sanitizeDiagnosticText(lines.join('\n'));
  }
}

export const diagnostics = new DiagnosticsStore();
