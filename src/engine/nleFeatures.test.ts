import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateStageAutomation } from './compositor.ts';
import { LocalHistoryManager } from './history.ts';
import { extractPeakEnvelopeFromChannels } from './waveform.ts';

test('evaluateStageAutomation interpolates displacement and crossfades layouts', () => {
  const events = [
    { id: 'e1', timeSec: 0, layoutMode: 'auto' as const, crossfadeSec: 0, displacement: 0.1 },
    { id: 'e2', timeSec: 10, layoutMode: 'stage' as const, crossfadeSec: 2, displacement: 0.9 },
  ];

  const at5 = evaluateStageAutomation(events, 'auto', 5);
  assert.equal(at5.layoutMode, 'auto');
  assert.equal(at5.transitionProgress, 1);
  assert.ok(Math.abs(at5.displacement - 0.5) < 1e-6);

  const at11 = evaluateStageAutomation(events, 'auto', 11);
  assert.equal(at11.layoutMode, 'stage');
  assert.equal(at11.previousLayoutMode, 'auto');
  assert.ok(Math.abs(at11.transitionProgress - 0.5) < 1e-6);
  assert.ok(Math.abs(at11.displacement - 0.9) < 1e-6);
});

test('extractPeakEnvelopeFromChannels downsamples at 100 peaks/sec', () => {
  const sampleRate = 1000;
  const ch = new Float32Array(1000);
  for (let i = 0; i < 1000; i += 1) {
    ch[i] = i < 500 ? 0.5 : -0.75;
  }
  const peaks = extractPeakEnvelopeFromChannels([ch], sampleRate, 100);
  assert.equal(peaks.length, 200);
  assert.ok(Math.abs(peaks[1] - 0.5) < 1e-5);
  assert.ok(Math.abs(peaks[150] - -0.75) < 1e-5);
});

test('LocalHistoryManager supports undo and redo stacks', () => {
  const hist = new LocalHistoryManager<number>();
  hist.record(1);
  hist.record(2);
  assert.equal(hist.canUndo(), true);
  assert.equal(hist.canRedo(), false);

  const u1 = hist.undo(3);
  assert.equal(u1, 2);
  assert.equal(hist.canRedo(), true);

  const r1 = hist.redo(2);
  assert.equal(r1, 3);
});
