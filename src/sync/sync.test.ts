import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldSuppressAutoSeed } from '../engine/seedGenerator.ts';
import {
  NtpClockEstimator,
  computeEffectiveTransportTime,
  computeNtpOffsetFromSamples,
} from './ntpClock.ts';
import {
  buildRoomShareUrl,
  deriveCapabilityHash,
  deriveViewSecretFromEdit,
  generateRoomSecrets,
  parseRoomLocation,
} from './roomCrypto.ts';
import { YjsStudioBinding } from './yjsStudioBinding.ts';

test('roomCrypto generates distinct edit/view capability hashes and parses URL fragments', async () => {
  const secrets = await generateRoomSecrets();
  assert.ok(secrets.roomId.length >= 8);
  assert.notEqual(secrets.editSecret, secrets.viewSecret);
  assert.notEqual(secrets.editHash, secrets.viewHash);

  const derivedView = await deriveViewSecretFromEdit(secrets.editSecret);
  assert.equal(derivedView, secrets.viewSecret);
  assert.equal(
    await deriveCapabilityHash(secrets.editSecret, 'edit'),
    secrets.editHash
  );

  const editUrl = buildRoomShareUrl(
    'https://studio.example.com',
    '/',
    secrets.roomId,
    secrets.editSecret,
    'edit'
  );
  const parsedUrl = new URL(editUrl);
  const parsed = parseRoomLocation(parsedUrl.search, parsedUrl.hash);
  assert.deepEqual(parsed, {
    roomId: secrets.roomId,
    token: secrets.editSecret,
    mode: 'edit',
  });
});

test('NtpClockEstimator discards highest-RTT sample and computes effective playback time', () => {
  const offset = computeNtpOffsetFromSamples([
    { rttMs: 20, offsetMs: 100 },
    { rttMs: 25, offsetMs: 104 },
    { rttMs: 22, offsetMs: 96 },
    { rttMs: 300, offsetMs: 900 },
  ]);
  assert.equal(offset, 100);

  const est = new NtpClockEstimator();
  est.addPong(1000, 1110, 1110, 1020);
  est.addPong(2000, 2112, 2112, 2024);
  est.addPong(3000, 3108, 3108, 3020);
  est.addPong(4000, 4800, 4800, 4400);
  assert.ok(Math.abs(est.getOffsetMs() - 100) <= 2);

  const effective = computeEffectiveTransportTime(
    {
      state: 'playing',
      anchorTimelineSec: 12.5,
      anchorServerMs: 5000,
      rate: 1,
    },
    100,
    5900
  );
  assert.ok(Math.abs(effective - 13.5) < 1e-6);
});

test('YjsStudioBinding syncs two peers and scopes UndoManager to local origin only', () => {
  const peerA = new YjsStudioBinding('test-room-1', false);
  const peerB = new YjsStudioBinding('test-room-1', false);

  peerA.onLocalUpdate((u) => peerB.applyRemoteUpdate(u));
  peerB.onLocalUpdate((u) => peerA.applyRemoteUpdate(u));

  peerA.applyLocalState({
    project: {
      id: 'default',
      title: 'Shared Chain',
      layoutMode: 'stage',
      masterVolume: 0.9,
      seeded: true,
      updatedAt: 1,
    },
    tracks: [
      {
        id: 't1',
        name: 'T1',
        performer: 'Elena',
        instrument: 'Alto Flute',
        role: 'Solo',
        stageRole: 'soloist',
        color: '#C8D7C2',
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        order: 0,
      },
    ],
    clips: [],
    markers: [],
    stageAutomation: [],
  });

  const bState1 = peerB.toStudioState();
  assert.ok(bState1);
  assert.equal(bState1.tracks.length, 1);

  peerA.undoManager.clear();

  peerB.applyLocalState({
    ...bState1,
    markers: [{ id: 'm1', timeSec: 5, label: 'Peer B Marker', color: '#DCE5D5' }],
  });

  assert.equal(peerA.toStudioState()?.markers?.length, 1);
  assert.equal(peerA.canUndo(), false);
  assert.equal(peerA.undo(), null);
  assert.equal(peerA.toStudioState()?.markers?.length, 1);

  const aState2 = peerA.toStudioState();
  assert.ok(aState2);
  peerA.applyLocalState({
    ...aState2,
    markers: [
      ...(aState2.markers ?? []),
      { id: 'm2', timeSec: 9, label: 'Peer A Marker', color: '#E8D8C8' },
    ],
  });
  assert.equal(peerB.toStudioState()?.markers?.length, 2);

  peerA.undo();
  assert.equal(peerA.toStudioState()?.markers?.length, 1);
  assert.equal(peerA.toStudioState()?.markers?.[0].id, 'm1');
  assert.equal(peerB.toStudioState()?.markers?.length, 1);

  peerA.destroy();
  peerB.destroy();
});

test('shouldSuppressAutoSeed suppresses demo seeding when room param is present', () => {
  assert.equal(shouldSuppressAutoSeed('?room=abc123'), true);
  assert.equal(shouldSuppressAutoSeed(''), false);
  assert.equal(shouldSuppressAutoSeed('?foo=bar'), false);
});
