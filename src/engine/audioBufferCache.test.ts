import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LruByteCache,
  buildEqualPowerEnvelopeCurve,
  computeClipScheduleWindow,
  computeFadeGainAt,
  computeProportionalPlaybackRate,
  parseWavHeader,
} from './audioBufferCache.ts';

test('computeClipScheduleWindow handles active, upcoming, and finished clips', () => {
  const upcoming = computeClipScheduleWindow(10, 2, 14, 4, 100, 20);
  assert.ok(upcoming);
  assert.equal(upcoming.when, 106);
  assert.equal(upcoming.offset, 2);
  assert.equal(upcoming.duration, 12);
  assert.equal(upcoming.elapsedInClip, 0);

  const midClip = computeClipScheduleWindow(10, 2, 14, 15, 100, 20);
  assert.ok(midClip);
  assert.equal(midClip.when, 100);
  assert.equal(midClip.offset, 7);
  assert.equal(midClip.duration, 7);
  assert.equal(midClip.elapsedInClip, 5);

  const finished = computeClipScheduleWindow(0, 0, 5, 5, 100, 20);
  assert.equal(finished, null);
});

test('computeFadeGainAt and buildEqualPowerEnvelopeCurve compute equal-power fades', () => {
  assert.equal(computeFadeGainAt(10, 2, 2, 0), 0);
  assert.ok(Math.abs(computeFadeGainAt(10, 2, 2, 1) - Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(computeFadeGainAt(10, 2, 2, 5) - 1) < 1e-6);
  assert.ok(Math.abs(computeFadeGainAt(10, 2, 2, 9) - Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(computeFadeGainAt(10, 2, 2, 10)) < 1e-6);

  const curve = buildEqualPowerEnvelopeCurve(10, 2, 2, 1, 9, 11);
  assert.equal(curve.length, 11);
  assert.ok(Math.abs(curve[0] - Math.SQRT1_2) < 1e-6);
  assert.ok(curve[curve.length - 1] < 1e-6);
});

test('computeProportionalPlaybackRate matches drift thresholds', () => {
  assert.deepEqual(computeProportionalPlaybackRate(0.01), {
    action: 'steady',
    playbackRate: 1.0,
  });
  assert.deepEqual(computeProportionalPlaybackRate(-0.014), {
    action: 'steady',
    playbackRate: 1.0,
  });

  const steerUp = computeProportionalPlaybackRate(0.02);
  assert.equal(steerUp.action, 'steer');
  assert.ok(Math.abs(steerUp.playbackRate - 1.03) < 1e-6);

  const steerSmall = computeProportionalPlaybackRate(-0.015);
  assert.equal(steerSmall.action, 'steer');
  assert.ok(Math.abs(steerSmall.playbackRate - 0.97) < 1e-6);

  assert.deepEqual(computeProportionalPlaybackRate(0.25), {
    action: 'seek',
    playbackRate: 1.0,
  });
  assert.deepEqual(computeProportionalPlaybackRate(-0.8), {
    action: 'seek',
    playbackRate: 1.0,
  });
});

test('LruByteCache evicts least-recently-used unpinned entries when budget exceeded', () => {
  const cache = new LruByteCache<string>(100);
  cache.set('a', 'A', 40);
  cache.set('b', 'B', 40);
  cache.pin('a');
  cache.get('a');
  cache.set('c', 'C', 40);

  assert.equal(cache.has('a'), true);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('c'), true);
  assert.equal(cache.getTotalBytes(), 80);
});

test('parseWavHeader extracts PCM format and data offset', () => {
  const buf = new ArrayBuffer(44);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 36 + 96000, true);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 96000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, 96000, true);

  const info = parseWavHeader(bytes);
  assert.ok(info);
  assert.equal(info.audioFormat, 1);
  assert.equal(info.channels, 1);
  assert.equal(info.sampleRate, 48000);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.dataOffset, 44);
  assert.equal(info.durationSec, 1);
});
