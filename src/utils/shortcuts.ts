export type ShortcutActionId =
  | 'playback.toggle'
  | 'playback.seekStart'
  | 'playback.seekEnd'
  | 'playback.stepBack'
  | 'playback.stepForward'
  | 'loop.setIn'
  | 'loop.setOut'
  | 'loop.toggle'
  | 'marker.add'
  | 'marker.prev'
  | 'marker.next'
  | 'edit.undo'
  | 'edit.redo'
  | 'edit.split'
  | 'edit.toggleDisable'
  | 'edit.trimStartToPlayhead'
  | 'edit.trimEndToPlayhead'
  | 'edit.duplicate'
  | 'edit.copy'
  | 'edit.paste'
  | 'edit.delete'
  | 'edit.rippleDelete'
  | 'clip.nudgeLeft'
  | 'clip.nudgeRight'
  | 'clip.moveTrackUp'
  | 'clip.moveTrackDown'
  | 'selection.selectAll'
  | 'selection.clear'
  | 'timeline.toggleSnap'
  | 'timeline.zoomIn'
  | 'timeline.zoomOut'
  | 'timeline.fitProject'
  | 'track.toggleMute'
  | 'track.toggleSolo'
  | 'view.toggleInspector'
  | 'view.toggleStage'
  | 'view.cycleTheme'
  | 'view.toggleDiagnostics'
  | 'help.shortcuts';

export interface ShortcutMatch {
  action: ShortcutActionId;
  amountSec?: number;
}

export interface ShortcutEntry {
  id: ShortcutActionId;
  category: 'Playback & Navigation' | 'Editing & Arrangement' | 'Timeline, Mixer & Workspace';
  label: string;
  keysMac: string[];
  keysWin: string[];
}

export const SHORTCUT_CATALOG: ShortcutEntry[] = [
  {
    id: 'playback.toggle',
    category: 'Playback & Navigation',
    label: 'Play / Pause',
    keysMac: ['Space', 'K'],
    keysWin: ['Space', 'K'],
  },
  {
    id: 'playback.seekStart',
    category: 'Playback & Navigation',
    label: 'Jump to Start (00:00)',
    keysMac: ['Home'],
    keysWin: ['Home'],
  },
  {
    id: 'playback.seekEnd',
    category: 'Playback & Navigation',
    label: 'Jump to End',
    keysMac: ['End'],
    keysWin: ['End'],
  },
  {
    id: 'playback.stepBack',
    category: 'Playback & Navigation',
    label: 'Step Playhead Back (0.25s · Shift 1s · Opt/Alt 1 frame)',
    keysMac: ['←'],
    keysWin: ['←'],
  },
  {
    id: 'playback.stepForward',
    category: 'Playback & Navigation',
    label: 'Step Playhead Forward (0.25s · Shift 1s · Opt/Alt 1 frame)',
    keysMac: ['→'],
    keysWin: ['→'],
  },
  {
    id: 'loop.setIn',
    category: 'Playback & Navigation',
    label: 'Set Loop In Point',
    keysMac: ['I'],
    keysWin: ['I'],
  },
  {
    id: 'loop.setOut',
    category: 'Playback & Navigation',
    label: 'Set Loop Out Point',
    keysMac: ['O'],
    keysWin: ['O'],
  },
  {
    id: 'loop.toggle',
    category: 'Playback & Navigation',
    label: 'Toggle Loop Region',
    keysMac: ['L'],
    keysWin: ['L'],
  },
  {
    id: 'marker.add',
    category: 'Playback & Navigation',
    label: 'Add Rehearsal Marker at Playhead',
    keysMac: ['M'],
    keysWin: ['M'],
  },
  {
    id: 'marker.prev',
    category: 'Playback & Navigation',
    label: 'Previous / Next Marker',
    keysMac: ['[', ']'],
    keysWin: ['[', ']'],
  },
  {
    id: 'edit.undo',
    category: 'Editing & Arrangement',
    label: 'Undo',
    keysMac: ['⌘ Z'],
    keysWin: ['Ctrl + Z'],
  },
  {
    id: 'edit.redo',
    category: 'Editing & Arrangement',
    label: 'Redo',
    keysMac: ['⌘ ⇧ Z'],
    keysWin: ['Ctrl + Shift + Z', 'Ctrl + Y'],
  },
  {
    id: 'edit.split',
    category: 'Editing & Arrangement',
    label: 'Split Clip at Playhead',
    keysMac: ['S', 'B'],
    keysWin: ['S', 'B'],
  },
  {
    id: 'edit.trimStartToPlayhead',
    category: 'Editing & Arrangement',
    label: 'Trim Clip Start / End to Playhead',
    keysMac: ['Q', 'W'],
    keysWin: ['Q', 'W'],
  },
  {
    id: 'edit.toggleDisable',
    category: 'Editing & Arrangement',
    label: 'Enable / Disable Selected Clip(s)',
    keysMac: ['D'],
    keysWin: ['D'],
  },
  {
    id: 'clip.nudgeLeft',
    category: 'Editing & Arrangement',
    label: 'Nudge Selected Clip(s) Earlier / Later (0.25s · Shift 1s)',
    keysMac: [',', '.'],
    keysWin: [',', '.'],
  },
  {
    id: 'clip.moveTrackUp',
    category: 'Editing & Arrangement',
    label: 'Move Selected Clip(s) Track Up / Down',
    keysMac: ['⌥ ↑', '⌥ ↓'],
    keysWin: ['Alt + ↑', 'Alt + ↓'],
  },
  {
    id: 'edit.copy',
    category: 'Editing & Arrangement',
    label: 'Copy Selected Clip(s)',
    keysMac: ['⌘ C'],
    keysWin: ['Ctrl + C'],
  },
  {
    id: 'edit.paste',
    category: 'Editing & Arrangement',
    label: 'Paste Clip(s) at Playhead',
    keysMac: ['⌘ V'],
    keysWin: ['Ctrl + V'],
  },
  {
    id: 'edit.duplicate',
    category: 'Editing & Arrangement',
    label: 'Duplicate Selected Clip(s)',
    keysMac: ['⌘ D'],
    keysWin: ['Ctrl + D'],
  },
  {
    id: 'edit.delete',
    category: 'Editing & Arrangement',
    label: 'Delete Selected Clip(s)',
    keysMac: ['⌫'],
    keysWin: ['Del / Backspace'],
  },
  {
    id: 'edit.rippleDelete',
    category: 'Editing & Arrangement',
    label: 'Ripple Delete Selected Clip(s)',
    keysMac: ['⇧ ⌫'],
    keysWin: ['Shift + Del'],
  },
  {
    id: 'selection.selectAll',
    category: 'Editing & Arrangement',
    label: 'Select All Clips / Clear Selection',
    keysMac: ['⌘ A', 'Esc'],
    keysWin: ['Ctrl + A', 'Esc'],
  },
  {
    id: 'timeline.toggleSnap',
    category: 'Timeline, Mixer & Workspace',
    label: 'Toggle Timeline Grid Snapping',
    keysMac: ['N'],
    keysWin: ['N'],
  },
  {
    id: 'timeline.zoomIn',
    category: 'Timeline, Mixer & Workspace',
    label: 'Zoom In / Out Timeline',
    keysMac: ['=', '-'],
    keysWin: ['=', '-'],
  },
  {
    id: 'timeline.fitProject',
    category: 'Timeline, Mixer & Workspace',
    label: 'Fit Project to Timeline Width',
    keysMac: ['⇧ Z'],
    keysWin: ['Shift + Z'],
  },
  {
    id: 'track.toggleMute',
    category: 'Timeline, Mixer & Workspace',
    label: 'Mute / Solo Active Track',
    keysMac: ['⇧ M', '⇧ S'],
    keysWin: ['Shift + M', 'Shift + S'],
  },
  {
    id: 'view.toggleInspector',
    category: 'Timeline, Mixer & Workspace',
    label: 'Toggle Docked Inspector Panel',
    keysMac: ['⌘ I'],
    keysWin: ['Ctrl + I'],
  },
  {
    id: 'view.toggleStage',
    category: 'Timeline, Mixer & Workspace',
    label: 'Toggle Studio / Stage View',
    keysMac: ['⇧ V'],
    keysWin: ['Shift + V'],
  },
  {
    id: 'view.cycleTheme',
    category: 'Timeline, Mixer & Workspace',
    label: 'Cycle Light / Dark / System Theme',
    keysMac: ['⌘ ⇧ L'],
    keysWin: ['Ctrl + Shift + L'],
  },
  {
    id: 'view.toggleDiagnostics',
    category: 'Timeline, Mixer & Workspace',
    label: 'Toggle Diagnostics & Logs',
    keysMac: ['⌘ ⇧ D'],
    keysWin: ['Ctrl + Shift + D'],
  },
  {
    id: 'help.shortcuts',
    category: 'Timeline, Mixer & Workspace',
    label: 'Show Keyboard Shortcuts',
    keysMac: ['?'],
    keysWin: ['?'],
  },
];

export interface KeyEventLike {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

export function isEditableTarget(target: {
  tagName?: string;
  isContentEditable?: boolean;
} | null): boolean {
  if (!target) {
    return false;
  }
  const tag = (target.tagName ?? '').toUpperCase();
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    Boolean(target.isContentEditable)
  );
}

export function matchShortcut(e: KeyEventLike): ShortcutMatch | null {
  const mod = Boolean(e.metaKey || e.ctrlKey);
  const shift = Boolean(e.shiftKey);
  const alt = Boolean(e.altKey);
  const lower = e.key.toLowerCase();

  if (e.key === '?' && !mod && !alt) {
    return { action: 'help.shortcuts' };
  }
  if (e.key === 'Escape' && !mod && !alt && !shift) {
    return { action: 'selection.clear' };
  }

  if (mod && !alt) {
    if (shift && lower === 'z') {
      return { action: 'edit.redo' };
    }
    if (!shift && lower === 'z') {
      return { action: 'edit.undo' };
    }
    if (!shift && Boolean(e.ctrlKey) && lower === 'y') {
      return { action: 'edit.redo' };
    }
    if (shift && lower === 'l') {
      return { action: 'view.cycleTheme' };
    }
    if (shift && lower === 'd') {
      return { action: 'view.toggleDiagnostics' };
    }
    if (!shift && lower === 'i') {
      return { action: 'view.toggleInspector' };
    }
    if (!shift && lower === 'a') {
      return { action: 'selection.selectAll' };
    }
    if (!shift && lower === 'c') {
      return { action: 'edit.copy' };
    }
    if (!shift && lower === 'v') {
      return { action: 'edit.paste' };
    }
    if (!shift && lower === 'd') {
      return { action: 'edit.duplicate' };
    }
    return null;
  }

  if (e.code === 'Space' && !mod && !shift && !alt) {
    return { action: 'playback.toggle' };
  }

  if (alt && !mod && !shift) {
    if (e.key === 'ArrowUp') {
      return { action: 'clip.moveTrackUp' };
    }
    if (e.key === 'ArrowDown') {
      return { action: 'clip.moveTrackDown' };
    }
  }

  if (e.key === 'ArrowLeft' && !mod) {
    const step = alt ? 1 / 30 : shift ? 1 : 0.25;
    return { action: 'playback.stepBack', amountSec: step };
  }
  if (e.key === 'ArrowRight' && !mod) {
    const step = alt ? 1 / 30 : shift ? 1 : 0.25;
    return { action: 'playback.stepForward', amountSec: step };
  }

  if (e.key === 'Home' && !mod && !alt && !shift) {
    return { action: 'playback.seekStart' };
  }
  if (e.key === 'End' && !mod && !alt && !shift) {
    return { action: 'playback.seekEnd' };
  }

  if ((e.key === 'Backspace' || e.key === 'Delete') && !mod && !alt) {
    return { action: shift ? 'edit.rippleDelete' : 'edit.delete' };
  }

  if (e.key === ',' && !mod) {
    return { action: 'clip.nudgeLeft', amountSec: alt ? 0.05 : shift ? 1 : 0.25 };
  }
  if (e.key === '.' && !mod) {
    return { action: 'clip.nudgeRight', amountSec: alt ? 0.05 : shift ? 1 : 0.25 };
  }

  if (shift && !mod && !alt) {
    if (lower === 'm') {
      return { action: 'track.toggleMute' };
    }
    if (lower === 's') {
      return { action: 'track.toggleSolo' };
    }
    if (lower === 'z') {
      return { action: 'timeline.fitProject' };
    }
    if (lower === 'v') {
      return { action: 'view.toggleStage' };
    }
    if (e.key === '+') {
      return { action: 'timeline.zoomIn' };
    }
    return null;
  }

  if (mod || shift || alt) {
    return null;
  }

  if (lower === 'k') {
    return { action: 'playback.toggle' };
  }
  if (lower === 'm') {
    return { action: 'marker.add' };
  }
  if (e.key === '[') {
    return { action: 'marker.prev' };
  }
  if (e.key === ']') {
    return { action: 'marker.next' };
  }
  if (lower === 'i') {
    return { action: 'loop.setIn' };
  }
  if (lower === 'o') {
    return { action: 'loop.setOut' };
  }
  if (lower === 'l') {
    return { action: 'loop.toggle' };
  }
  if (lower === 's' || lower === 'b') {
    return { action: 'edit.split' };
  }
  if (lower === 'd') {
    return { action: 'edit.toggleDisable' };
  }
  if (lower === 'q') {
    return { action: 'edit.trimStartToPlayhead' };
  }
  if (lower === 'w') {
    return { action: 'edit.trimEndToPlayhead' };
  }
  if (lower === 'n') {
    return { action: 'timeline.toggleSnap' };
  }
  if (e.key === '=') {
    return { action: 'timeline.zoomIn' };
  }
  if (e.key === '-') {
    return { action: 'timeline.zoomOut' };
  }

  return null;
}

export function isMacPlatform(navigatorPlatform?: string): boolean {
  if (navigatorPlatform !== undefined) {
    return /mac/i.test(navigatorPlatform);
  }
  if (typeof navigator !== 'undefined') {
    return /mac/i.test(navigator.platform || navigator.userAgent || '');
  }
  return false;
}
