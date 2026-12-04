import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DiagnosticsStore,
  MAX_DIAGNOSTIC_ENTRIES,
  sanitizeDiagnosticText,
} from './diagnostics.ts';

test('DiagnosticsStore caps ring buffer at 500 entries and evicts oldest', () => {
  const store = new DiagnosticsStore(MAX_DIAGNOSTIC_ENTRIES);
  for (let i = 1; i <= 620; i += 1) {
    store.info('audio', `event_${i}`);
  }
  const snap = store.getSnapshot();
  assert.equal(snap.entries.length, 500);
  assert.equal(snap.entries[0].event, 'event_121');
  assert.equal(snap.entries[499].event, 'event_620');
});

test('DiagnosticsStore gates verbose events behind verboseEnabled toggle', () => {
  const store = new DiagnosticsStore();
  assert.equal(store.isVerboseEnabled(), false);

  store.verbose('video', 'routine_drift', { driftMs: 22 });
  assert.equal(store.getSnapshot().entries.length, 0);

  store.setVerboseEnabled(true);
  store.verbose('video', 'routine_drift', { driftMs: 24 });
  const snap = store.getSnapshot();
  assert.equal(snap.entries.some((e) => e.event === 'routine_drift' && e.level === 'verbose'), true);

  store.setVerboseEnabled(false);
  const countBefore = store.getSnapshot().entries.length;
  store.verbose('audio', 'buffer_tick', { mb: 12 });
  assert.equal(store.getSnapshot().entries.length, countBefore);
});

test('sanitizeDiagnosticText and buildDiagnosticReport redact #k= fragments and Bearer tokens', () => {
  const raw = 'https://studio.example/?room=abc#k=secret_room_key_12345 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig';
  const cleaned = sanitizeDiagnosticText(raw);
  assert.equal(cleaned.includes('secret_room_key_12345'), false);
  assert.equal(cleaned.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(cleaned.includes('#k=[REDACTED]'), true);
  assert.equal(cleaned.includes('Bearer [REDACTED]'), true);

  const store = new DiagnosticsStore();
  store.error('sync', 'upload_failed', {
    url: 'https://app.local/?room=r1#k=my_top_secret_key',
    auth: 'Bearer super_secret_token_99',
  });
  const report = store.buildDiagnosticReport();
  assert.equal(report.includes('my_top_secret_key'), false);
  assert.equal(report.includes('super_secret_token_99'), false);
  assert.equal(report.includes('#k=[REDACTED]'), true);
  assert.equal(report.includes('Bearer [REDACTED]'), true);
});

test('DiagnosticsStore tracks error/warn counts and notifies subscribers', () => {
  const store = new DiagnosticsStore();
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  store.info('storage', 'opfs_ready');
  store.warn('video', 'video_waiting');
  store.error('export', 'encoder_failed');

  assert.equal(notifications, 3);
  assert.equal(store.getSnapshot().warnCount, 1);
  assert.equal(store.getSnapshot().errorCount, 1);

  store.clear();
  assert.equal(store.getSnapshot().entries.length, 0);
  assert.equal(store.getSnapshot().errorCount, 0);
  assert.equal(store.getSnapshot().warnCount, 0);
  unsub();
});
