import { useState } from 'react';
import {
  Copy,
  Eye,
  EyeOff,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Clip,
  ClipFraming,
  LayoutMode,
  StageAutomationEvent,
  Track,
} from '../types/studio';
import { clampFadeDurations, formatVolumeDb } from '../utils/timelineHelpers';

interface InspectorProps {
  tracks: Track[];
  selectedClips: Clip[];
  selectedTrack: Track | null;
  selectedStageEvent: StageAutomationEvent | null;
  readOnly?: boolean;
  onClose: () => void;
  onBeginEdit?: () => void;
  onEndEdit?: () => void;
  onUpdateClip: (clip: Clip) => void;
  onUpdateClips: (clips: Clip[]) => void;
  onDeleteClips: (clipIds: string[]) => void;
  onDuplicateClip: (clipId: string) => void;
  onSplitClipAtPlayhead: (clipId: string) => void;
  onUpdateTrack: (track: Track) => void;
  onDuplicateTrack: (trackId: string) => void;
  onDeleteTrack: (trackId: string) => void;
  onUpdateStageEvent: (event: StageAutomationEvent) => void;
  onDeleteStageEvent: (eventId: string) => void;
}

const DEFAULT_FRAMING: ClipFraming = {
  fitMode: 'cover',
  focalX: 0.5,
  focalY: 0.5,
  scale: 1,
  flipX: false,
};

const COLOR_SWATCHES = ['#C8D7C2', '#E4C8BA', '#C5D5E4', '#DFD3B8', '#D3C9DE', '#D8C8D0'];

interface FocalPadProps {
  focalX: number;
  focalY: number;
  disabled?: boolean;
  onBeginEdit?: () => void;
  onEndEdit?: () => void;
  onChange: (focalX: number, focalY: number) => void;
}

function FocalPointPad({
  focalX,
  focalY,
  disabled = false,
  onBeginEdit,
  onEndEdit,
  onChange,
}: FocalPadProps) {
  const [dragging, setDragging] = useState(false);

  const updateFromPointer = (clientX: number, clientY: number, el: HTMLDivElement) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    onChange(Number(nx.toFixed(2)), Number(ny.toFixed(2)));
  };

  return (
    <div
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) {
          return;
        }
        e.preventDefault();
        onBeginEdit?.();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        updateFromPointer(e.clientX, e.clientY, e.currentTarget);
      }}
      onPointerMove={(e) => {
        if (!dragging) {
          return;
        }
        updateFromPointer(e.clientX, e.clientY, e.currentTarget);
      }}
      onPointerUp={(e) => {
        if (!dragging) {
          return;
        }
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        setDragging(false);
        onEndEdit?.();
      }}
      onDoubleClick={() => {
        if (!disabled) {
          onChange(0.5, 0.5);
        }
      }}
      title="Drag focal point (double-click to center)"
      className="relative h-24 w-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-stage)] cursor-crosshair select-none"
    >
      <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-white/15" />
      <div className="pointer-events-none absolute inset-y-0 left-1/2 border-l border-dashed border-white/15" />
      <div
        style={{
          left: `${focalX * 100}%`,
          top: `${focalY * 100}%`,
        }}
        className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[var(--accent-playhead)] shadow"
      />
      <span className="pointer-events-none absolute bottom-1 right-1.5 font-mono text-[10px] text-white/70">
        {Math.round(focalX * 100)}% , {Math.round(focalY * 100)}%
      </span>
    </div>
  );
}

export function Inspector({
  tracks,
  selectedClips,
  selectedTrack,
  selectedStageEvent,
  readOnly = false,
  onClose,
  onBeginEdit,
  onEndEdit,
  onUpdateClip,
  onUpdateClips,
  onDeleteClips,
  onDuplicateClip,
  onSplitClipAtPlayhead,
  onUpdateTrack,
  onDuplicateTrack,
  onDeleteTrack,
  onUpdateStageEvent,
  onDeleteStageEvent,
}: InspectorProps) {
  const singleClip = selectedClips.length === 1 ? selectedClips[0] : null;
  const multiClips = selectedClips.length > 1 ? selectedClips : null;

  return (
    <aside className="flex w-72 shrink-0 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-xs text-[var(--text-secondary)]">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
          <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent-solo)]" />
          <span>Inspector</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Inspector"
          className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 min-h-0 space-y-4 overflow-y-auto p-3">
        {singleClip && (
          <>
            <div className="space-y-2 border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Clip
                </span>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() =>
                    onUpdateClip({ ...singleClip, disabled: !singleClip.disabled })
                  }
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                    singleClip.disabled
                      ? 'border-[var(--accent-warn-border)] bg-[var(--accent-warn-bg)] text-[var(--accent-warn)]'
                      : 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                  }`}
                >
                  {singleClip.disabled ? (
                    <>
                      <EyeOff className="h-3 w-3" />
                      <span>Disabled</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3 w-3" />
                      <span>Active</span>
                    </>
                  )}
                </button>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">Clip Name</span>
                <input
                  type="text"
                  disabled={readOnly}
                  value={singleClip.name}
                  onChange={(e) => onUpdateClip({ ...singleClip, name: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">Assigned Track</span>
                <select
                  disabled={readOnly}
                  value={singleClip.trackId}
                  onChange={(e) => onUpdateClip({ ...singleClip, trackId: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                >
                  {tracks.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {tr.performer} · {tr.instrument}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-2 border-b border-[var(--border-subtle)] pb-3">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Timing &amp; Fades
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-muted)]">Start (s)</span>
                  <input
                    type="number"
                    disabled={readOnly}
                    min={0}
                    step={0.1}
                    value={singleClip.startTime}
                    onChange={(e) =>
                      onUpdateClip({
                        ...singleClip,
                        startTime: Math.max(0, Number(e.target.value)),
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                  />
                </label>
                <div className="space-y-1">
                  <span className="text-[11px] text-[var(--text-muted)]">Duration</span>
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 font-mono text-xs text-[var(--text-primary)] tabular-nums">
                    {Math.max(0.5, singleClip.trimEnd - singleClip.trimStart).toFixed(2)}s
                  </div>
                </div>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-muted)]">Trim In (s)</span>
                  <input
                    type="number"
                    disabled={readOnly}
                    min={0}
                    max={Math.max(0, singleClip.trimEnd - 0.5)}
                    step={0.1}
                    value={singleClip.trimStart}
                    onChange={(e) => {
                      const next = Math.max(
                        0,
                        Math.min(singleClip.trimEnd - 0.5, Number(e.target.value))
                      );
                      onUpdateClip({
                        ...singleClip,
                        trimStart: Number(next.toFixed(2)),
                      });
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-muted)]">Trim Out (s)</span>
                  <input
                    type="number"
                    disabled={readOnly}
                    min={singleClip.trimStart + 0.5}
                    max={singleClip.sourceDuration}
                    step={0.1}
                    value={singleClip.trimEnd}
                    onChange={(e) => {
                      const next = Math.max(
                        singleClip.trimStart + 0.5,
                        Math.min(singleClip.sourceDuration, Number(e.target.value))
                      );
                      onUpdateClip({
                        ...singleClip,
                        trimEnd: Number(next.toFixed(2)),
                      });
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-muted)]">Fade In (s)</span>
                  <input
                    type="number"
                    disabled={readOnly}
                    min={0}
                    step={0.1}
                    value={singleClip.fadeIn ?? 0}
                    onChange={(e) => {
                      const dur = Math.max(0.5, singleClip.trimEnd - singleClip.trimStart);
                      const clamped = clampFadeDurations(
                        dur,
                        Number(e.target.value),
                        singleClip.fadeOut ?? 0,
                        'in'
                      );
                      onUpdateClip({ ...singleClip, fadeIn: clamped.fadeIn });
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-muted)]">Fade Out (s)</span>
                  <input
                    type="number"
                    disabled={readOnly}
                    min={0}
                    step={0.1}
                    value={singleClip.fadeOut ?? 0}
                    onChange={(e) => {
                      const dur = Math.max(0.5, singleClip.trimEnd - singleClip.trimStart);
                      const clamped = clampFadeDurations(
                        dur,
                        singleClip.fadeIn ?? 0,
                        Number(e.target.value),
                        'out'
                      );
                      onUpdateClip({ ...singleClip, fadeOut: clamped.fadeOut });
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                  />
                </label>
              </div>
            </div>

            {(() => {
              const framing = singleClip.framing ?? DEFAULT_FRAMING;
              return (
                <div className="space-y-2.5 border-b border-[var(--border-subtle)] pb-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Video Framing
                    </span>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() =>
                        onUpdateClip({ ...singleClip, framing: { ...DEFAULT_FRAMING } })
                      }
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      <span>Reset</span>
                    </button>
                  </div>

                  <FocalPointPad
                    focalX={framing.focalX}
                    focalY={framing.focalY}
                    disabled={readOnly}
                    onBeginEdit={onBeginEdit}
                    onEndEdit={onEndEdit}
                    onChange={(focalX, focalY) =>
                      onUpdateClip({
                        ...singleClip,
                        framing: { ...framing, focalX, focalY },
                      })
                    }
                  />

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--text-muted)]">Fit Mode</span>
                      <select
                        disabled={readOnly}
                        value={framing.fitMode}
                        onChange={(e) =>
                          onUpdateClip({
                            ...singleClip,
                            framing: {
                              ...framing,
                              fitMode: e.target.value as 'cover' | 'contain',
                            },
                          })
                        }
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                      >
                        <option value="cover">Cover</option>
                        <option value="contain">Contain</option>
                      </select>
                    </label>
                    <label className="flex items-end pb-1.5">
                      <span className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={framing.flipX}
                          onChange={(e) =>
                            onUpdateClip({
                              ...singleClip,
                              framing: { ...framing, flipX: e.target.checked },
                            })
                          }
                        />
                        <span className="text-[11px] text-[var(--text-primary)]">Mirror X</span>
                      </span>
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[var(--text-muted)]">Zoom</span>
                      <span className="font-mono text-[var(--text-primary)]">
                        {framing.scale.toFixed(2)}x
                      </span>
                    </div>
                    <input
                      type="range"
                      disabled={readOnly}
                      min={1}
                      max={3}
                      step={0.05}
                      value={framing.scale}
                      onChange={(e) =>
                        onUpdateClip({
                          ...singleClip,
                          framing: { ...framing, scale: Number(e.target.value) },
                        })
                      }
                      className="w-full cursor-pointer"
                    />
                  </label>
                </div>
              );
            })()}

            {!readOnly && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onSplitClipAtPlayhead(singleClip.id)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Scissors className="h-3 w-3" />
                  <span>Split</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDuplicateClip(singleClip.id)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Copy className="h-3 w-3" />
                  <span>Duplicate</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteClips([singleClip.id])}
                  className="inline-flex items-center justify-center rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] p-1.5 text-[var(--accent-danger)] hover:opacity-85 cursor-pointer"
                  title="Delete clip"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </>
        )}

        {multiClips && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {multiClips.length} Clips Selected
              </span>
            </div>

            <div className="space-y-2 border-b border-[var(--border-subtle)] pb-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">Move Selected to Track</span>
                <select
                  disabled={readOnly}
                  defaultValue=""
                  onChange={(e) => {
                    if (!e.target.value) {
                      return;
                    }
                    const nextTrackId = e.target.value;
                    onUpdateClips(multiClips.map((c) => ({ ...c, trackId: nextTrackId })));
                  }}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="" disabled>
                    Choose target track…
                  </option>
                  {tracks.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {tr.performer} · {tr.instrument}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() =>
                    onUpdateClips(multiClips.map((c) => ({ ...c, disabled: false })))
                  }
                  className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Enable All
                </button>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() =>
                    onUpdateClips(multiClips.map((c) => ({ ...c, disabled: true })))
                  }
                  className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Disable All
                </button>
              </div>
            </div>

            <div className="flex gap-1.5 border-b border-[var(--border-subtle)] pb-3">
              <button
                type="button"
                disabled={readOnly}
                onClick={() =>
                  onUpdateClips(multiClips.map((c) => ({ ...c, fadeIn: 0.5, fadeOut: 0.5 })))
                }
                className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                0.5s Fades
              </button>
              <button
                type="button"
                disabled={readOnly}
                onClick={() =>
                  onUpdateClips(multiClips.map((c) => ({ ...c, fadeIn: 0, fadeOut: 0 })))
                }
                className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Clear Fades
              </button>
            </div>

            {!readOnly && (
              <button
                type="button"
                onClick={() => onDeleteClips(multiClips.map((c) => c.id))}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--accent-danger)] hover:opacity-85 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete {multiClips.length} Clips</span>
              </button>
            )}
          </div>
        )}

        {!singleClip && !multiClips && selectedTrack && (
          <div className="space-y-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Track Inspector
            </div>
            <div className="space-y-2 border-b border-[var(--border-subtle)] pb-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">Performer</span>
                <input
                  type="text"
                  disabled={readOnly}
                  value={selectedTrack.performer}
                  onChange={(e) =>
                    onUpdateTrack({ ...selectedTrack, performer: e.target.value })
                  }
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-muted)]">Instrument</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={selectedTrack.instrument}
                    onChange={(e) =>
                      onUpdateTrack({ ...selectedTrack, instrument: e.target.value })
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-muted)]">Role</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={selectedTrack.role}
                    onChange={(e) =>
                      onUpdateTrack({ ...selectedTrack, role: e.target.value })
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                  />
                </label>
              </div>
              <div className="space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">Stage Slot</span>
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                  {(['collage', 'soloist'] as const).map((role) => (
                    <button
                      key={role}
                      type="button"
                      disabled={readOnly}
                      onClick={() => onUpdateTrack({ ...selectedTrack, stageRole: role })}
                      className={`rounded-md py-1 text-[11px] font-medium capitalize cursor-pointer ${
                        (selectedTrack.stageRole ?? 'collage') === role
                          ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {role === 'soloist' ? 'Solo Stage' : 'Grid Collage'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">Track Color</span>
                <div className="flex items-center gap-1.5">
                  {COLOR_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      disabled={readOnly}
                      onClick={() => onUpdateTrack({ ...selectedTrack, color: swatch })}
                      style={{ backgroundColor: swatch }}
                      className={`h-5 w-5 rounded-full border cursor-pointer ${
                        selectedTrack.color === swatch
                          ? 'border-[var(--text-primary)] ring-1 ring-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)]'
                      }`}
                      aria-label={`Select color ${swatch}`}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-2 border-b border-[var(--border-subtle)] pb-3">
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[var(--text-muted)]">Track Volume</span>
                  <span className="font-mono text-[var(--text-primary)]">
                    {formatVolumeDb(selectedTrack.volume)}
                  </span>
                </div>
                <input
                  type="range"
                  disabled={readOnly}
                  min={0}
                  max={1}
                  step={0.01}
                  value={selectedTrack.volume}
                  onChange={(e) =>
                    onUpdateTrack({ ...selectedTrack, volume: Number(e.target.value) })
                  }
                  className="w-full cursor-pointer"
                />
              </label>
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[var(--text-muted)]">Stereo Pan</span>
                  <span className="font-mono text-[var(--text-primary)]">
                    {Math.abs(selectedTrack.pan) < 0.04
                      ? 'Center'
                      : selectedTrack.pan < 0
                        ? `L ${Math.round(Math.abs(selectedTrack.pan) * 100)}%`
                        : `R ${Math.round(selectedTrack.pan * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  disabled={readOnly}
                  min={-1}
                  max={1}
                  step={0.05}
                  value={selectedTrack.pan}
                  onDoubleClick={() => {
                    if (!readOnly) {
                      onUpdateTrack({ ...selectedTrack, pan: 0 });
                    }
                  }}
                  onChange={(e) =>
                    onUpdateTrack({ ...selectedTrack, pan: Number(e.target.value) })
                  }
                  className="w-full cursor-pointer"
                />
              </label>
            </div>

            {!readOnly && (
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onDuplicateTrack(selectedTrack.id)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Copy className="h-3 w-3" />
                  <span>Duplicate</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteTrack(selectedTrack.id)}
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent-danger)] hover:opacity-85 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Remove</span>
                </button>
              </div>
            )}
          </div>
        )}

        {!singleClip && !multiClips && !selectedTrack && selectedStageEvent && (
          <div className="space-y-3">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--accent-solo)]">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Stage Keyframe</span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">Time (s)</span>
                <input
                  type="number"
                  disabled={readOnly}
                  min={0}
                  step={0.1}
                  value={selectedStageEvent.timeSec}
                  onChange={(e) =>
                    onUpdateStageEvent({
                      ...selectedStageEvent,
                      timeSec: Math.max(0, Number(e.target.value)),
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">Crossfade (s)</span>
                <input
                  type="number"
                  disabled={readOnly}
                  min={0}
                  max={3}
                  step={0.2}
                  value={selectedStageEvent.crossfadeSec}
                  onChange={(e) =>
                    onUpdateStageEvent({
                      ...selectedStageEvent,
                      crossfadeSec: Math.max(0, Math.min(3, Number(e.target.value))),
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--text-muted)]">Stage Layout</span>
              <select
                disabled={readOnly}
                value={selectedStageEvent.layoutMode}
                onChange={(e) =>
                  onUpdateStageEvent({
                    ...selectedStageEvent,
                    layoutMode: e.target.value as LayoutMode,
                  })
                }
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-primary)]"
              >
                <option value="auto">Auto Grid</option>
                <option value="side-by-side">Side-by-Side</option>
                <option value="pip">Picture-in-Picture</option>
                <option value="stage">Stage Collage</option>
              </select>
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[var(--text-muted)]">Collage Displacement</span>
                <span className="font-mono text-[var(--text-primary)]">
                  {Math.round(selectedStageEvent.displacement * 100)}%
                </span>
              </div>
              <input
                type="range"
                disabled={readOnly}
                min={0}
                max={1}
                step={0.02}
                value={selectedStageEvent.displacement}
                onChange={(e) =>
                  onUpdateStageEvent({
                    ...selectedStageEvent,
                    displacement: Number(e.target.value),
                  })
                }
                className="w-full cursor-pointer"
              />
            </label>

            {!readOnly && (
              <button
                type="button"
                onClick={() => onDeleteStageEvent(selectedStageEvent.id)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--accent-danger)] hover:opacity-85 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete Keyframe</span>
              </button>
            )}
          </div>
        )}

        {!singleClip && !multiClips && !selectedTrack && !selectedStageEvent && (
          <div className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-center text-[11px] text-[var(--text-muted)]">
            Select a clip, track header, or stage keyframe to inspect and edit its timing,
            framing, or automation parameters.
          </div>
        )}
      </div>
    </aside>
  );
}
