import type { Clip, Track } from '../types/studio.ts';

export function reorderTracks(tracks: Track[], fromIndex: number, toIndex: number): Track[] {
  if (
    fromIndex < 0 ||
    fromIndex >= tracks.length ||
    toIndex < 0 ||
    toIndex >= tracks.length ||
    fromIndex === toIndex
  ) {
    return tracks.map((t, idx) => ({ ...t, order: idx }));
  }
  const next = [...tracks];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next.map((track, idx) => ({ ...track, order: idx }));
}

export function formatVolumeDb(volume: number): string {
  if (volume <= 0.001) {
    return '-∞ dB';
  }
  const db = 20 * Math.log10(Math.min(1, volume));
  const rounded = Math.abs(db) < 0.05 ? 0 : db;
  return `${rounded.toFixed(1)} dB`;
}

export function clampFadeDurations(
  clipDuration: number,
  fadeIn: number,
  fadeOut: number,
  activeHandle: 'in' | 'out'
): { fadeIn: number; fadeOut: number } {
  const safeDur = Math.max(0.1, clipDuration);
  const clampedIn = Math.max(0, Math.min(safeDur, Number(fadeIn.toFixed(2))));
  const clampedOut = Math.max(0, Math.min(safeDur, Number(fadeOut.toFixed(2))));
  if (clampedIn + clampedOut <= safeDur) {
    return { fadeIn: clampedIn, fadeOut: clampedOut };
  }
  if (activeHandle === 'in') {
    return {
      fadeIn: Number(Math.max(0, safeDur - clampedOut).toFixed(2)),
      fadeOut: clampedOut,
    };
  }
  return {
    fadeIn: clampedIn,
    fadeOut: Number(Math.max(0, safeDur - clampedIn).toFixed(2)),
  };
}

export function computeMultiClipMove(
  clips: Clip[],
  selectedIds: Set<string>,
  anchorClipId: string,
  dtSec: number,
  targetTrackId: string,
  orderedTracks: Track[]
): Clip[] {
  const anchor = clips.find((c) => c.id === anchorClipId);
  if (!anchor) {
    return clips;
  }
  const origTrackIndex = orderedTracks.findIndex((t) => t.id === anchor.trackId);
  const targetTrackIndex = orderedTracks.findIndex((t) => t.id === targetTrackId);
  const trackDelta =
    origTrackIndex >= 0 && targetTrackIndex >= 0 ? targetTrackIndex - origTrackIndex : 0;

  let minAllowedDt = dtSec;
  for (const clip of clips) {
    if (selectedIds.has(clip.id) && clip.startTime + minAllowedDt < 0) {
      minAllowedDt = -clip.startTime;
    }
  }

  return clips.map((clip) => {
    if (!selectedIds.has(clip.id)) {
      return clip;
    }
    const startIdx = orderedTracks.findIndex((t) => t.id === clip.trackId);
    const nextIdx =
      startIdx >= 0 && orderedTracks.length > 0
        ? Math.max(0, Math.min(orderedTracks.length - 1, startIdx + trackDelta))
        : 0;
    const nextTrackId = orderedTracks[nextIdx]?.id ?? clip.trackId;
    return {
      ...clip,
      trackId: nextTrackId,
      startTime: Number(Math.max(0, clip.startTime + minAllowedDt).toFixed(2)),
    };
  });
}

export function computeWaveformNormFloor(peaks: Float32Array): number {
  let maxPeak = 0;
  for (let i = 0; i < peaks.length; i += 1) {
    const abs = Math.abs(peaks[i]);
    if (abs > maxPeak) {
      maxPeak = abs;
    }
  }
  return Math.max(0.08, Math.min(1, maxPeak));
}
