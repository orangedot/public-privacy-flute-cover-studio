import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Play,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  diagnostics,
  type DiagnosticEntry,
  type DiagnosticRuntimeContext,
} from '../utils/diagnostics';

interface DiagnosticsModalProps {
  onClose: () => void;
  onRebuildCaches: () => Promise<void>;
  onResetAllStorage: () => Promise<void>;
}

type LogFilter = 'all' | 'warn_error' | 'audio_video' | 'sync_storage';

function formatBytesShort(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) {
    return '—';
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function matchesLogFilter(entry: DiagnosticEntry, filter: LogFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'warn_error') {
    return entry.level === 'warn' || entry.level === 'error';
  }
  if (filter === 'audio_video') {
    return entry.subsystem === 'audio' || entry.subsystem === 'video' || entry.subsystem === 'recorder';
  }
  return entry.subsystem === 'sync' || entry.subsystem === 'storage' || entry.subsystem === 'export';
}

export function DiagnosticsModal({
  onClose,
  onRebuildCaches,
  onResetAllStorage,
}: DiagnosticsModalProps) {
  const snap = useSyncExternalStore(diagnostics.subscribe, diagnostics.getSnapshot);
  const [runtimeCtx, setRuntimeCtx] = useState<DiagnosticRuntimeContext>(() =>
    diagnostics.getRuntimeContext()
  );
  const [storageEstimate, setStorageEstimate] = useState<{
    used: number | null;
    quota: number | null;
  }>({ used: null, quota: null });

  const [copied, setCopied] = useState(false);
  const [fallbackReport, setFallbackReport] = useState<string | null>(null);
  const fallbackTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [runningSelfCheck, setRunningSelfCheck] = useState(false);
  const [logsExpanded, setLogsExpanded] = useState(true);
  const [logFilter, setLogFilter] = useState<LogFilter>('all');

  const [rebuildingCaches, setRebuildingCaches] = useState(false);
  const [rebuildDone, setRebuildDone] = useState(false);
  const [reloadingApp, setReloadingApp] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);

  useEffect(() => {
    setRuntimeCtx(diagnostics.getRuntimeContext());
    const id = window.setInterval(() => {
      setRuntimeCtx(diagnostics.getRuntimeContext());
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      void navigator.storage
        .estimate()
        .then((est) => {
          setStorageEstimate({
            used: est.usage ?? null,
            quota: est.quota ?? null,
          });
        })
        .catch(() => undefined);
    }
  }, [snap.lastSelfCheck]);

  useEffect(() => {
    if (fallbackReport !== null && fallbackTextareaRef.current) {
      fallbackTextareaRef.current.focus();
      fallbackTextareaRef.current.select();
    }
  }, [fallbackReport]);

  const filteredTail = useMemo(() => {
    return snap.entries.filter((e) => matchesLogFilter(e, logFilter)).slice(-50);
  }, [snap.entries, logFilter]);

  const handleCopyReport = async () => {
    const report = diagnostics.buildDiagnosticReport();
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
        setFallbackReport(null);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
        return;
      }
      setFallbackReport(report);
    } catch {
      setFallbackReport(report);
    }
  };

  const handleRunSelfCheck = async () => {
    setRunningSelfCheck(true);
    try {
      await diagnostics.runPipelineSelfCheck();
      setRuntimeCtx(diagnostics.getRuntimeContext());
    } finally {
      setRunningSelfCheck(false);
    }
  };

  const handleRebuildCaches = async () => {
    setRebuildingCaches(true);
    setRebuildDone(false);
    try {
      await onRebuildCaches();
      setRebuildDone(true);
      window.setTimeout(() => setRebuildDone(false), 2500);
    } finally {
      setRebuildingCaches(false);
    }
  };

  const handleReloadAndUpdateCache = async () => {
    setReloadingApp(true);
    try {
      if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      undefined;
    } finally {
      window.location.reload();
    }
  };

  const handleConfirmResetAll = async () => {
    setResettingAll(true);
    try {
      await onResetAllStorage();
      setConfirmResetAll(false);
      onClose();
    } finally {
      setResettingAll(false);
    }
  };

  const usedBytes = runtimeCtx.storageUsedBytes ?? storageEstimate.used;
  const quotaBytes = runtimeCtx.storageQuotaBytes ?? storageEstimate.quota;
  const rateLabel = runtimeCtx.audioSampleRate
    ? `${(runtimeCtx.audioSampleRate / 1000).toFixed(1)}kHz`
    : 'n/a';
  const storageLabel =
    runtimeCtx.storageBackend === 'unknown' ? 'IndexedDB' : runtimeCtx.storageBackend;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-xs text-[var(--text-secondary)] shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[var(--accent-solo)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Diagnostics, Live Session Logs &amp; Storage
            </h2>
            {snap.errorCount > 0 && (
              <span className="rounded bg-[var(--accent-danger-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-danger)]">
                {snap.errorCount} {snap.errorCount === 1 ? 'error' : 'errors'}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close diagnostics"
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 space-y-5 overflow-y-auto px-5 py-4">
          <section className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                1. Diagnostics &amp; Live Session Logs
              </h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                Record real-time audio pipeline events, video sync drift, storage health, and room
                sync errors. Copy the report with one tap to debug playback or recording issues.
              </p>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
              <div className="truncate">
                Engine: {runtimeCtx.engineState} | AudioCtx: {runtimeCtx.audioCtxState} ({rateLabel})
                {' | '}Sync: {runtimeCtx.syncMode}
              </div>
              <div className="truncate">
                Tracks: {runtimeCtx.trackCount} ({runtimeCtx.activeTrackCount} active) | PCM Cache:{' '}
                {runtimeCtx.pcmCacheMb.toFixed(1)} MB | Layout: {runtimeCtx.layoutMode}
              </div>
              <div className="truncate">
                Storage: {storageLabel} ({formatBytesShort(usedBytes)} /{' '}
                {formatBytesShort(quotaBytes)}) | Latency Offset: {runtimeCtx.latencyOffsetMs} ms
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  Verbose Diagnostic Logs
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Record high-frequency drift, buffer schedule, and WebSocket telemetry events
                  (persists when enabled)
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={snap.verboseEnabled}
                onClick={() => diagnostics.setVerboseEnabled(!snap.verboseEnabled)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition cursor-pointer ${
                  snap.verboseEnabled
                    ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo)]'
                    : 'border-[var(--border-strong)] bg-[var(--bg-elevated)]'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                    snap.verboseEnabled ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyReport()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-medium text-[var(--accent-primary-fg)] transition hover:opacity-90 cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Copied ✓' : 'Copy Diagnostic Report'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  diagnostics.clear();
                  setFallbackReport(null);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear Logs</span>
              </button>

              <button
                type="button"
                disabled={runningSelfCheck}
                onClick={() => void handleRunSelfCheck()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-60 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{runningSelfCheck ? 'Running Self-Check…' : 'Run Pipeline Self-Check'}</span>
              </button>
            </div>

            {fallbackReport !== null && (
              <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span>Clipboard unavailable — press Cmd/Ctrl+C to copy:</span>
                  <button
                    type="button"
                    onClick={() => setFallbackReport(null)}
                    className="text-[var(--text-primary)] hover:underline cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
                <textarea
                  ref={fallbackTextareaRef}
                  readOnly
                  value={fallbackReport}
                  rows={6}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 font-mono text-[10px] text-[var(--text-primary)]"
                />
              </div>
            )}

            {snap.lastSelfCheck && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                <div className="mb-2 flex items-center justify-between text-[11px]">
                  <span className="font-medium text-[var(--text-primary)]">
                    Pipeline Self-Check Results
                  </span>
                  <span className="text-[var(--text-muted)]">
                    {snap.lastSelfCheck.durationMs} ms
                  </span>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {snap.lastSelfCheck.items.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-[var(--text-primary)]">
                          {item.label}
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-muted)]" title={item.detail}>
                          {item.detail}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          item.status === 'pass'
                            ? 'bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                            : item.status === 'warn'
                              ? 'bg-[var(--accent-warn-bg)] text-[var(--accent-warn)]'
                              : 'bg-[var(--accent-danger-bg)] text-[var(--accent-danger)]'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <button
                  type="button"
                  onClick={() => setLogsExpanded((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-primary)] cursor-pointer"
                >
                  {logsExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  <span>Live Event Tail ({filteredTail.length})</span>
                </button>

                {logsExpanded && (
                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'warn_error', label: 'Warnings & Errors' },
                        { id: 'audio_video', label: 'Audio/Video' },
                        { id: 'sync_storage', label: 'Sync/Storage' },
                      ] as const
                    ).map((pill) => {
                      const active = logFilter === pill.id;
                      return (
                        <button
                          key={pill.id}
                          type="button"
                          onClick={() => setLogFilter(pill.id)}
                          className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                            active
                              ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-fg)]'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {pill.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {logsExpanded && (
                <div className="max-h-48 overflow-y-auto border-t border-[var(--border-subtle)] px-3 py-2 font-mono text-[10px] leading-relaxed">
                  {filteredTail.length === 0 ? (
                    <div className="py-3 text-center text-[var(--text-muted)]">
                      No matching events recorded in this session.
                    </div>
                  ) : (
                    filteredTail.map((entry) => (
                      <div key={entry.id} className="flex items-start gap-2 py-0.5">
                        <span className="shrink-0 text-[var(--text-muted)]">
                          {entry.relativeTime}
                        </span>
                        <span
                          className={`shrink-0 w-12 uppercase ${
                            entry.level === 'error'
                              ? 'text-[var(--accent-danger)] font-semibold'
                              : entry.level === 'warn'
                                ? 'text-[var(--accent-warn)] font-semibold'
                                : entry.level === 'verbose'
                                  ? 'text-[var(--text-muted)]'
                                  : 'text-[var(--accent-solo)]'
                          }`}
                        >
                          {entry.level}
                        </span>
                        <span className="shrink-0 text-[var(--text-secondary)]">
                          [{entry.subsystem}]
                        </span>
                        <span className="min-w-0 break-all text-[var(--text-primary)]">
                          {entry.event}
                          {entry.data ? ` ${JSON.stringify(entry.data)}` : ''}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </section>

          <section className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
            <div>
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Database className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>2. Cache &amp; Storage Management</span>
              </h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                Rebuild derived caches or reload the studio bundle without losing your saved local
                projects and recordings.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={rebuildingCaches}
                onClick={() => void handleRebuildCaches()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${rebuildingCaches ? 'animate-spin' : ''}`} />
                <span>
                  {rebuildingCaches
                    ? 'Rebuilding Caches…'
                    : rebuildDone
                      ? 'Caches Rebuilt ✓'
                      : 'Rebuild Waveform & Audio Caches'}
                </span>
              </button>

              <button
                type="button"
                disabled={reloadingApp}
                onClick={() => void handleReloadAndUpdateCache()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{reloadingApp ? 'Reloading…' : 'Reload App & Update Cache'}</span>
              </button>

              {!confirmResetAll && (
                <button
                  type="button"
                  onClick={() => setConfirmResetAll(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3 text-xs font-medium text-[var(--accent-danger)] transition hover:opacity-90 cursor-pointer"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Reset All Local Storage</span>
                </button>
              )}
            </div>

            {confirmResetAll && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3.5 py-2.5">
                <span className="text-[11px] font-medium text-[var(--accent-danger)]">
                  This permanently deletes all local recordings, timelines, and caches, and re-seeds
                  the demo project.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={resettingAll}
                    onClick={() => void handleConfirmResetAll()}
                    className="rounded-lg bg-[var(--accent-danger)] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-60 cursor-pointer"
                  >
                    {resettingAll ? 'Resetting…' : 'Confirm Reset All'}
                  </button>
                  <button
                    type="button"
                    disabled={resettingAll}
                    onClick={() => setConfirmResetAll(false)}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
