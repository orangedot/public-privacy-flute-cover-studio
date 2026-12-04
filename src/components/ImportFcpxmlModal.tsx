import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileCode2, FolderOpen, X } from 'lucide-react';
import { parseFcpxml, type FcpParsedProject } from '../engine/fcpxmlParser';

interface ImportFcpxmlModalProps {
  onClose: () => void;
  onImport: (payload: {
    parsed: FcpParsedProject;
    matchedFiles: Map<string, File>;
    mode: 'append' | 'replace';
  }) => Promise<void>;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

function isLikelyUnsupportedMov(file: File): boolean {
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.mov')) {
    return false;
  }
  const probe = document.createElement('video');
  return probe.canPlayType('video/quicktime') === '';
}

export function ImportFcpxmlModal({ onClose, onImport }: ImportFcpxmlModalProps) {
  const [parsed, setParsed] = useState<FcpParsedProject | null>(null);
  const [matchedFiles, setMatchedFiles] = useState<Map<string, File>>(new Map());
  const [mode, setMode] = useState<'append' | 'replace'>('append');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) {
      return;
    }
    setError(null);
    const files = Array.from(fileList);

    const xmlFile = files.find((f) => f.name.toLowerCase().endsWith('.fcpxml'));
    let nextParsed = parsed;

    if (xmlFile) {
      try {
        const text = await xmlFile.text();
        nextParsed = parseFcpxml(text);
        setParsed(nextParsed);
      } catch {
        setError('Could not parse the selected .fcpxml file.');
        return;
      }
    }

    if (!nextParsed) {
      setError('Select an .fcpxml file (or a .fcpxmld bundle folder containing Info.fcpxml).');
      return;
    }

    const byName = new Map<string, File>();
    for (const f of files) {
      if (!f.name.toLowerCase().endsWith('.fcpxml')) {
        byName.set(normalizeName(f.name), f);
      }
    }

    setMatchedFiles((prev) => {
      const next = new Map(prev);
      for (const asset of nextParsed.assets) {
        const hit = byName.get(normalizeName(asset.basename));
        if (hit) {
          next.set(asset.id, hit);
        }
      }
      return next;
    });
  };

  const handleRelinkAsset = (assetId: string, file: File | null) => {
    if (!file) {
      return;
    }
    setMatchedFiles((prev) => {
      const next = new Map(prev);
      next.set(assetId, file);
      return next;
    });
  };

  const stats = useMemo(() => {
    if (!parsed) {
      return { total: 0, matched: 0, movWarnings: 0 };
    }
    let matched = 0;
    let movWarnings = 0;
    for (const asset of parsed.assets) {
      const file = matchedFiles.get(asset.id);
      if (file) {
        matched += 1;
        if (isLikelyUnsupportedMov(file)) {
          movWarnings += 1;
        }
      }
    }
    return { total: parsed.assets.length, matched, movWarnings };
  }, [parsed, matchedFiles]);

  const handleConfirmImport = async () => {
    if (!parsed || stats.matched === 0) {
      return;
    }
    setImporting(true);
    setError(null);
    try {
      await onImport({ parsed, matchedFiles, mode });
      onClose();
    } catch {
      setError('Failed to import Final Cut assets into OPFS.');
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 backdrop-blur-xs">
      <div className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl">
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-[var(--accent-loop)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Import Final Cut Pro (.fcpxml)
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] px-4 py-5 text-center transition hover:bg-[var(--bg-hover)]">
              <FileCode2 className="mb-1.5 h-5 w-5 text-[var(--text-muted)]" />
              <span className="text-xs font-medium text-[var(--text-primary)]">
                1. Choose .fcpxml file
              </span>
              <span className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                Exported from Final Cut Pro
              </span>
              <input
                type="file"
                accept=".fcpxml,.xml"
                className="hidden"
                onChange={(e) => void handleFilesSelected(e.target.files)}
              />
            </label>

            <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] px-4 py-5 text-center transition hover:bg-[var(--bg-hover)]">
              <FolderOpen className="mb-1.5 h-5 w-5 text-[var(--text-muted)]" />
              <span className="text-xs font-medium text-[var(--text-primary)]">
                2. Select media folder (or .fcpxmld)
              </span>
              <span className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                Local disk, iCloud Drive, Google Drive Desktop, or Dropbox
              </span>
              <input
                type="file"
                multiple
                {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                className="hidden"
                onChange={(e) => void handleFilesSelected(e.target.files)}
              />
            </label>
          </div>

          {parsed && (
            <div className="space-y-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    {parsed.projectName}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {parsed.clips.length} clips across {parsed.lanes.length} lanes ·{' '}
                    {stats.matched}/{stats.total} media files linked
                  </div>
                </div>

                <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setMode('append')}
                    className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                      mode === 'append'
                        ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    Append
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('replace')}
                    className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                      mode === 'replace'
                        ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    Replace Timeline
                  </button>
                </div>
              </div>

              <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {parsed.assets.map((asset) => {
                  const file = matchedFiles.get(asset.id);
                  const movWarn = file ? isLikelyUnsupportedMov(file) : false;
                  return (
                    <div
                      key={asset.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-[var(--text-primary)]">
                          {asset.basename || asset.name}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {file
                            ? `${(file.size / (1024 * 1024)).toFixed(1)} MB linked`
                            : 'Missing local media file'}
                        </div>
                      </div>

                      {file ? (
                        <div className="flex items-center gap-2">
                          {movWarn && (
                            <span
                              className="inline-flex items-center gap-1 rounded bg-[var(--accent-warn-bg)] px-2 py-0.5 text-[11px] text-[var(--accent-warn)]"
                              title="ProRes .mov may not decode in Chrome/Firefox; H.264 .mp4 or .webm is recommended"
                            >
                              <AlertTriangle className="h-3 w-3" />
                              <span>.mov</span>
                            </span>
                          )}
                          <CheckCircle2 className="h-4 w-4 text-[var(--accent-loop)]" />
                        </div>
                      ) : (
                        <label className="cursor-pointer rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
                          Relink…
                          <input
                            type="file"
                            accept=".mp4,.webm,.mov,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.png,.jpg,.jpeg,.webp,video/*,audio/*,image/*"
                            className="hidden"
                            onChange={(e) =>
                              handleRelinkAsset(asset.id, e.target.files?.[0] ?? null)
                            }
                          />
                        </label>
                      )}
                    </div>
                  );
                })}
              </div>

              {stats.movWarnings > 0 && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--accent-warn-bg)] px-3 py-2 text-[11px] text-[var(--accent-warn)]">
                  Some linked files are <code>.mov</code>. If Final Cut exported ProRes, Chrome/Firefox cannot decode it natively—export H.264 <code>.mp4</code> or <code>.webm</code> for browser playback.
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3 py-2 text-xs text-[var(--accent-danger)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!parsed || stats.matched === 0 || importing}
            onClick={() => void handleConfirmImport()}
            className="rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-primary-fg)] transition hover:opacity-90 disabled:opacity-40 cursor-pointer"
          >
            {importing ? 'Importing to OPFS…' : `Import ${stats.matched} Linked Asset(s)`}
          </button>
        </div>
      </div>
    </div>
  );
}
