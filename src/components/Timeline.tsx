import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Flag,
  GripVertical,
  Magnet,
  MoreHorizontal,
  Plus,
  Redo2,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { computeFadeGainAt } from '../engine/audioBufferCache';
import type { StoredWaveform } from '../engine/waveform';
import type { PeerPresence } from '../sync/roomClient';
import type {
  Clip,
  LoopRegion,
  StageAutomationEvent,
  TimelineMarker,
  Track,
} from '../types/studio';
import { readCssVar, type ResolvedTheme } from '../utils/theme';
import { formatShortTime, formatTimecode } from '../utils/time';
import {
  clampFadeDurations,
  computeMultiClipMove,
  computeWaveformNormFloor,
  formatVolumeDb,
} from '../utils/timelineHelpers';

interface TimelineProps {
  tracks: Track[];
  clips: Clip[];
  markers: TimelineMarker[];
  stageAutomation: StageAutomationEvent[];
  loopRegion: LoopRegion;
  waveforms: Map<string, StoredWaveform>;
  resolvedTheme?: ResolvedTheme;
  peers?: PeerPresence[];
  blobTransfers?: Map<string, number>;
  readOnly?: boolean;
  playhead: number;
  totalDuration: number;
  selectedClipIds: string[];
  selectedTrackId?: string | null;
  selectedStageEventId?: string | null;
  pxPerSec?: number;
  snapEnabled?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onBeginEdit?: () => void;
  onEndEdit?: () => void;
  onSelectClips: (clipIds: string[], openInspector?: boolean) => void;
  onSelectTrack?: (trackId: string | null, openInspector?: boolean) => void;
  onSelectStageEvent?: (eventId: string | null, openInspector?: boolean) => void;
  onPxPerSecChange?: (pxPerSec: number) => void;
  onToggleSnap?: () => void;
  onSeek: (timeSec: number) => void;
  onAddEmptyTrack: () => void;
  onDuplicateTrack: (trackId: string) => void;
  onUpdateTrack: (track: Track) => void;
  onDeleteTrack: (trackId: string) => void;
  onReorderTracks: (fromIndex: number, toIndex: number) => void;
  onDuplicateClip: (clipId: string) => void;
  onUpdateClip: (clip: Clip) => void;
  onUpdateClips: (clips: Clip[]) => void;
  onDeleteClip: (clipId: string) => void;
  onCreateTrackWithClips: (clipIds: string[], dtSec: number, anchorClipId: string) => void;
  onSplitClipAtPlayhead: (clipId: string) => void;
  onAddMarker: (timeSec: number) => void;
  onUpdateMarker: (marker: TimelineMarker) => void;
  onDeleteMarker: (markerId: string) => void;
  onUpdateLoopRegion: (region: LoopRegion) => void;
  onAddStageEvent: (timeSec: number) => void;
  onUpdateStageEvent: (event: StageAutomationEvent) => void;
  onDeleteStageEvent: (eventId: string) => void;
}

type ContextMenuState =
  | { kind: 'clip'; x: number; y: number; clipId: string }
  | { kind: 'track'; x: number; y: number; trackId: string }
  | { kind: 'stage'; x: number; y: number; eventId: string };

type HandleDragMode = 'trim-left' | 'trim-right' | 'fade-in' | 'fade-out';

interface HandleDragState {
  kind: 'handle';
  clipId: string;
  mode: HandleDragMode;
  startX: number;
  origStartTime: number;
  origTrimStart: number;
  origTrimEnd: number;
  origFadeIn: number;
  origFadeOut: number;
  sourceDuration: number;
}

interface MarkerDragState {
  kind: 'marker';
  markerId: string;
  startX: number;
  origTime: number;
}

interface LoopHandleDragState {
  kind: 'loop-in' | 'loop-out';
  startX: number;
  origIn: number;
  origOut: number;
}

interface StageDragState {
  kind: 'stage';
  eventId: string;
  startX: number;
  startY: number;
  origTime: number;
  origDisp: number;
}

type AnyDragState =
  | HandleDragState
  | MarkerDragState
  | LoopHandleDragState
  | StageDragState;

interface MoveClipsDrag {
  anchorClipId: string;
  draggedIds: string[];
  origTrackId: string;
  origStartTime: number;
  startX: number;
  startY: number;
  currentDt: number;
  targetTrackId: string;
  dropNewTrack: boolean;
}

interface MarqueeDrag {
  startX: number;
  startY: number;
  currX: number;
  currY: number;
}

interface TrackReorderDrag {
  fromIndex: number;
  toIndex: number;
}

interface WaveformCanvasProps {
  waveform: StoredWaveform | undefined;
  trimStart: number;
  trimEnd: number;
  fadeIn: number;
  fadeOut: number;
  trackVolume: number;
  muted: boolean;
  disabled?: boolean;
  widthPx: number;
  resolvedTheme: ResolvedTheme;
}

const TRACK_ROW_HEIGHT = 96;

function WaveformCanvas({
  waveform,
  trimStart,
  trimEnd,
  fadeIn,
  fadeOut,
  trackVolume,
  muted,
  disabled = false,
  widthPx,
  resolvedTheme,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(16, Math.round(widthPx));
    const h = 40;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!waveform || waveform.peaks.length === 0) {
      return;
    }

    const dur = Math.max(0.1, trimEnd - trimStart);
    const midY = h / 2;
    const normFloor = computeWaveformNormFloor(waveform.peaks);
    const gainScale =
      muted || disabled ? 0.2 : Math.max(0.15, Math.min(1.25, trackVolume)) / normFloor;
    const peaksPerSec = waveform.peaksPerSec;
    const totalBuckets = Math.floor(waveform.peaks.length / 2);

    ctx.fillStyle =
      muted || disabled
        ? readCssVar('--waveform-dim', 'rgba(31, 36, 33, 0.2)')
        : readCssVar('--waveform-fill', 'rgba(31, 36, 33, 0.48)');

    for (let x = 0; x < w; x += 2) {
      const localT = (x / w) * dur;
      const sourceT = trimStart + localT;
      const bucket = Math.max(0, Math.min(totalBuckets - 1, Math.floor(sourceT * peaksPerSec)));
      const minVal = waveform.peaks[bucket * 2] ?? 0;
      const maxVal = waveform.peaks[bucket * 2 + 1] ?? 0;
      const fadeGain = computeFadeGainAt(dur, fadeIn, fadeOut, localT);
      const amp = Math.max(Math.abs(minVal), Math.abs(maxVal)) * gainScale * fadeGain;
      const barH = Math.max(2, Math.min(h - 4, amp * (h - 4)));
      ctx.fillRect(x, midY - barH / 2, 1.5, barH);
    }
  }, [waveform, trimStart, trimEnd, fadeIn, fadeOut, trackVolume, muted, disabled, widthPx, resolvedTheme]);

  if (!waveform) {
    return (
      <div className="pointer-events-none absolute inset-x-2 top-6 bottom-5 flex items-center text-[10px] italic text-[var(--text-muted)] opacity-75">
        Analyzing…
      </div>
    );
  }

  if (waveform.peaks.length === 0) {
    return (
      <div className="pointer-events-none absolute inset-x-2 top-6 bottom-5 flex items-center text-[10px] text-[var(--text-muted)] opacity-60">
        No audio
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-x-1 top-6 bottom-5 h-[calc(100%-2.75rem)] w-[calc(100%-0.5rem)] opacity-90"
    />
  );
}

export function Timeline({
  tracks,
  clips,
  markers,
  stageAutomation,
  loopRegion,
  waveforms,
  resolvedTheme = 'light',
  peers = [],
  blobTransfers,
  readOnly = false,
  playhead,
  totalDuration,
  selectedClipIds,
  selectedTrackId = null,
  selectedStageEventId: controlledStageEventId,
  pxPerSec: controlledPxPerSec,
  snapEnabled: controlledSnapEnabled,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onBeginEdit,
  onEndEdit,
  onSelectClips,
  onSelectTrack,
  onSelectStageEvent,
  onPxPerSecChange,
  onToggleSnap,
  onSeek,
  onAddEmptyTrack,
  onDuplicateTrack,
  onUpdateTrack,
  onDeleteTrack,
  onReorderTracks,
  onDuplicateClip,
  onUpdateClip,
  onUpdateClips,
  onDeleteClip,
  onCreateTrackWithClips,
  onSplitClipAtPlayhead,
  onAddMarker,
  onUpdateMarker,
  onDeleteMarker,
  onUpdateLoopRegion,
  onAddStageEvent,
  onUpdateStageEvent,
  onDeleteStageEvent,
}: TimelineProps) {
  const [internalPxPerSec, setInternalPxPerSec] = useState(22);
  const [internalSnapEnabled, setInternalSnapEnabled] = useState(true);
  const [dragState, setDragState] = useState<AnyDragState | null>(null);
  const [moveDrag, setMoveDrag] = useState<MoveClipsDrag | null>(null);
  const [marqueeDrag, setMarqueeDrag] = useState<MarqueeDrag | null>(null);
  const [trackReorderDrag, setTrackReorderDrag] = useState<TrackReorderDrag | null>(null);
  const [scrubbingRuler, setScrubbingRuler] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [selectedMarkerId, setSelectedMarkerId] = useState<string | null>(null);
  const [internalStageEventId, setInternalStageEventId] = useState<string | null>(null);
  const [dragTooltip, setDragTooltip] = useState<{ x: number; y: number; text: string } | null>(
    null
  );

  const pxPerSec = controlledPxPerSec ?? internalPxPerSec;
  const setPxPerSec = (next: number) => {
    const clamped = Math.max(8, Math.min(80, next));
    if (onPxPerSecChange) {
      onPxPerSecChange(clamped);
    } else {
      setInternalPxPerSec(clamped);
    }
  };

  const snapEnabled = controlledSnapEnabled ?? internalSnapEnabled;
  const toggleSnap = () => {
    if (onToggleSnap) {
      onToggleSnap();
    } else {
      setInternalSnapEnabled((s) => !s);
    }
  };

  const selectedStageEventId =
    controlledStageEventId !== undefined ? controlledStageEventId : internalStageEventId;
  const setSelectedStageEventId = (id: string | null, openInspector?: boolean) => {
    setInternalStageEventId(id);
    onSelectStageEvent?.(id, openInspector);
  };

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const tracksContainerRef = useRef<HTMLDivElement | null>(null);
  const trackHeadersRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const timelineDuration = Math.max(48, Math.ceil(totalDuration + 8));
  const laneWidth = timelineDuration * pxPerSec;

  const primarySelectedClipId = selectedClipIds.length === 1 ? selectedClipIds[0] : null;
  const selectedClip = clips.find((c) => c.id === primarySelectedClipId) ?? null;
  const selectedMarker = markers.find((m) => m.id === selectedMarkerId) ?? null;

  const snapTime = (rawTime: number, ignoreClipIds: Set<string>, bypassSnap = false): number => {
    if (!snapEnabled || bypassSnap) {
      return Math.max(0, rawTime);
    }
    const thresholdSec = 8 / pxPerSec;
    const candidates = [0, playhead, ...markers.map((m) => m.timeSec)];
    for (const c of clips) {
      if (ignoreClipIds.has(c.id)) {
        continue;
      }
      candidates.push(c.startTime);
      candidates.push(c.startTime + (c.trimEnd - c.trimStart));
    }
    for (const candidate of candidates) {
      if (Math.abs(rawTime - candidate) <= thresholdSec) {
        return Math.max(0, candidate);
      }
    }
    return Math.max(0, Math.round(rawTime * 4) / 4);
  };

  useEffect(() => {
    if (!dragState) {
      return;
    }

    const handleMove = (e: PointerEvent | MouseEvent) => {
      const dx = e.clientX - dragState.startX;
      const dt = dx / pxPerSec;

      if (dragState.kind === 'handle') {
        const targetClip = clips.find((c) => c.id === dragState.clipId);
        if (!targetClip) {
          return;
        }
        const clipDur = Math.max(0.5, targetClip.trimEnd - targetClip.trimStart);
        if (dragState.mode === 'trim-left') {
          const maxDelta = dragState.origTrimEnd - dragState.origTrimStart - 0.5;
          const minDelta = -dragState.origTrimStart;
          const clampedDt = Math.max(minDelta, Math.min(maxDelta, dt));
          const nextTrimStart = dragState.origTrimStart + clampedDt;
          const nextStartTime = Math.max(0, dragState.origStartTime + clampedDt);
          const nextDur = Math.max(0.5, dragState.origTrimEnd - nextTrimStart);
          setDragTooltip({
            x: e.clientX,
            y: e.clientY - 28,
            text: `In ${formatTimecode(nextStartTime)} · ${nextDur.toFixed(2)}s`,
          });
          onUpdateClip({
            ...targetClip,
            startTime: Number(nextStartTime.toFixed(2)),
            trimStart: Number(nextTrimStart.toFixed(2)),
          });
        } else if (dragState.mode === 'trim-right') {
          const minEnd = dragState.origTrimStart + 0.5;
          const maxEnd = dragState.sourceDuration;
          const nextTrimEnd = Math.max(minEnd, Math.min(maxEnd, dragState.origTrimEnd + dt));
          const nextDur = Math.max(0.5, nextTrimEnd - dragState.origTrimStart);
          setDragTooltip({
            x: e.clientX,
            y: e.clientY - 28,
            text: `End ${formatTimecode(dragState.origStartTime + nextDur)} · ${nextDur.toFixed(2)}s`,
          });
          onUpdateClip({
            ...targetClip,
            trimEnd: Number(nextTrimEnd.toFixed(2)),
          });
        } else if (dragState.mode === 'fade-in') {
          const clamped = clampFadeDurations(
            clipDur,
            dragState.origFadeIn + dt,
            dragState.origFadeOut,
            'in'
          );
          setDragTooltip({
            x: e.clientX,
            y: e.clientY - 28,
            text: `Fade In ${clamped.fadeIn.toFixed(2)}s`,
          });
          onUpdateClip({ ...targetClip, fadeIn: clamped.fadeIn });
        } else if (dragState.mode === 'fade-out') {
          const clamped = clampFadeDurations(
            clipDur,
            dragState.origFadeIn,
            dragState.origFadeOut - dt,
            'out'
          );
          setDragTooltip({
            x: e.clientX,
            y: e.clientY - 28,
            text: `Fade Out ${clamped.fadeOut.toFixed(2)}s`,
          });
          onUpdateClip({ ...targetClip, fadeOut: clamped.fadeOut });
        }
      } else if (dragState.kind === 'marker') {
        const target = markers.find((m) => m.id === dragState.markerId);
        if (target) {
          onUpdateMarker({
            ...target,
            timeSec: Number(Math.max(0, dragState.origTime + dt).toFixed(2)),
          });
        }
      } else if (dragState.kind === 'loop-in') {
        const nextIn = Math.max(0, Math.min(dragState.origOut - 0.25, dragState.origIn + dt));
        onUpdateLoopRegion({
          ...loopRegion,
          inSec: Number(nextIn.toFixed(2)),
        });
      } else if (dragState.kind === 'loop-out') {
        const nextOut = Math.max(dragState.origIn + 0.25, dragState.origOut + dt);
        onUpdateLoopRegion({
          ...loopRegion,
          outSec: Number(nextOut.toFixed(2)),
        });
      } else if (dragState.kind === 'stage') {
        const target = stageAutomation.find((ev) => ev.id === dragState.eventId);
        if (target) {
          const dy = e.clientY - dragState.startY;
          const nextTime = Math.max(0, dragState.origTime + dt);
          const nextDisp = Math.max(0, Math.min(1, dragState.origDisp - dy / 48));
          onUpdateStageEvent({
            ...target,
            timeSec: Number(nextTime.toFixed(2)),
            displacement: Number(nextDisp.toFixed(2)),
          });
        }
      }
    };

    const handleUp = () => {
      setDragState(null);
      setDragTooltip(null);
      onEndEdit?.();
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  });

  useEffect(() => {
    if (!scrubbingRuler) {
      return;
    }
    const updateFromClientX = (clientX: number) => {
      const el = rulerRef.current;
      if (!el) {
        return;
      }
      const rect = el.getBoundingClientRect();
      const x = Math.max(0, clientX - rect.left);
      onSeek(x / pxPerSec);
    };
    const handleMove = (e: MouseEvent) => updateFromClientX(e.clientX);
    const handleUp = () => setScrubbingRuler(false);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [scrubbingRuler, pxPerSec, onSeek]);

  useEffect(() => {
    if (!contextMenu) {
      setMenuPos(null);
      return;
    }
    const closeMenu = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || !contextMenuRef.current) {
      return;
    }
    const rect = contextMenuRef.current.getBoundingClientRect();
    const pad = 8;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const fitsBelow = contextMenu.y + rect.height <= window.innerHeight - pad;
    const rawTop = fitsBelow ? contextMenu.y : contextMenu.y - rect.height;
    const clampedTop = Math.max(
      pad,
      Math.min(rawTop, Math.max(pad, window.innerHeight - rect.height - pad))
    );
    setMenuPos({
      left: Math.max(pad, Math.min(contextMenu.x, maxLeft)),
      top: clampedTop,
    });
  }, [contextMenu]);

  const jumpMarker = (dir: -1 | 1) => {
    if (markers.length === 0) {
      return;
    }
    const sorted = [...markers].sort((a, b) => a.timeSec - b.timeSec);
    if (dir === 1) {
      const next = sorted.find((m) => m.timeSec > playhead + 0.05) ?? sorted[0];
      onSeek(next.timeSec);
    } else {
      const prevList = sorted.filter((m) => m.timeSec < playhead - 0.05);
      const prev = prevList[prevList.length - 1] ?? sorted[sorted.length - 1];
      onSeek(prev.timeSec);
    }
  };

  const stepSec = pxPerSec >= 34 ? 2 : pxPerSec >= 18 ? 4 : 8;
  const ticks: number[] = [];
  for (let t = 0; t <= timelineDuration; t += stepSec) {
    ticks.push(t);
  }

  const sortedStageEvents = [...stageAutomation].sort((a, b) => a.timeSec - b.timeSec);
  const stageCurvePoints = (() => {
    if (sortedStageEvents.length === 0) {
      return '';
    }
    const pts: string[] = [];
    for (let i = 0; i < sortedStageEvents.length; i += 1) {
      const ev = sortedStageEvents[i];
      const x = ev.timeSec * pxPerSec;
      const y = 44 - ev.displacement * 36;
      if (i === 0 && ev.timeSec > 0) {
        pts.push(`0,${y}`);
      }
      pts.push(`${x},${y}`);
    }
    const last = sortedStageEvents[sortedStageEvents.length - 1];
    pts.push(`${laneWidth},${44 - last.displacement * 36}`);
    return pts.join(' ');
  })();

  const movedPreviewClips = moveDrag
    ? moveDrag.dropNewTrack
      ? []
      : computeMultiClipMove(
          clips,
          new Set(moveDrag.draggedIds),
          moveDrag.anchorClipId,
          moveDrag.currentDt,
          moveDrag.targetTrackId,
          tracks
        ).filter((c) => moveDrag.draggedIds.includes(c.id))
    : [];

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Ensemble Timeline
          </span>
          {selectedClipIds.length > 1 && (
            <span className="rounded-md bg-[var(--accent-solo-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-solo)]">
              {selectedClipIds.length} selected
            </span>
          )}
          <button
            type="button"
            onClick={toggleSnap}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition cursor-pointer ${
              snapEnabled
                ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]'
            }`}
            title="Toggle Grid Snapping (N)"
          >
            <Magnet className="h-3.5 w-3.5" />
            <span>Snap</span>
          </button>
          <button
            type="button"
            onClick={onAddEmptyTrack}
            disabled={readOnly}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Track</span>
          </button>

          <span className="mx-0.5 text-[var(--border-strong)]">|</span>

          <button
            type="button"
            onClick={() => onAddMarker(playhead)}
            disabled={readOnly}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
            title="Add rehearsal marker at playhead (M)"
          >
            <Flag className="h-3 w-3 text-[var(--accent-loop)]" />
            <span>Marker</span>
          </button>
          <button
            type="button"
            onClick={() => jumpMarker(-1)}
            disabled={markers.length === 0}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            title="Previous marker ([)"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => jumpMarker(1)}
            disabled={markers.length === 0}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            title="Next marker (])"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>

          <span className="mx-0.5 text-[var(--border-strong)]">|</span>

          <button
            type="button"
            disabled={readOnly}
            onClick={() =>
              onUpdateLoopRegion({
                ...loopRegion,
                inSec: Number(Math.min(playhead, loopRegion.outSec - 0.5).toFixed(2)),
              })
            }
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 font-mono text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
            title="Set Loop In (I)"
          >
            In
          </button>
          <button
            type="button"
            disabled={readOnly}
            onClick={() =>
              onUpdateLoopRegion({
                ...loopRegion,
                outSec: Number(Math.max(playhead, loopRegion.inSec + 0.5).toFixed(2)),
              })
            }
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 font-mono text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
            title="Set Loop Out (O)"
          >
            Out
          </button>

          <span className="mx-0.5 text-[var(--border-strong)]">|</span>

          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo || readOnly}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
            title="Undo (Cmd/Ctrl+Z)"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo || readOnly}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
            title="Redo (Cmd/Ctrl+Shift+Z)"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          {selectedClip && !readOnly && (
            <>
              <button
                type="button"
                onClick={() => onSelectClips([selectedClip.id], true)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title="Open Inspector (Cmd/Ctrl+I)"
              >
                <SlidersHorizontal className="h-3 w-3" />
                <span>Inspect</span>
              </button>
              <button
                type="button"
                onClick={() => onSplitClipAtPlayhead(selectedClip.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title="Split clip at playhead (S / B)"
              >
                <Scissors className="h-3 w-3" />
                <span>Split</span>
              </button>
              <button
                type="button"
                onClick={() => onDeleteClip(selectedClip.id)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--accent-danger-border)] text-[var(--accent-danger)] hover:bg-[var(--accent-danger-bg)] cursor-pointer"
                title="Delete selected clip (Backspace)"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <span className="mx-0.5 text-[var(--border-strong)]">|</span>
            </>
          )}
          <ZoomOut className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            type="range"
            min={8}
            max={64}
            step={2}
            value={pxPerSec}
            onChange={(e) => setPxPerSec(Number(e.target.value))}
            aria-label="Timeline zoom"
            className="w-24 cursor-pointer"
          />
          <ZoomIn className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        </div>
      </div>

      {selectedMarker && (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] bg-[var(--accent-solo-bg)] px-4 py-1.5 text-xs">
          <span className="font-medium text-[var(--accent-solo)]">Marker</span>
          <input
            type="text"
            value={selectedMarker.label}
            onChange={(e) =>
              onUpdateMarker({ ...selectedMarker, label: e.target.value })
            }
            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 text-xs text-[var(--text-primary)]"
          />
          <input
            type="color"
            value={selectedMarker.color}
            onChange={(e) =>
              onUpdateMarker({ ...selectedMarker, color: e.target.value })
            }
            className="h-6 w-8 cursor-pointer rounded border border-[var(--border-subtle)]"
          />
          <span className="font-mono text-[11px] text-[var(--text-muted)]">
            {formatTimecode(selectedMarker.timeSec)}
          </span>
          <button
            type="button"
            onClick={() => {
              onDeleteMarker(selectedMarker.id);
              setSelectedMarkerId(null);
            }}
            className="rounded border border-[var(--accent-danger-border)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--accent-danger)] hover:bg-[var(--accent-danger-bg)] cursor-pointer"
          >
            Delete Marker
          </button>
          <button
            type="button"
            onClick={() => setSelectedMarkerId(null)}
            className="ml-auto text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            Done
          </button>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.12 : 0.89;
            setPxPerSec(Math.round(pxPerSec * factor));
          }
        }}
        className="flex flex-1 min-h-0 overflow-auto"
      >
        <div
          ref={trackHeadersRef}
          className="sticky left-0 z-30 w-[248px] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
        >
          <div className="sticky top-0 z-10 flex h-12 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[11px] font-medium text-[var(--text-muted)]">
            Performers &amp; Mixer
          </div>

          <div className="flex h-12 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-hover)] px-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                <Sparkles className="h-3 w-3 text-[var(--accent-loop)]" />
                <span className="truncate">Stage &amp; Displacement</span>
              </div>
              <div className="truncate text-[10px] text-[var(--text-muted)]">
                Public Privacy #1 Automation
              </div>
            </div>
            <button
              type="button"
              disabled={readOnly}
              onClick={() => onAddStageEvent(playhead)}
              className="rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] disabled:opacity-50 cursor-pointer"
              title="Add stage automation keyframe at playhead"
            >
              + Key
            </button>
          </div>

          {tracks.map((track, trackIndex) => {
            const isTrackSelected = track.id === selectedTrackId;
            const isReorderTarget =
              trackReorderDrag !== null && trackReorderDrag.toIndex === trackIndex;
            const isReorderSource =
              trackReorderDrag !== null && trackReorderDrag.fromIndex === trackIndex;

            return (
              <div
                key={track.id}
                onClick={() => onSelectTrack?.(track.id)}
                onDoubleClick={() => onSelectTrack?.(track.id, true)}
                onContextMenu={(e) => {
                  if (readOnly) {
                    return;
                  }
                  e.preventDefault();
                  onSelectTrack?.(track.id);
                  setContextMenu({
                    kind: 'track',
                    x: e.clientX,
                    y: e.clientY,
                    trackId: track.id,
                  });
                }}
                className={`relative flex h-24 flex-col justify-between border-b border-[var(--border-subtle)] px-2.5 py-2 transition ${
                  isTrackSelected ? 'bg-[var(--bg-active)]' : ''
                } ${isReorderSource ? 'opacity-65' : ''}`}
              >
                {isReorderTarget && (
                  <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-[var(--accent-playhead)]" />
                )}

                <div className="flex items-start justify-between gap-1">
                  <div className="flex min-w-0 items-center gap-1">
                    {!readOnly && (
                      <button
                        type="button"
                        onPointerDown={(e) => {
                          if (e.button !== 0) {
                            return;
                          }
                          e.stopPropagation();
                          onBeginEdit?.();
                          e.currentTarget.setPointerCapture(e.pointerId);
                          setTrackReorderDrag({ fromIndex: trackIndex, toIndex: trackIndex });
                        }}
                        onPointerMove={(e) => {
                          if (!trackReorderDrag || !tracksContainerRef.current) {
                            return;
                          }
                          const rect = tracksContainerRef.current.getBoundingClientRect();
                          const rawIdx = Math.floor((e.clientY - rect.top) / TRACK_ROW_HEIGHT);
                          const toIndex = Math.max(0, Math.min(tracks.length - 1, rawIdx));
                          if (toIndex !== trackReorderDrag.toIndex) {
                            setTrackReorderDrag({ ...trackReorderDrag, toIndex });
                          }
                        }}
                        onPointerUp={(e) => {
                          if (!trackReorderDrag) {
                            return;
                          }
                          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                            e.currentTarget.releasePointerCapture(e.pointerId);
                          }
                          if (trackReorderDrag.fromIndex !== trackReorderDrag.toIndex) {
                            onReorderTracks(trackReorderDrag.fromIndex, trackReorderDrag.toIndex);
                          }
                          setTrackReorderDrag(null);
                          onEndEdit?.();
                        }}
                        className="mt-0.5 shrink-0 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-grab active:cursor-grabbing"
                        title="Drag to reorder track Z-order"
                        aria-label={`Reorder ${track.performer}`}
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </button>
                    )}

                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: track.color }}
                        />
                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {track.performer}
                        </span>
                      </div>
                      <div className="truncate text-[10px] text-[var(--text-muted)]">
                        {track.instrument} · {track.role}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack({
                          ...track,
                          stageRole: track.stageRole === 'soloist' ? 'collage' : 'soloist',
                        });
                      }}
                      className={`h-6 rounded border px-1.5 text-[10px] font-medium transition cursor-pointer ${
                        track.stageRole === 'soloist'
                          ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]'
                      }`}
                      title="Toggle Collage vs Soloist stage position"
                    >
                      {track.stageRole === 'soloist' ? 'Solo' : 'Grid'}
                    </button>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack({ ...track, muted: !track.muted });
                      }}
                      className={`h-6 w-6 rounded text-[10px] font-semibold transition cursor-pointer ${
                        track.muted
                          ? 'bg-[var(--accent-danger-bg)] text-[var(--accent-danger)] border border-[var(--accent-danger-border)]'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                      title="Mute (Shift+M)"
                    >
                      M
                    </button>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack({ ...track, solo: !track.solo });
                      }}
                      className={`h-6 w-6 rounded text-[10px] font-semibold transition cursor-pointer ${
                        track.solo
                          ? 'bg-[var(--accent-solo-bg)] text-[var(--accent-solo)] border border-[var(--accent-solo-border)]'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                      title="Solo (Shift+S)"
                    >
                      S
                    </button>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          setContextMenu({
                            kind: 'track',
                            x: rect.right,
                            y: rect.bottom + 4,
                            trackId: track.id,
                          });
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        title="Track menu"
                        aria-label="Track actions"
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-col gap-1 text-[10px] text-[var(--text-muted)]">
                  <label
                    className="flex items-center gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="w-6 shrink-0">Vol</span>
                    <input
                      type="range"
                      disabled={readOnly}
                      min={0}
                      max={1}
                      step={0.01}
                      value={track.volume}
                      onChange={(e) =>
                        onUpdateTrack({ ...track, volume: Number(e.target.value) })
                      }
                      aria-label={`${track.performer} volume`}
                      className="flex-1 cursor-pointer"
                    />
                    <span className="w-12 shrink-0 text-right font-mono tabular-nums">
                      {formatVolumeDb(track.volume)}
                    </span>
                  </label>
                  <label
                    className="flex items-center gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="w-6 shrink-0">Pan</span>
                    <div className="relative flex flex-1 items-center">
                      <input
                        type="range"
                        disabled={readOnly}
                        min={-1}
                        max={1}
                        step={0.05}
                        value={track.pan}
                        onDoubleClick={() => {
                          if (!readOnly) {
                            onUpdateTrack({ ...track, pan: 0 });
                          }
                        }}
                        onChange={(e) =>
                          onUpdateTrack({ ...track, pan: Number(e.target.value) })
                        }
                        title="Pan (double-click to center)"
                        aria-label={`${track.performer} pan`}
                        className="w-full cursor-pointer"
                      />
                    </div>
                    <span className="w-12 shrink-0 text-right font-mono tabular-nums">
                      {Math.abs(track.pan) < 0.04
                        ? 'C'
                        : track.pan < 0
                          ? `L${Math.round(Math.abs(track.pan) * 100)}`
                          : `R${Math.round(track.pan * 100)}`}
                    </span>
                  </label>
                </div>
              </div>
            );
          })}

          <div className="flex h-14 items-center px-3 text-[11px] text-[var(--text-muted)]">
            {moveDrag ? 'Drop on bottom lane to create track' : `${tracks.length} tracks`}
          </div>
        </div>

        <div
          className="relative flex-1 bg-[var(--bg-surface)]"
          style={{ minWidth: `${laneWidth}px` }}
        >
          {loopRegion.outSec > loopRegion.inSec && (
            <div
              className="pointer-events-none absolute top-12 bottom-0 z-[5]"
              style={{
                left: `${loopRegion.inSec * pxPerSec}px`,
                width: `${Math.max(4, (loopRegion.outSec - loopRegion.inSec) * pxPerSec)}px`,
                backgroundColor: loopRegion.enabled
                  ? 'color-mix(in srgb, var(--accent-loop-bg) 42%, transparent)'
                  : 'transparent',
                borderLeft: loopRegion.enabled
                  ? '1px dashed var(--accent-loop)'
                  : '1px dashed transparent',
                borderRight: loopRegion.enabled
                  ? '1px dashed var(--accent-loop)'
                  : '1px dashed transparent',
              }}
            />
          )}

          <div
            ref={rulerRef}
            onMouseDown={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onSeek(Math.max(0, (e.clientX - rect.left) / pxPerSec));
              setScrubbingRuler(true);
            }}
            className="sticky top-0 z-20 relative h-12 cursor-pointer border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] select-none"
            style={{ width: `${laneWidth}px` }}
          >
            {loopRegion.outSec > loopRegion.inSec && (
              <div
                className="absolute top-0 bottom-0"
                style={{
                  left: `${loopRegion.inSec * pxPerSec}px`,
                  width: `${Math.max(4, (loopRegion.outSec - loopRegion.inSec) * pxPerSec)}px`,
                  backgroundColor: loopRegion.enabled
                    ? 'var(--accent-loop-bg)'
                    : 'rgba(128, 128, 128, 0.12)',
                }}
              >
                <div
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onBeginEdit?.();
                    setDragState({
                      kind: 'loop-in',
                      startX: e.clientX,
                      origIn: loopRegion.inSec,
                      origOut: loopRegion.outSec,
                    });
                  }}
                  className="absolute top-0 bottom-0 left-0 w-2 cursor-ew-resize bg-[var(--accent-loop)]/65"
                  title="Drag Loop In"
                />
                <div
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onBeginEdit?.();
                    setDragState({
                      kind: 'loop-out',
                      startX: e.clientX,
                      origIn: loopRegion.inSec,
                      origOut: loopRegion.outSec,
                    });
                  }}
                  className="absolute top-0 right-0 bottom-0 w-2 cursor-ew-resize bg-[var(--accent-loop)]/65"
                  title="Drag Loop Out"
                />
              </div>
            )}

            {ticks.map((t) => (
              <div
                key={t}
                className="absolute top-0 h-6 border-l border-[var(--border-subtle)] pl-1 text-[10px] font-mono text-[var(--text-muted)]"
                style={{ left: `${t * pxPerSec}px` }}
              >
                {formatShortTime(t)}
              </div>
            ))}

            <div className="pointer-events-none absolute inset-x-0 top-6 bottom-0 border-t border-[var(--border-subtle)]">
              {markers.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onBeginEdit?.();
                    setSelectedMarkerId(m.id);
                    onSeek(m.timeSec);
                    setDragState({
                      kind: 'marker',
                      markerId: m.id,
                      startX: e.clientX,
                      origTime: m.timeSec,
                    });
                  }}
                  style={{
                    left: `${m.timeSec * pxPerSec}px`,
                    backgroundColor: m.color,
                  }}
                  className="pointer-events-auto absolute top-0.5 -ml-1 flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold text-[#1F2421] shadow-xs cursor-grab active:cursor-grabbing"
                  title={`${m.label} (${formatTimecode(m.timeSec)})`}
                >
                  <span>{m.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div
            className="relative h-12 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            style={{ width: `${laneWidth}px` }}
            onDoubleClick={(e) => {
              if (!readOnly) {
                const rect = e.currentTarget.getBoundingClientRect();
                onAddStageEvent(Math.max(0, (e.clientX - rect.left) / pxPerSec));
              }
            }}
          >
            {stageCurvePoints && (
              <svg
                width={laneWidth}
                height={48}
                className="pointer-events-none absolute inset-0"
              >
                <polyline
                  fill="none"
                  stroke="var(--accent-loop)"
                  strokeWidth={2}
                  points={stageCurvePoints}
                />
              </svg>
            )}
            {sortedStageEvents.map((ev) => {
              const topPx = 44 - ev.displacement * 36;
              const isSelected = ev.id === selectedStageEventId;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onBeginEdit?.();
                    setSelectedStageEventId(ev.id);
                    if (!readOnly) {
                      setDragState({
                        kind: 'stage',
                        eventId: ev.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origTime: ev.timeSec,
                        origDisp: ev.displacement,
                      });
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setSelectedStageEventId(ev.id, true);
                  }}
                  onContextMenu={(e) => {
                    if (readOnly) {
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedStageEventId(ev.id);
                    setContextMenu({
                      kind: 'stage',
                      x: e.clientX,
                      y: e.clientY,
                      eventId: ev.id,
                    });
                  }}
                  style={{
                    left: `${ev.timeSec * pxPerSec}px`,
                    top: `${topPx}px`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border px-1.5 py-0.5 text-[9px] font-semibold shadow-xs cursor-grab active:cursor-grabbing ${
                    isSelected
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-primary-fg)]'
                      : 'border-[var(--accent-loop)] bg-[var(--bg-panel)] text-[var(--accent-solo)]'
                  }`}
                  title={`${ev.layoutMode} · ${Math.round(ev.displacement * 100)}% displacement`}
                >
                  {ev.layoutMode === 'stage'
                    ? 'Stage'
                    : ev.layoutMode === 'pip'
                      ? 'PiP'
                      : ev.layoutMode === 'side-by-side'
                        ? 'Side'
                        : 'Grid'}
                </button>
              );
            })}
          </div>

          <div
            ref={tracksContainerRef}
            onPointerDown={(e) => {
              if (e.button !== 0 || readOnly) {
                return;
              }
              if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.trackLane) {
                return;
              }
              const rect = tracksContainerRef.current?.getBoundingClientRect();
              if (!rect) {
                return;
              }
              const x = e.clientX - rect.left;
              const y = e.clientY - rect.top;
              e.currentTarget.setPointerCapture(e.pointerId);
              setMarqueeDrag({ startX: x, startY: y, currX: x, currY: y });
            }}
            onPointerMove={(e) => {
              if (!marqueeDrag || !tracksContainerRef.current) {
                return;
              }
              const rect = tracksContainerRef.current.getBoundingClientRect();
              const currX = Math.max(0, Math.min(laneWidth, e.clientX - rect.left));
              const currY = Math.max(0, Math.min(tracks.length * TRACK_ROW_HEIGHT, e.clientY - rect.top));
              setMarqueeDrag({ ...marqueeDrag, currX, currY });

              const minX = Math.min(marqueeDrag.startX, currX);
              const maxX = Math.max(marqueeDrag.startX, currX);
              const minY = Math.min(marqueeDrag.startY, currY);
              const maxY = Math.max(marqueeDrag.startY, currY);

              if (maxX - minX > 4 || maxY - minY > 4) {
                const hits: string[] = [];
                tracks.forEach((tr, rowIdx) => {
                  const rowTop = rowIdx * TRACK_ROW_HEIGHT + 12;
                  const rowBottom = rowIdx * TRACK_ROW_HEIGHT + TRACK_ROW_HEIGHT - 12;
                  if (rowBottom < minY || rowTop > maxY) {
                    return;
                  }
                  for (const clip of clips) {
                    if (clip.trackId !== tr.id) {
                      continue;
                    }
                    const dur = Math.max(0.5, clip.trimEnd - clip.trimStart);
                    const cLeft = clip.startTime * pxPerSec;
                    const cRight = cLeft + Math.max(24, dur * pxPerSec);
                    if (cRight >= minX && cLeft <= maxX) {
                      hits.push(clip.id);
                    }
                  }
                });
                onSelectClips(hits);
              }
            }}
            onPointerUp={(e) => {
              if (!marqueeDrag) {
                return;
              }
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
              const dx = Math.abs(marqueeDrag.currX - marqueeDrag.startX);
              const dy = Math.abs(marqueeDrag.currY - marqueeDrag.startY);
              if (dx <= 4 && dy <= 4) {
                onSelectClips([]);
              }
              setMarqueeDrag(null);
            }}
            className="relative"
            style={{ width: `${laneWidth}px` }}
          >
            {tracks.map((track) => {
              const trackClips = clips.filter((c) => c.trackId === track.id);
              const isDropHighlight =
                moveDrag !== null && !moveDrag.dropNewTrack && moveDrag.targetTrackId === track.id;

              return (
                <div
                  key={track.id}
                  data-track-lane="true"
                  className={`relative h-24 border-b border-[var(--border-subtle)] transition-colors ${
                    isDropHighlight ? 'bg-[var(--accent-solo-bg)]/50' : ''
                  }`}
                >
                  {trackClips.map((clip) => {
                    const duration = Math.max(0.5, clip.trimEnd - clip.trimStart);
                    const leftPx = clip.startTime * pxPerSec;
                    const widthPx = Math.max(24, duration * pxPerSec);
                    const isSelected = selectedClipIds.includes(clip.id);
                    const isBeingMoved =
                      moveDrag !== null && moveDrag.draggedIds.includes(clip.id);
                    const remoteSelector = peers.find((p) => p.selectedClipId === clip.id);
                    const transferRatio = clip.contentHash
                      ? blobTransfers?.get(clip.contentHash.toLowerCase())
                      : undefined;
                    const clipTint =
                      resolvedTheme === 'dark'
                        ? `color-mix(in srgb, ${track.color} 26%, var(--bg-elevated))`
                        : `color-mix(in srgb, ${track.color} 78%, var(--bg-panel))`;
                    const waveform =
                      waveforms.get(clip.opfsFileName) ??
                      (clip.contentHash ? waveforms.get(clip.contentHash) : undefined);

                    return (
                      <div
                        key={clip.id}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (readOnly) {
                            return;
                          }
                          if (!selectedClipIds.includes(clip.id)) {
                            onSelectClips([clip.id]);
                          }
                          setContextMenu({
                            kind: 'clip',
                            x: e.clientX,
                            y: e.clientY,
                            clipId: clip.id,
                          });
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          onSelectClips([clip.id], true);
                        }}
                        onPointerDown={(e) => {
                          if (e.button !== 0 || readOnly) {
                            return;
                          }
                          e.stopPropagation();
                          const multiModifier = e.shiftKey || e.metaKey || e.ctrlKey;
                          let nextSelection: string[];
                          if (multiModifier) {
                            nextSelection = selectedClipIds.includes(clip.id)
                              ? selectedClipIds.filter((id) => id !== clip.id)
                              : [...selectedClipIds, clip.id];
                          } else {
                            nextSelection = selectedClipIds.includes(clip.id)
                              ? selectedClipIds
                              : [clip.id];
                          }
                          onSelectClips(nextSelection);
                          const draggedIds =
                            nextSelection.includes(clip.id) && nextSelection.length > 0
                              ? nextSelection
                              : [clip.id];

                          onBeginEdit?.();
                          e.currentTarget.setPointerCapture(e.pointerId);
                          setMoveDrag({
                            anchorClipId: clip.id,
                            draggedIds,
                            origTrackId: clip.trackId,
                            origStartTime: clip.startTime,
                            startX: e.clientX,
                            startY: e.clientY,
                            currentDt: 0,
                            targetTrackId: clip.trackId,
                            dropNewTrack: false,
                          });
                        }}
                        onPointerMove={(e) => {
                          if (!moveDrag || moveDrag.anchorClipId !== clip.id) {
                            return;
                          }
                          const dx = e.clientX - moveDrag.startX;
                          const rawStart = moveDrag.origStartTime + dx / pxPerSec;
                          const snappedStart = snapTime(
                            rawStart,
                            new Set(moveDrag.draggedIds),
                            e.altKey
                          );
                          const dt = snappedStart - moveDrag.origStartTime;

                          let targetTrackId = moveDrag.origTrackId;
                          let dropNewTrack = false;
                          const lanesRect = tracksContainerRef.current?.getBoundingClientRect();
                          if (lanesRect && tracks.length > 0) {
                            const localY = e.clientY - lanesRect.top;
                            if (localY >= tracks.length * TRACK_ROW_HEIGHT) {
                              dropNewTrack = true;
                            } else {
                              const idx = Math.max(
                                0,
                                Math.min(tracks.length - 1, Math.floor(localY / TRACK_ROW_HEIGHT))
                              );
                              targetTrackId = tracks[idx].id;
                            }
                          }

                          setDragTooltip({
                            x: e.clientX,
                            y: e.clientY - 28,
                            text: dropNewTrack
                              ? `New Track · ${formatTimecode(snappedStart)}`
                              : `${tracks.find((t) => t.id === targetTrackId)?.performer ?? ''} · ${formatTimecode(snappedStart)}`,
                          });

                          setMoveDrag({
                            ...moveDrag,
                            currentDt: dt,
                            targetTrackId,
                            dropNewTrack,
                          });
                        }}
                        onPointerUp={(e) => {
                          if (!moveDrag || moveDrag.anchorClipId !== clip.id) {
                            return;
                          }
                          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                            e.currentTarget.releasePointerCapture(e.pointerId);
                          }
                          const moved =
                            Math.abs(moveDrag.currentDt) > 0.001 ||
                            moveDrag.targetTrackId !== moveDrag.origTrackId ||
                            moveDrag.dropNewTrack;
                          if (moved) {
                            if (moveDrag.dropNewTrack) {
                              onCreateTrackWithClips(
                                moveDrag.draggedIds,
                                moveDrag.currentDt,
                                moveDrag.anchorClipId
                              );
                            } else {
                              const nextClips = computeMultiClipMove(
                                clips,
                                new Set(moveDrag.draggedIds),
                                moveDrag.anchorClipId,
                                moveDrag.currentDt,
                                moveDrag.targetTrackId,
                                tracks
                              );
                              onUpdateClips(nextClips.filter((c) => moveDrag.draggedIds.includes(c.id)));
                            }
                          }
                          setMoveDrag(null);
                          setDragTooltip(null);
                          onEndEdit?.();
                        }}
                        style={{
                          left: `${leftPx}px`,
                          width: `${widthPx}px`,
                          backgroundColor: clipTint,
                          borderLeft: `3px solid ${track.color}`,
                          ...(remoteSelector && !isSelected
                            ? { boxShadow: `0 0 0 2px ${remoteSelector.color}` }
                            : {}),
                        }}
                        className={`group absolute top-3 bottom-3 flex cursor-grab active:cursor-grabbing flex-col justify-between overflow-hidden rounded-lg px-3 py-2 text-[var(--clip-text)] transition-shadow select-none ${
                          isSelected
                            ? 'ring-2 ring-[var(--clip-selected-ring)] shadow-sm'
                            : 'border border-[var(--clip-border)] hover:border-[var(--border-strong)]'
                        } ${clip.disabled ? 'opacity-45 border-dashed' : ''} ${
                          isBeingMoved ? 'opacity-35' : ''
                        }`}
                      >
                        {transferRatio !== undefined && (
                          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/50 text-[10px] font-semibold text-white">
                            Syncing {Math.round(transferRatio * 100)}%
                          </div>
                        )}
                        {remoteSelector && (
                          <span
                            style={{ backgroundColor: remoteSelector.color }}
                            className="pointer-events-none absolute top-1 right-1 z-20 rounded px-1 text-[9px] font-semibold text-white"
                          >
                            {remoteSelector.name}
                          </span>
                        )}
                        <WaveformCanvas
                          waveform={waveform}
                          trimStart={clip.trimStart}
                          trimEnd={clip.trimEnd}
                          fadeIn={clip.fadeIn ?? 0}
                          fadeOut={clip.fadeOut ?? 0}
                          trackVolume={track.volume}
                          muted={track.muted}
                          disabled={clip.disabled}
                          widthPx={widthPx}
                          resolvedTheme={resolvedTheme}
                        />

                        {!readOnly && (
                          <div
                            onPointerDown={(e) => {
                              if (e.button !== 0) {
                                return;
                              }
                              e.stopPropagation();
                              onBeginEdit?.();
                              onSelectClips([clip.id]);
                              setDragState({
                                kind: 'handle',
                                clipId: clip.id,
                                mode: 'trim-left',
                                startX: e.clientX,
                                origStartTime: clip.startTime,
                                origTrimStart: clip.trimStart,
                                origTrimEnd: clip.trimEnd,
                                origFadeIn: clip.fadeIn ?? 0,
                                origFadeOut: clip.fadeOut ?? 0,
                                sourceDuration: clip.sourceDuration,
                              });
                            }}
                            className="absolute top-0 bottom-0 left-0 z-20 w-1.5 cursor-ew-resize bg-black/20 opacity-0 transition group-hover:opacity-100 hover:bg-[var(--accent-playhead)]"
                            title="Trim start"
                          />
                        )}

                        {!readOnly && (
                          <button
                            type="button"
                            onPointerDown={(e) => {
                              if (e.button !== 0) {
                                return;
                              }
                              e.stopPropagation();
                              onBeginEdit?.();
                              onSelectClips([clip.id]);
                              setDragState({
                                kind: 'handle',
                                clipId: clip.id,
                                mode: 'fade-in',
                                startX: e.clientX,
                                origStartTime: clip.startTime,
                                origTrimStart: clip.trimStart,
                                origTrimEnd: clip.trimEnd,
                                origFadeIn: clip.fadeIn ?? 0,
                                origFadeOut: clip.fadeOut ?? 0,
                                sourceDuration: clip.sourceDuration,
                              });
                            }}
                            style={{
                              left: `${Math.max(4, Math.min(widthPx - 14, (clip.fadeIn ?? 0) * pxPerSec))}px`,
                            }}
                            className="absolute top-0.5 z-20 h-2.5 w-2.5 -translate-x-1/2 rounded-full border border-[var(--bg-panel)] bg-[var(--accent-primary)] opacity-0 transition group-hover:opacity-90 cursor-ew-resize"
                            title={`Drag Fade In (${(clip.fadeIn ?? 0).toFixed(2)}s)`}
                            aria-label="Drag fade in"
                          />
                        )}

                        {!readOnly && (
                          <button
                            type="button"
                            onPointerDown={(e) => {
                              if (e.button !== 0) {
                                return;
                              }
                              e.stopPropagation();
                              onBeginEdit?.();
                              onSelectClips([clip.id]);
                              setDragState({
                                kind: 'handle',
                                clipId: clip.id,
                                mode: 'fade-out',
                                startX: e.clientX,
                                origStartTime: clip.startTime,
                                origTrimStart: clip.trimStart,
                                origTrimEnd: clip.trimEnd,
                                origFadeIn: clip.fadeIn ?? 0,
                                origFadeOut: clip.fadeOut ?? 0,
                                sourceDuration: clip.sourceDuration,
                              });
                            }}
                            style={{
                              right: `${Math.max(4, Math.min(widthPx - 14, (clip.fadeOut ?? 0) * pxPerSec))}px`,
                            }}
                            className="absolute top-0.5 z-20 h-2.5 w-2.5 translate-x-1/2 rounded-full border border-[var(--bg-panel)] bg-[var(--accent-primary)] opacity-0 transition group-hover:opacity-90 cursor-ew-resize"
                            title={`Drag Fade Out (${(clip.fadeOut ?? 0).toFixed(2)}s)`}
                            aria-label="Drag fade out"
                          />
                        )}

                        <div className="relative z-10 flex items-center justify-between gap-1">
                          <span className="truncate text-xs font-semibold">{clip.name}</span>
                          {clip.disabled && (
                            <span className="shrink-0 rounded bg-black/25 px-1 text-[9px] font-medium">
                              Disabled
                            </span>
                          )}
                        </div>
                        <div className="relative z-10 flex items-center justify-between font-mono text-[10px] text-[var(--text-secondary)]">
                          <span>{formatTimecode(clip.startTime)}</span>
                          <span>{duration.toFixed(1)}s</span>
                        </div>

                        {(clip.fadeIn ?? 0) > 0 && (
                          <div
                            className="pointer-events-none absolute top-0 bottom-0 left-0 bg-[var(--waveform-dim)]"
                            style={{
                              width: `${Math.min(widthPx, (clip.fadeIn ?? 0) * pxPerSec)}px`,
                              clipPath: 'polygon(0 0, 100% 0, 0 100%)',
                            }}
                          />
                        )}
                        {(clip.fadeOut ?? 0) > 0 && (
                          <div
                            className="pointer-events-none absolute top-0 right-0 bottom-0 bg-[var(--waveform-dim)]"
                            style={{
                              width: `${Math.min(widthPx, (clip.fadeOut ?? 0) * pxPerSec)}px`,
                              clipPath: 'polygon(0 0, 100% 0, 100% 100%)',
                            }}
                          />
                        )}

                        {!readOnly && (
                          <div
                            onPointerDown={(e) => {
                              if (e.button !== 0) {
                                return;
                              }
                              e.stopPropagation();
                              onBeginEdit?.();
                              onSelectClips([clip.id]);
                              setDragState({
                                kind: 'handle',
                                clipId: clip.id,
                                mode: 'trim-right',
                                startX: e.clientX,
                                origStartTime: clip.startTime,
                                origTrimStart: clip.trimStart,
                                origTrimEnd: clip.trimEnd,
                                origFadeIn: clip.fadeIn ?? 0,
                                origFadeOut: clip.fadeOut ?? 0,
                                sourceDuration: clip.sourceDuration,
                              });
                            }}
                            className="absolute top-0 right-0 bottom-0 z-20 w-1.5 cursor-ew-resize bg-black/20 opacity-0 transition group-hover:opacity-100 hover:bg-[var(--accent-playhead)]"
                            title="Trim end"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {moveDrag &&
              !moveDrag.dropNewTrack &&
              movedPreviewClips.map((ghost) => {
                const trackIdx = tracks.findIndex((t) => t.id === ghost.trackId);
                if (trackIdx < 0) {
                  return null;
                }
                const dur = Math.max(0.5, ghost.trimEnd - ghost.trimStart);
                return (
                  <div
                    key={`ghost-${ghost.id}`}
                    style={{
                      left: `${ghost.startTime * pxPerSec}px`,
                      top: `${trackIdx * TRACK_ROW_HEIGHT + 12}px`,
                      width: `${Math.max(24, dur * pxPerSec)}px`,
                      height: `${TRACK_ROW_HEIGHT - 24}px`,
                    }}
                    className="pointer-events-none absolute z-30 rounded-lg border-2 border-dashed border-[var(--accent-playhead)] bg-[var(--accent-solo-bg)]/50 px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)]"
                  >
                    <div className="truncate">{ghost.name}</div>
                  </div>
                );
              })}

            {marqueeDrag && (
              <div
                style={{
                  left: `${Math.min(marqueeDrag.startX, marqueeDrag.currX)}px`,
                  top: `${Math.min(marqueeDrag.startY, marqueeDrag.currY)}px`,
                  width: `${Math.abs(marqueeDrag.currX - marqueeDrag.startX)}px`,
                  height: `${Math.abs(marqueeDrag.currY - marqueeDrag.startY)}px`,
                }}
                className="pointer-events-none absolute z-30 rounded border border-[var(--accent-playhead)] bg-[var(--accent-solo-bg)]/35"
              />
            )}

            <div
              className={`flex h-14 items-center border-b border-dashed border-[var(--border-subtle)] px-4 text-xs transition ${
                moveDrag?.dropNewTrack
                  ? 'bg-[var(--accent-solo-bg)] font-medium text-[var(--accent-solo)] border-[var(--accent-solo-border)]'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              {moveDrag ? '+ Drop clip to create new track' : ''}
            </div>
          </div>

          {peers.map((peer) => (
            <div
              key={peer.clientId}
              className="pointer-events-none absolute top-0 bottom-0 z-10 w-px"
              style={{
                left: `${peer.playhead * pxPerSec}px`,
                backgroundColor: peer.color,
              }}
            >
              <div
                className="-ml-1 rounded px-1 text-[9px] font-semibold text-white whitespace-nowrap"
                style={{ backgroundColor: peer.color }}
              >
                {peer.name}
              </div>
            </div>
          ))}

          <div
            className="pointer-events-none absolute top-0 bottom-0 z-30 w-[1.5px] bg-[var(--accent-playhead)]"
            style={{ left: `${playhead * pxPerSec}px` }}
          >
            <div className="-ml-1.5 h-3 w-3 rounded-b-sm bg-[var(--accent-playhead)]" />
          </div>
        </div>
      </div>

      {dragTooltip && (
        <div
          style={{ left: dragTooltip.x + 12, top: dragTooltip.y }}
          className="pointer-events-none fixed z-50 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)] shadow-md"
        >
          {dragTooltip.text}
        </div>
      )}

      {contextMenu && (
        <div
          ref={contextMenuRef}
          style={{
            left: menuPos?.left ?? contextMenu.x,
            top: menuPos?.top ?? contextMenu.y,
            visibility: menuPos ? 'visible' : 'hidden',
          }}
          className="fixed z-50 max-h-[calc(100vh-16px)] w-48 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] py-1 text-xs shadow-xl"
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.kind === 'stage' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setSelectedStageEventId(contextMenu.eventId, true);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Inspect Keyframe</span>
              </button>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  onDeleteStageEvent(contextMenu.eventId);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--accent-danger)] hover:bg-[var(--accent-danger-bg)] cursor-pointer"
              >
                <span>Delete Keyframe</span>
              </button>
            </>
          ) : contextMenu.kind === 'clip' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  onDuplicateClip(contextMenu.clipId);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Duplicate Clip</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSplitClipAtPlayhead(contextMenu.clipId);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Split at Playhead</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = clips.find((c) => c.id === contextMenu.clipId);
                  if (target) {
                    onUpdateClip({ ...target, disabled: !target.disabled });
                  }
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>
                  {clips.find((c) => c.id === contextMenu.clipId)?.disabled
                    ? 'Enable Clip'
                    : 'Disable Clip'}
                </span>
                {clips.find((c) => c.id === contextMenu.clipId)?.disabled ? (
                  <Eye className="h-3.5 w-3.5" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" />
                )}
              </button>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  const target = clips.find((c) => c.id === contextMenu.clipId);
                  if (target) {
                    onUpdateClip({ ...target, fadeIn: 1 });
                  }
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Fade In (1.0s)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = clips.find((c) => c.id === contextMenu.clipId);
                  if (target) {
                    onUpdateClip({ ...target, fadeOut: 1 });
                  }
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Fade Out (1.0s)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = clips.find((c) => c.id === contextMenu.clipId);
                  if (target) {
                    onUpdateClip({ ...target, fadeIn: 0, fadeOut: 0 });
                  }
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Clear Fades</span>
              </button>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  onDeleteClip(contextMenu.clipId);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--accent-danger)] hover:bg-[var(--accent-danger-bg)] cursor-pointer"
              >
                <span>Delete Clip</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  onSelectTrack?.(contextMenu.trackId, true);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Inspect Track</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onDuplicateTrack(contextMenu.trackId);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Duplicate Track</span>
                <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onAddEmptyTrack();
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Add Empty Track</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = tracks.find((t) => t.id === contextMenu.trackId);
                  if (target) {
                    onUpdateTrack({
                      ...target,
                      stageRole: target.stageRole === 'soloist' ? 'collage' : 'soloist',
                    });
                  }
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Toggle Grid / Solo</span>
              </button>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  onDeleteTrack(contextMenu.trackId);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[var(--accent-danger)] hover:bg-[var(--accent-danger-bg)] cursor-pointer"
              >
                <span>Delete Track</span>
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
