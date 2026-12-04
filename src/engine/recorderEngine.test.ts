import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeBeatDurationSec,
  computeLatencyCompensatedTiming,
  dbToGain,
  encodeWavPcm,
  findLoopbackDelayMs,
  gainToDbfs,
  generateCalibrationChirp,
  parseTimeSignature,
} from './recorderEngine.ts';
import { parseWavHeader } from './audioBufferCache.ts';

test('dbToGain and gainToDbfs convert accurately', () => {
  assert.ok(Math.abs(dbToGain(0) - 1) < 1e-6);
  assert.ok(Math.abs(dbToGain(-6) - 0.501187) < 1e-4);
  assert.ok(Math.abs(dbToGain(24) - 15.8489) < 1e-3);
  assert.equal(gainToDbfs(0), -60);
  assert.ok(Math.abs(gainToDbfs(1) - 0) < 1e-6);
});

test('encodeWavPcm writes valid 16-bit and 24-bit WAV headers', async () => {
  const mono = new Float32Array([0, 0.5, -0.5, 0.25]);
  const wav16 = encodeWavPcm([mono], 48000, 16);
  const bytes16 = new Uint8Array(await wav16.arrayBuffer());
  const info16 = parseWavHeader(bytes16);
  assert.ok(info16);
  assert.equal(info16.bitsPerSample, 16);
  assert.equal(info16.channels, 1);
  assert.equal(info16.sampleRate, 48000);
  assert.equal(info16.dataSize, 8);

  const stereoL = new Float32Array([0.5, -0.5]);
  const stereoR = new Float32Array([-0.25, 0.25]);
  const wav24 = encodeWavPcm([stereoL, stereoR], 44100, 24);
  const bytes24 = new Uint8Array(await wav24.arrayBuffer());
  const info24 = parseWavHeader(bytes24);
  assert.ok(info24);
  assert.equal(info24.bitsPerSample, 24);
  assert.equal(info24.channels, 2);
  assert.equal(info24.sampleRate, 44100);
  assert.equal(info24.dataSize, 12);
});

test('findLoopbackDelayMs recovers exact synthetic round-trip delay', () => {
  const sampleRate = 48000;
  const chirp = generateCalibrationChirp(sampleRate, 0.06);
  const delaySamples = Math.round(0.087 * sampleRate);
  const recorded = new Float32Array(delaySamples + chirp.length + 2000);
  for (let i = 0; i < chirp.length; i += 1) {
    recorded[delaySamples + i] = chirp[i] * 0.6;
  }

  const res = findLoopbackDelayMs(chirp, recorded, sampleRate, 300);
  assert.equal(res.delayMs, 87);
  assert.ok(res.confidence > 0.95);
});

test('computeLatencyCompensatedTiming shifts startTime or applies trimStart at 00:00', () => {
  const later = computeLatencyCompensatedTiming(10, 0.01, 0.02, 50);
  assert.ok(Math.abs(later.startTime - 9.92) < 1e-4);
  assert.equal(later.trimStart, 0);

  const atZero = computeLatencyCompensatedTiming(0, 0.01, 0.02, 50);
  assert.equal(atZero.startTime, 0);
  assert.ok(Math.abs(atZero.trimStart - 0.08) < 1e-4);
});

test('parseTimeSignature and computeBeatDurationSec compute meter timing', () => {
  assert.deepEqual(parseTimeSignature('5/4'), { beatsPerBar: 5, beatUnit: 4 });
  assert.deepEqual(parseTimeSignature('6/8'), { beatsPerBar: 6, beatUnit: 8 });
  assert.ok(Math.abs(computeBeatDurationSec(120, '4/4') - 0.5) < 1e-6);
  assert.ok(Math.abs(computeBeatDurationSec(120, '6/8') - 0.25) < 1e-6);
});
