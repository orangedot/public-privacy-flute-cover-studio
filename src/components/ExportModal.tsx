import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, Film, X } from 'lucide-react';
import {
  EXPORT_BITRATE_MAP,
  computeExportBounds,
  computeExportDimensions,
  exportTimelineOffline,
  probeWebCodecsSupport,
  type ExportBitratePreset,
  type ExportCapabilityResult,
  type ExportContainer,
  type ExportFps,
  type ExportOptions,
  type ExportProgressInfo,
  type ExportResolution,
  type ExportScope,
} from '../engine/exporter';
import type { StudioEngine } from '../engine/studioEngine';
import type { StudioState } from '../types/studio';
import { formatTimecode } from '../utils/time';

interface ExportModalProps {
  state: StudioState;
  totalDuration: number;
  engine: StudioEngine | null;
  canvas: HTMLCanvasElement | null;
  onClose: () => void;
}

export function ExportModal({
  state,
  totalDuration,
  engine,
  canvas,
  onClose,
}: ExportModalProps) {
  const [options, setOptions] = useState<ExportOptions>({
    container: 'mp4',
    resolution: '1080p',
    fps: 30,
    bitratePreset: 'high',
    scope: 'full',
  });
  const [capability, setCapability] = useState<ExportCapabilityResult | null>(null);
  const [progress, setProgress] = useState<ExportProgressInfo | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    const { width, height } = computeExportDimensions(options.resolution);
    const bitrate = EXPORT_BITRATE_MAP[options.bitratePreset];
    void probeWebCodecsSupport(
      options.container,
      width,
      height,
      options.fps,
      bitrate
    ).then((res) => {
      if (active) {
        setCapability(res);
      }
    });
    return () => {
      active = false;
    };
  }, [options]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const bounds = computeExportBounds(
    totalDuration,
    state.project.loopRegion,
    options.scope
  );
  const hasValidLoop =
    Boolean(state.project.loopRegion) &&
    (state.project.loopRegion?.outSec ?? 0) > (state.project.loopRegion?.inSec ?? 0) + 0.25;

  const handleStartExport = async () => {
    setError(null);
    setDoneMessage(null);
    engine?.pause();
    const controller = new AbortController();
    abortRef.current = controller;
    setExporting(true);

    try {
      const result = await exportTimelineOffline({
        tracks: state.tracks,
        clips: state.clips,
        layoutMode: state.project.layoutMode,
        stageAutomation: state.stageAutomation ?? [],
        masterVolume: state.project.masterVolume,
        totalDuration,
        loopRegion: state.project.loopRegion,
        options,
        signal: controller.signal,
        onProgress: (info) => setProgress(info),
        fallbackRealtime:
          engine && canvas
            ? {
                canvas,
                audioStream: engine.getExportAudioStream(),
                seekTo: (t) => engine.seek(t),
                startPlayback: () => void engine.play(),
                stopPlayback: () => engine.pause(),
              }
            : undefined,
      });

      const slug = state.project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${slug || 'flute-chain-mix'}.${result.filenameExtension}`;
      link.click();
      URL.revokeObjectURL(url);

      setDoneMessage(
        result.usedFallback
          ? `Exported .${result.filenameExtension} via MediaRecorder fallback.`
          : `Exported deterministic .${result.filenameExtension} via WebCodecs.`
      );
    } catch (err) {
      if (controller.signal.aborted) {
        setError('Export cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Export failed.');
      }
    } finally {
      abortRef.current = null;
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 backdrop-blur-xs">
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-[var(--accent-loop)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Export Mixdown (Offline WebCodecs)
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5 text-xs">
          <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2">
            <span className="text-[var(--text-secondary)]">Encoder Pipeline</span>
            {capability?.supported ? (
              <span className="rounded bg-[var(--accent-solo-bg)] px-2 py-0.5 font-medium text-[var(--accent-solo)]">
                WebCodecs Offline ({capability.videoCodec} + {capability.audioCodec})
              </span>
            ) : (
              <span className="rounded bg-[var(--accent-warn-bg)] px-2 py-0.5 font-medium text-[var(--accent-warn)]">
                MediaRecorder Real-Time Fallback
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[var(--text-muted)]">Container</span>
              <select
                disabled={exporting}
                value={options.container}
                onChange={(e) =>
                  setOptions((o) => ({
                    ...o,
                    container: e.target.value as ExportContainer,
                  }))
                }
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[var(--text-primary)]"
              >
                <option value="mp4">MP4 (H.264 + AAC · QuickTime / FCP)</option>
                <option value="webm">WebM (VP9/VP8 + Opus)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[var(--text-muted)]">Resolution</span>
              <select
                disabled={exporting}
                value={options.resolution}
                onChange={(e) =>
                  setOptions((o) => ({
                    ...o,
                    resolution: e.target.value as ExportResolution,
                  }))
                }
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[var(--text-primary)]"
              >
                <option value="1080p">1080p (1920×1080)</option>
                <option value="720p">720p (1280×720)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[var(--text-muted)]">Frame Rate</span>
              <select
                disabled={exporting}
                value={options.fps}
                onChange={(e) =>
                  setOptions((o) => ({
                    ...o,
                    fps: Number(e.target.value) as ExportFps,
                  }))
                }
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[var(--text-primary)]"
              >
                <option value={24}>24 fps (Cinema)</option>
                <option value={25}>25 fps (PAL)</option>
                <option value={30}>30 fps (Standard)</option>
                <option value={60}>60 fps (High Motion)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[var(--text-muted)]">Video Bitrate</span>
              <select
                disabled={exporting}
                value={options.bitratePreset}
                onChange={(e) =>
                  setOptions((o) => ({
                    ...o,
                    bitratePreset: e.target.value as ExportBitratePreset,
                  }))
                }
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[var(--text-primary)]"
              >
                <option value="standard">Standard (4 Mbps)</option>
                <option value="high">High (8 Mbps)</option>
                <option value="master">Master (14 Mbps)</option>
              </select>
            </label>
          </div>

          <div className="space-y-1.5">
            <span className="text-[var(--text-muted)]">Export Scope</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={exporting}
                onClick={() => setOptions((o) => ({ ...o, scope: 'full' as ExportScope }))}
                className={`rounded-lg border px-3 py-2 text-left transition cursor-pointer ${
                  options.scope === 'full'
                    ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]'
                }`}
              >
                <div className="font-medium">Full Timeline</div>
                <div className="font-mono text-[10px]">
                  00:00.0 → {formatTimecode(totalDuration)}
                </div>
              </button>

              <button
                type="button"
                disabled={exporting || !hasValidLoop}
                onClick={() => setOptions((o) => ({ ...o, scope: 'loop' as ExportScope }))}
                className={`rounded-lg border px-3 py-2 text-left transition cursor-pointer disabled:opacity-45 ${
                  options.scope === 'loop'
                    ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]'
                }`}
              >
                <div className="font-medium">Loop Range</div>
                <div className="font-mono text-[10px]">
                  {hasValidLoop
                    ? `${formatTimecode(state.project.loopRegion?.inSec ?? 0)} → ${formatTimecode(state.project.loopRegion?.outSec ?? 0)}`
                    : 'Set In/Out on timeline'}
                </div>
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
            Output duration: {bounds.durationSec.toFixed(2)}s ·{' '}
            {Math.ceil(bounds.durationSec * options.fps)} frames @ {options.fps} fps
          </div>

          {progress && (
            <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-[var(--text-primary)]">
                  {progress.stage === 'audio'
                    ? 'Mixing 48 kHz Offline Audio…'
                    : progress.stage === 'video'
                      ? `Rendering Frame ${progress.currentFrame} / ${progress.totalFrames}`
                      : progress.stage === 'muxing'
                        ? 'Finalizing Container…'
                        : 'Recording Real-Time Fallback…'}
                </span>
                <span className="font-mono text-[var(--text-muted)]">
                  {Math.round(progress.ratio * 100)}%
                  {progress.etaSeconds !== null ? ` · ETA ${progress.etaSeconds}s` : ''}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                <div
                  className="h-full rounded-full bg-[var(--accent-loop)] transition-all duration-150"
                  style={{ width: `${Math.max(3, Math.round(progress.ratio * 100))}%` }}
                />
              </div>
            </div>
          )}

          {doneMessage && (
            <div className="flex items-center gap-2 rounded-lg border border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] px-3 py-2 text-[var(--accent-solo)]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{doneMessage}</span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3 py-2 text-[var(--accent-danger)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          {exporting ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="rounded-lg border border-[var(--accent-danger-border)] bg-[var(--bg-panel)] px-4 py-2 text-xs font-medium text-[var(--accent-danger)] hover:bg-[var(--accent-danger-bg)] cursor-pointer"
            >
              Cancel Export
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void handleStartExport()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Start Offline Export</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
