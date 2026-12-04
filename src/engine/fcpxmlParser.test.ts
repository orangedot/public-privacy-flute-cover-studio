import assert from 'node:assert/strict';
import test from 'node:test';
import { extractBasename, parseFcpxml, parseFcpTime } from './fcpxmlParser.ts';

test('parseFcpTime converts rational and integer FCPXML timestamps', () => {
  assert.equal(parseFcpTime('0s'), 0);
  assert.equal(parseFcpTime('2400/2400s'), 1);
  assert.ok(Math.abs(parseFcpTime('1001/30000s') - 1001 / 30000) < 1e-9);
  assert.equal(parseFcpTime('12.5s'), 12.5);
});

test('extractBasename decodes URI filenames', () => {
  assert.equal(extractBasename('file:/Users/flute/My%20Take%2001.mp4'), 'My Take 01.mp4');
  assert.equal(extractBasename('take02.webm'), 'take02.webm');
});

test('parseFcpxml parses spine clips, gaps, and connected lanes', () => {
  const sample = `<?xml version="1.0" encoding="UTF-8"?>
<fcpxml version="1.10">
  <resources>
    <asset id="r1" name="Elena" src="file:/media/elena.mp4" start="0s" duration="30s" hasVideo="1" hasAudio="1"/>
    <asset id="r2" name="Marcus" src="file:/media/marcus.mp4" start="0s" duration="24s" hasVideo="1" hasAudio="1"/>
  </resources>
  <library>
    <event name="Flute">
      <project name="Public Privacy Test">
        <sequence duration="32s">
          <spine>
            <gap name="Intro Gap" offset="0s" duration="2s" start="0s"/>
            <asset-clip ref="r1" offset="2s" name="Elena Take" start="4s" duration="20s">
              <asset-clip ref="r2" lane="1" offset="10s" name="Marcus Overlay" start="0s" duration="12s"/>
            </asset-clip>
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>`;

  const parsed = parseFcpxml(sample);
  assert.equal(parsed.projectName, 'Public Privacy Test');
  assert.equal(parsed.assets.length, 2);
  assert.equal(parsed.clips.length, 2);

  const elena = parsed.clips.find((c) => c.assetId === 'r1');
  const marcus = parsed.clips.find((c) => c.assetId === 'r2');
  assert.ok(elena);
  assert.ok(marcus);
  assert.equal(elena.lane, 0);
  assert.equal(elena.startTime, 2);
  assert.equal(elena.trimStart, 4);
  assert.equal(elena.trimEnd, 24);

  assert.equal(marcus.lane, 1);
  assert.equal(marcus.startTime, 8);
  assert.equal(marcus.trimStart, 0);
  assert.equal(marcus.trimEnd, 12);
});
