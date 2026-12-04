import { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Volume2,
} from 'lucide-react';
import type { LayoutMode, LoopRegion } from '../types/studio';
import { formatTimecode } from '../utils/time';

interface TransportBarProps {
  isPlaying: boolean;
  playhead: number;
  totalDuration: number;
  layoutMode: LayoutMode;
  effectiveLayoutMode?: LayoutMode;
  loopRegion?: LoopRegion;
  masterVolume: number;
  isFullscreen?: boolean;
  showScrubber?: boolean;
  readOnly?: boolean;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (timeSec: number) => void;
  onLayoutChange: (mode: LayoutMode) => void;
  onMasterVolumeChange: (volume: number) => void;
  onToggleLoop?: () => void;
  onToggleFullscreen?: () => void;
  className?: string;
}

interface MonitorProps {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  containerRef?: React.RefObject<HTMLDivElement | null>;
  isPlaying: boolean;
  playhead: number;
  totalDuration: number;
  layoutMode: LayoutMode;
  effectiveLayoutMode?: LayoutMode;
  displacement?: number;
  loopRegion?: LoopRegion;
  masterVolume: number;
  activeCount: number;
  isStageMode?: boolean;
  isFullscreen?: boolean;
  readOnly?: boolean;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (timeSec: number) => void;
  onLayoutChange: (mode: LayoutMode) => void;
  onMasterVolumeChange: (volume: number) => void;
  onToggleLoop?: () => void;
  onToggleFullscreen?: () => void;
}

const LAYOUT_OPTIONS: { id: LayoutMode; label: string }[] = [
  { id: 'auto', label: 'Auto Grid' },
  { id: 'side-by-side', label: 'Side-by-Side' },
  { id: 'pip', label: 'Picture-in-Picture' },
  { id: 'stage', label: 'Stage Collage' },
];

export function TransportBar({
  isPlaying,
  playhead,
  totalDuration,
  layoutMode,
  effectiveLayoutMode,
  loopRegion,
  masterVolume,
  isFullscreen = false,
  showScrubber = false,
  readOnly = false,
  onTogglePlay,
  onStop,
  onSeek,
  onLayoutChange,
  onMasterVolumeChange,
  onToggleLoop,
  onToggleFullscreen,
  className = '',
}: TransportBarProps) {
  const [editingTime, setEditingTime] = useState(false);
  const [timeInput, setTimeInput] = useState('');
  const displayLayout = effectiveLayoutMode ?? layoutMode;

  const commitTimeJump = () => {
    setEditingTime(false);
    const trimmed = timeInput.trim();
    if (!trimmed) {
      return;
    }
    let nextSec = Number.NaN;
    if (trimmed.includes(':')) {
      const parts = trimmed.split(':').map((p) => Number(p));
      if (parts.every((n) => Number.isFinite(n))) {
        if (parts.length === 2) {
          nextSec = parts[0] * 60 + parts[1];
        } else if (parts.length === 3) {
          nextSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
        }
      }
    } else {
      nextSec = Number(trimmed);
    }
    if (Number.isFinite(nextSec)) {
      onSeek(Math.max(0, Math.min(totalDuration, nextSec)));
    }
  };

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${className}`}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onTogglePlay}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] transition hover:opacity-90 cursor-pointer"
          title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
        >
          {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
        </button>

        <button
          type="button"
          onClick={onStop}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] cursor-pointer"
          title="Return to 00:00 (Home)"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>

        {onToggleLoop && (
          <button
            type="button"
            onClick={onToggleLoop}
            disabled={readOnly}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer disabled:opacity-60 ${
              loopRegion?.enabled
                ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
            title="Toggle Loop Region (L)"
          >
            <Repeat className="h-3.5 w-3.5" />
            <span>Loop</span>
            {loopRegion && (
              <span className="hidden lg:inline font-mono text-[10px] opacity-80 tabular-nums">
                {formatTimecode(loopRegion.inSec)}–{formatTimecode(loopRegion.outSec)}
              </span>
            )}
          </button>
        )}

        <div className="ml-1.5 flex items-center font-mono text-xs text-[var(--text-primary)] tabular-nums">
          {editingTime ? (
            <input
              type="text"
              autoFocus
              value={timeInput}
              onChange={(e) => setTimeInput(e.target.value)}
              onBlur={commitTimeJump}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitTimeJump();
                } else if (e.key === 'Escape') {
                  setEditingTime(false);
                }
              }}
              aria-label="Jump to time"
              className="w-20 rounded border border-[var(--border-focus)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-xs text-[var(--text-primary)]"
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setTimeInput(playhead.toFixed(2));
                setEditingTime(true);
              }}
              title="Click to enter exact seek time"
              className="rounded px-1 py-0.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {formatTimecode(playhead)}
            </button>
          )}
          <span className="mx-1 text-[var(--text-muted)]">/</span>
          <span className="text-[var(--text-muted)]">{formatTimecode(totalDuration)}</span>
        </div>
      </div>

      {showScrubber && (
        <div className="flex min-w-[160px] flex-1 items-center px-2">
          <input
            type="range"
            min={0}
            max={Math.max(1, totalDuration)}
            step={0.05}
            value={Math.min(playhead, totalDuration)}
            onChange={(e) => onSeek(Number(e.target.value))}
            aria-label="Scrub playhead"
            className="w-full cursor-pointer"
          />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex flex-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
          {LAYOUT_OPTIONS.map((opt) => {
            const active = displayLayout === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={readOnly}
                onClick={() => onLayoutChange(opt.id)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition cursor-pointer disabled:cursor-default ${
                  active
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="hidden sm:flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1">
          <Volume2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={masterVolume}
            onChange={(e) => onMasterVolumeChange(Number(e.target.value))}
            aria-label="Master volume"
            className="w-16 cursor-pointer"
          />
        </div>

        {onToggleFullscreen && (
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] cursor-pointer"
            title="Toggle Fullscreen"
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" />
                <span>Exit</span>
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5" />
                <span>Fullscreen</span>
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}

export function Monitor({
  canvasRef,
  containerRef: externalContainerRef,
  isPlaying,
  playhead,
  totalDuration,
  layoutMode,
  effectiveLayoutMode,
  displacement,
  loopRegion,
  masterVolume,
  activeCount,
  isStageMode = false,
  isFullscreen: controlledFullscreen,
  readOnly = false,
  onTogglePlay,
  onStop,
  onSeek,
  onLayoutChange,
  onMasterVolumeChange,
  onToggleLoop,
  onToggleFullscreen: externalToggleFullscreen,
}: MonitorProps) {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const targetRef = externalContainerRef ?? internalRef;
  const [internalFullscreen, setInternalFullscreen] = useState(false);

  useEffect(() => {
    const handleFsChange = () => {
      setInternalFullscreen(document.fullscreenElement === targetRef.current);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, [targetRef]);

  const isFullscreen = controlledFullscreen ?? internalFullscreen;

  const handleFullscreen = async () => {
    if (externalToggleFullscreen) {
      externalToggleFullscreen();
      return;
    }
    const el = targetRef.current;
    if (!el) {
      return;
    }
    if (document.fullscreenElement === el) {
      await document.exitFullscreen();
    } else {
      await el.requestFullscreen();
    }
  };

  const displayLayout = effectiveLayoutMode ?? layoutMode;
  const showInlineTransport = isStageMode || isFullscreen;

  return (
    <section
      ref={targetRef}
      className={`flex h-full w-full min-h-0 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${
        isFullscreen ? 'h-screen w-screen justify-between bg-[var(--bg-stage)] p-4 border-none rounded-none' : ''
      }`}
    >
      <div
        className={`relative flex flex-1 min-h-0 w-full items-center justify-center overflow-hidden bg-[var(--bg-stage)] p-2 ${
          isFullscreen ? 'rounded-lg' : ''
        }`}
      >
        <canvas
          ref={canvasRef}
          width={1280}
          height={720}
          className="aspect-video h-full max-h-full w-auto max-w-full object-contain"
        />
        <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2">
          <div className="rounded-lg bg-[#0D0E11]/80 px-2.5 py-1 text-xs font-medium text-[#F6F5F1] backdrop-blur-xs">
            {activeCount === 0
              ? 'Standby'
              : `${activeCount} ${activeCount === 1 ? 'performer' : 'performers'} active`}
          </div>
          {displayLayout === 'stage' && displacement !== undefined && (
            <div className="rounded-lg bg-[#0D0E11]/80 px-2.5 py-1 font-mono text-[11px] text-[#DCE5D5] backdrop-blur-xs">
              Displacement {Math.round(displacement * 100)}%
            </div>
          )}
        </div>
      </div>

      {showInlineTransport && (
        <TransportBar
          isPlaying={isPlaying}
          playhead={playhead}
          totalDuration={totalDuration}
          layoutMode={layoutMode}
          effectiveLayoutMode={effectiveLayoutMode}
          loopRegion={loopRegion}
          masterVolume={masterVolume}
          isFullscreen={isFullscreen}
          showScrubber
          readOnly={readOnly}
          onTogglePlay={onTogglePlay}
          onStop={onStop}
          onSeek={onSeek}
          onLayoutChange={onLayoutChange}
          onMasterVolumeChange={onMasterVolumeChange}
          onToggleLoop={onToggleLoop}
          onToggleFullscreen={() => void handleFullscreen()}
          className={
            isFullscreen
              ? 'mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)]'
              : 'border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]'
          }
        />
      )}
    </section>
  );
}
