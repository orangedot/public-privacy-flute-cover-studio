import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SHORTCUT_CATALOG,
  isEditableTarget,
  matchShortcut,
} from './shortcuts.ts';

test('matchShortcut preserves all existing shortcuts without collisions', () => {
  assert.equal(matchShortcut({ key: ' ', code: 'Space' })?.action, 'playback.toggle');
  assert.equal(matchShortcut({ key: 'z', metaKey: true })?.action, 'edit.undo');
  assert.equal(matchShortcut({ key: 'z', ctrlKey: true })?.action, 'edit.undo');
  assert.equal(
    matchShortcut({ key: 'z', metaKey: true, shiftKey: true })?.action,
    'edit.redo'
  );
  assert.equal(matchShortcut({ key: 'y', ctrlKey: true })?.action, 'edit.redo');
  assert.equal(matchShortcut({ key: 'm' })?.action, 'marker.add');
  assert.equal(matchShortcut({ key: '[' })?.action, 'marker.prev');
  assert.equal(matchShortcut({ key: ']' })?.action, 'marker.next');
  assert.equal(matchShortcut({ key: 'i' })?.action, 'loop.setIn');
  assert.equal(matchShortcut({ key: 'o' })?.action, 'loop.setOut');
  assert.equal(matchShortcut({ key: 'l' })?.action, 'loop.toggle');
});

test('matchShortcut separates modified workspace shortcuts from plain single-key shortcuts', () => {
  assert.equal(matchShortcut({ key: 'i', metaKey: true })?.action, 'view.toggleInspector');
  assert.equal(matchShortcut({ key: 'M', shiftKey: true })?.action, 'track.toggleMute');
  assert.equal(matchShortcut({ key: 'S', shiftKey: true })?.action, 'track.toggleSolo');
  assert.equal(matchShortcut({ key: 's' })?.action, 'edit.split');
  assert.equal(matchShortcut({ key: 'b' })?.action, 'edit.split');
  assert.equal(
    matchShortcut({ key: 'L', ctrlKey: true, shiftKey: true })?.action,
    'view.cycleTheme'
  );
  assert.equal(
    matchShortcut({ key: 'D', metaKey: true, shiftKey: true })?.action,
    'view.toggleDiagnostics'
  );
  assert.equal(
    matchShortcut({ key: 'd', ctrlKey: true, shiftKey: true })?.action,
    'view.toggleDiagnostics'
  );
  assert.equal(matchShortcut({ key: 'Z', shiftKey: true })?.action, 'timeline.fitProject');
  assert.equal(matchShortcut({ key: '?' })?.action, 'help.shortcuts');
});

test('matchShortcut handles editing, nudge, track move, and delete shortcuts', () => {
  assert.equal(matchShortcut({ key: 'd' })?.action, 'edit.toggleDisable');
  assert.equal(matchShortcut({ key: 'd', metaKey: true })?.action, 'edit.duplicate');
  assert.equal(matchShortcut({ key: 'q' })?.action, 'edit.trimStartToPlayhead');
  assert.equal(matchShortcut({ key: 'w' })?.action, 'edit.trimEndToPlayhead');
  assert.equal(matchShortcut({ key: 'Delete' })?.action, 'edit.delete');
  assert.equal(matchShortcut({ key: 'Backspace', shiftKey: true })?.action, 'edit.rippleDelete');
  assert.deepEqual(matchShortcut({ key: ',', shiftKey: true }), {
    action: 'clip.nudgeLeft',
    amountSec: 1,
  });
  assert.equal(matchShortcut({ key: 'ArrowUp', altKey: true })?.action, 'clip.moveTrackUp');
  assert.equal(SHORTCUT_CATALOG.length > 20, true);
});

test('isEditableTarget blocks shortcuts inside inputs, textareas, selects, and contenteditable', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true);
  assert.equal(isEditableTarget({ tagName: 'SELECT' }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false }), false);
});
