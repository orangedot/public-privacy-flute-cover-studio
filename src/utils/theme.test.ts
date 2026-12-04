import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTheme } from './theme.ts';

test('resolveTheme maps light, dark, and system preferences accurately', () => {
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('light', false), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('dark', true), 'dark');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
});
