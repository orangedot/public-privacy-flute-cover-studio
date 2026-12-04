import assert from 'node:assert/strict';
import test from 'node:test';
import type { StudioState } from '../types/studio.ts';
import { exportFcpxml, toFcpRationalTime } from './fcpxmlExporter.ts';
import { parseFcpxml } from './fcpxmlParser.ts';

test('toFcpRationalTime formats clean rational FCPXML timestamps', () => {
  assert.equal(toFcpRationalTime(0), '0s');
  assert.equal(toFcpRationalTime(2), '2s');
  assert.equal(toFcpRationalTime(0.5), '1/2s');
  assert.equal(toFcpRationalTime(1.25), '5/4s');
});

test('exportFcpxml round-trips cleanly through parseFcpxml', () => {
  const studioState: StudioState = {
    project: {
      id: 'default',
      title: 'Public Privacy #1 Roundtrip',
      layoutMode: 'stage',
      masterVolume: 0.9,
      seeded: true,
      updatedAt: 1000,
    },
    tracks: [
      {
        id: 't-solo',
        name: 'Soloist',
        performer: 'Aria',
        instrument: 'Concert Flute',
        role: 'Solo',
        stageRole: 'soloist',
        color: '#C8D7C2',
        volume: 0.9,
        pan: 0,
        muted: false,
        solo: false,
        order: 0,
      },
      {
        id: 't-grid',
        name: 'Cover Grid 1',
        performer: 'Marcus',
        instrument: 'Alto Flute',
        role: 'YouTube Cover',
        stageRole: 'collage',
        color: '#E4C8BA',
        volume: 0.7,
        pan: -0.35,
        muted: false,
        solo: false,
        order: 1,
      },
    ],
    clips: [
      {
        id: 'c-solo',
        trackId: 't-solo',
        opfsFileName: 'aria-solo.mp4',
        name: 'Aria Solo',
        startTime: 2,
        trimStart: 4,
        trimEnd: 24,
        sourceDuration: 30,
        fadeIn: 1,
        fadeOut: 1.5,
      },
      {
        id: 'c-grid',
        trackId: 't-grid',
        opfsFileName: 'marcus-cover.webm',
        name: 'Marcus Cover',
        startTime: 8,
        trimStart: 1,
        trimEnd: 13,
        sourceDuration: 24,
      },
      {
        id: 'c-grid-early',
        trackId: 't-grid',
        opfsFileName: 'marcus-cover.webm',
        name: 'Marcus Intro',
        startTime: 0.5,
        trimStart: 0,
        trimEnd: 2,
        sourceDuration: 24,
      },
    ],
  };

  const xml = exportFcpxml(studioState);
  assert.ok(xml.includes('role="Solo"'));
  assert.ok(xml.includes('role="Grid"'));
  assert.ok(xml.includes('adjust-panner pan="-0.35"'));

  const reparsed = parseFcpxml(xml);
  assert.equal(reparsed.projectName, 'Public Privacy #1 Roundtrip');
  assert.equal(reparsed.assets.length, 2);
  assert.equal(reparsed.clips.length, 3);

  const solo = reparsed.clips.find((c) => c.name === 'Aria Solo');
  const grid = reparsed.clips.find((c) => c.name === 'Marcus Cover');
  const early = reparsed.clips.find((c) => c.name === 'Marcus Intro');

  assert.ok(solo);
  assert.equal(solo.lane, 0);
  assert.equal(solo.startTime, 2);
  assert.equal(solo.trimStart, 4);
  assert.equal(solo.trimEnd, 24);

  assert.ok(grid);
  assert.equal(grid.lane, 1);
  assert.equal(grid.startTime, 8);
  assert.equal(grid.trimStart, 1);
  assert.equal(grid.trimEnd, 13);

  assert.ok(early);
  assert.equal(early.lane, 1);
  assert.equal(early.startTime, 0.5);
  assert.equal(early.trimStart, 0);
  assert.equal(early.trimEnd, 2);
});
