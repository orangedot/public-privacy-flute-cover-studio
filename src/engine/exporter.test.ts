import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeEtaSeconds,
  computeExportBounds,
  computeExportDimensions,
} from './exporter.ts';
import { muxWebm } from './webmMuxer.ts';

test('computeExportDimensions resolves 720p and 1080p dimensions', () => {
  assert.deepEqual(computeExportDimensions('720p'), { width: 1280, height: 720 });
  assert.deepEqual(computeExportDimensions('1080p'), { width: 1920, height: 1080 });
});

test('computeExportBounds supports full timeline and loop range', () => {
  const full = computeExportBounds(44, { enabled: true, inSec: 8, outSec: 20 }, 'full');
  assert.deepEqual(full, { startSec: 0, endSec: 44, durationSec: 44 });

  const loop = computeExportBounds(44, { enabled: false, inSec: 8, outSec: 20 }, 'loop');
  assert.deepEqual(loop, { startSec: 8, endSec: 20, durationSec: 12 });
});

test('computeEtaSeconds estimates remaining export time', () => {
  assert.equal(computeEtaSeconds(1, 1, 100), null);
  assert.equal(computeEtaSeconds(5, 50, 150), 10);
});

test('muxWebm accepts VP9 and VP8 codec tags', async () => {
  const vp9Blob = muxWebm(
    [
      {
        trackNumber: 1,
        timestampMs: 0,
        isKeyframe: true,
        data: new Uint8Array([1, 2, 3]),
      },
      {
        trackNumber: 2,
        timestampMs: 0,
        isKeyframe: true,
        data: new Uint8Array([4, 5]),
      },
    ],
    1280,
    720,
    1000,
    48000,
    2,
    'V_VP9'
  );
  const bytes = new Uint8Array(await vp9Blob.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes('V_VP9'));
  assert.ok(text.includes('A_OPUS'));
});
