import assert from 'node:assert/strict';
import test from 'node:test';
import type { Clip, Track } from '../types/studio.ts';
import {
  clampFadeDurations,
  computeMultiClipMove,
  computeWaveformNormFloor,
  formatVolumeDb,
  reorderTracks,
} from './timelineHelpers.ts';

function makeTrack(id: string, order: number): Track {
  return {
    id,
    name: id,
    performer: id,
    instrument: 'Flute',
    role: 'Layer',
    color: '#C8D7C2',
    volume: 0.85,
    pan: 0,
    muted: false,
    solo: false,
    order,
  };
}

function makeClip(id: string, trackId: string, startTime: number): Clip {
  return {
    id,
    trackId,
    opfsFileName: `${id}.webm`,
    name: id,
    startTime,
    trimStart: 0,
    trimEnd: 4,
    sourceDuration: 4,
  };
}

test('reorderTracks moves track and re-indexes sequential Z-order', () => {
  const tracks = [makeTrack('t1', 0), makeTrack('t2', 1), makeTrack('t3', 2)];
  const reordered = reorderTracks(tracks, 2, 0);
  assert.deepEqual(
    reordered.map((t) => [t.id, t.order]),
    [
      ['t3', 0],
      ['t1', 1],
      ['t2', 2],
    ]
  );
});

test('computeMultiClipMove shifts selected clips across tracks proportionally without going below zero', () => {
  const tracks = [makeTrack('t1', 0), makeTrack('t2', 1), makeTrack('t3', 2)];
  const clips = [
    makeClip('c1', 't1', 2),
    makeClip('c2', 't2', 5),
    makeClip('c3', 't3', 10),
  ];
  const moved = computeMultiClipMove(
    clips,
    new Set(['c1', 'c2']),
    'c1',
    1.5,
    't2',
    tracks
  );
  assert.equal(moved[0].trackId, 't2');
  assert.equal(moved[0].startTime, 3.5);
  assert.equal(moved[1].trackId, 't3');
  assert.equal(moved[1].startTime, 6.5);
  assert.equal(moved[2].trackId, 't3');
  assert.equal(moved[2].startTime, 10);
});

test('clampFadeDurations keeps fadeIn + fadeOut <= clip duration', () => {
  const res = clampFadeDurations(4, 2.5, 2.5, 'in');
  assert.equal(res.fadeIn + res.fadeOut <= 4, true);
  assert.equal(res.fadeIn, 1.5);
  assert.equal(res.fadeOut, 2.5);
});

test('formatVolumeDb and computeWaveformNormFloor format accurately', () => {
  assert.equal(formatVolumeDb(0), '-∞ dB');
  assert.equal(formatVolumeDb(1), '0.0 dB');
  assert.equal(computeWaveformNormFloor(new Float32Array([-0.02, 0.03])), 0.08);
  assert.ok(Math.abs(computeWaveformNormFloor(new Float32Array([-0.4, 0.2])) - 0.4) < 1e-6);
});
