import { useMemo, useState } from 'react';
import { Keyboard, Search, X } from 'lucide-react';
import { SHORTCUT_CATALOG, isMacPlatform } from '../utils/shortcuts';

interface ShortcutsModalProps {
  onClose: () => void;
}

const CATEGORIES = [
  'Playback & Navigation',
  'Editing & Arrangement',
  'Timeline, Mixer & Workspace',
] as const;

export function ShortcutsModal({ onClose }: ShortcutsModalProps) {
  const [query, setQuery] = useState('');
  const isMac = isMacPlatform();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return SHORTCUT_CATALOG;
    }
    return SHORTCUT_CATALOG.filter((entry) => {
      const keys = (isMac ? entry.keysMac : entry.keysWin).join(' ').toLowerCase();
      return (
        entry.label.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q) ||
        keys.includes(q)
      );
    });
  }, [query, isMac]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-xs text-[var(--text-secondary)] shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-[var(--accent-solo)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Keyboard Shortcuts
            </h2>
            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
              {isMac ? 'macOS' : 'Windows / Linux'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts"
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-[var(--border-subtle)] px-5 py-2.5">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search shortcuts, keys, or actions…"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 pl-8 pr-3 text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          {CATEGORIES.map((cat) => {
            const items = filtered.filter((item) => item.category === cat);
            if (items.length === 0) {
              return null;
            }
            return (
              <div key={cat} className="space-y-2">
                <h3 className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {cat}
                </h3>
                <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  {items.map((item) => {
                    const keys = isMac ? item.keysMac : item.keysWin;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2"
                      >
                        <span className="text-[var(--text-primary)]">{item.label}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {keys.map((combo) => (
                            <kbd
                              key={combo}
                              className="rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]"
                            >
                              {combo}
                            </kbd>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {filtered.length === 0 && (
            <p className="py-6 text-center text-[var(--text-muted)]">
              No shortcuts match &ldquo;{query}&rdquo;.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
