import { useState } from 'react';
import { Check, Copy, Eye, Link2, LogOut, Radio, Users, X } from 'lucide-react';
import {
  buildRoomShareUrl,
  deriveViewSecretFromEdit,
  type RoomAccessMode,
} from '../sync/roomCrypto';
import type { PeerPresence, SyncConnectionState } from '../sync/roomClient';
import { formatTimecode } from '../utils/time';

interface ShareRoomModalProps {
  activeRoom: {
    roomId: string;
    token: string;
    mode: RoomAccessMode;
    baseUrl: string;
  } | null;
  connectionState: SyncConnectionState;
  connectionError: string | null;
  peers: PeerPresence[];
  blobTransfers: Map<string, number>;
  defaultSyncUrl: string;
  localName: string;
  onChangeLocalName: (name: string) => void;
  onCreateRoom: (syncBaseUrl: string, localName: string) => Promise<void>;
  onLeaveRoom: () => void;
  onClose: () => void;
}

export function ShareRoomModal({
  activeRoom,
  connectionState,
  connectionError,
  peers,
  blobTransfers,
  defaultSyncUrl,
  localName,
  onChangeLocalName,
  onCreateRoom,
  onLeaveRoom,
  onClose,
}: ShareRoomModalProps) {
  const [syncUrl, setSyncUrl] = useState(activeRoom?.baseUrl || defaultSyncUrl);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKind, setCopiedKind] = useState<'edit' | 'view' | null>(null);
  const [viewToken, setViewToken] = useState<string | null>(null);

  const handleCreate = async () => {
    setError(null);
    setCreating(true);
    try {
      await onCreateRoom(syncUrl.trim() || defaultSyncUrl, localName.trim() || 'Flutist');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not reach the Cloudflare Sync Worker URL.'
      );
    } finally {
      setCreating(false);
    }
  };

  const copyLink = async (kind: 'edit' | 'view') => {
    if (!activeRoom) {
      return;
    }
    let tokenToUse = activeRoom.token;
    if (kind === 'view' && activeRoom.mode === 'edit') {
      tokenToUse = viewToken ?? (await deriveViewSecretFromEdit(activeRoom.token));
      setViewToken(tokenToUse);
    }
    const url = buildRoomShareUrl(
      window.location.origin,
      window.location.pathname,
      activeRoom.roomId,
      tokenToUse,
      kind
    );
    await navigator.clipboard.writeText(url);
    setCopiedKind(kind);
    window.setTimeout(() => setCopiedKind(null), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 backdrop-blur-xs">
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-[var(--accent-loop)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Multiplayer Watch &amp; Edit Room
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

        <div className="space-y-4 overflow-y-auto p-5 text-xs">
          {!activeRoom ? (
            <>
              <p className="leading-relaxed text-[var(--text-secondary)]">
                Create an instant Cloudflare Durable Object room from your current session.
                Media blobs sync via content-addressed SHA-256 into R2 and play back locally from OPFS.
              </p>

              <label className="flex flex-col gap-1">
                <span className="text-[var(--text-muted)]">Your Display Name</span>
                <input
                  type="text"
                  value={localName}
                  onChange={(e) => onChangeLocalName(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2 text-[var(--text-primary)]"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[var(--text-muted)]">Sync Worker URL</span>
                <input
                  type="url"
                  value={syncUrl}
                  onChange={(e) => setSyncUrl(e.target.value)}
                  placeholder="https://flute-chain-sync.your-subdomain.workers.dev"
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2 font-mono text-[11px] text-[var(--text-primary)]"
                />
              </label>

              {error && (
                <div className="rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3 py-2 text-[var(--accent-danger)]">
                  {error}
                </div>
              )}

              <button
                type="button"
                disabled={creating}
                onClick={() => void handleCreate()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent-primary)] px-4 py-2.5 text-xs font-medium text-[var(--accent-primary-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>{creating ? 'Creating Room…' : 'Create Shared Room'}</span>
              </button>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5">
                <div>
                  <div className="font-semibold text-[var(--text-primary)]">
                    Room {activeRoom.roomId}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Capability:{' '}
                    {activeRoom.mode === 'edit' ? 'Editor (Read/Write)' : 'Watch-Only (Read-Only)'}
                  </div>
                </div>
                <span
                  className={`rounded-md px-2 py-0.5 font-medium ${
                    connectionState === 'connected'
                      ? 'bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                      : connectionState === 'error'
                        ? 'bg-[var(--accent-danger-bg)] text-[var(--accent-danger)]'
                        : 'bg-[var(--accent-warn-bg)] text-[var(--accent-warn)]'
                  }`}
                >
                  {connectionState === 'connected'
                    ? 'Synced'
                    : connectionState === 'error'
                      ? 'Auth / Sync Error'
                      : 'Connecting…'}
                </span>
              </div>

              {connectionError && (
                <div className="rounded-lg border border-[var(--accent-danger-border)] bg-[var(--accent-danger-bg)] px-3 py-2 text-[var(--accent-danger)]">
                  {connectionError}
                </div>
              )}

              <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
                <div className="font-semibold text-[var(--text-primary)]">
                  Zero-Login Capability Links (Secret stays in URL #fragment)
                </div>
                <div className="flex flex-wrap gap-2">
                  {activeRoom.mode === 'edit' && (
                    <button
                      type="button"
                      onClick={() => void copyLink('edit')}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      {copiedKind === 'edit' ? (
                        <Check className="h-3.5 w-3.5 text-[var(--accent-loop)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedKind === 'edit' ? 'Copied Edit Link' : 'Copy Edit Link'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void copyLink('view')}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    {copiedKind === 'view' ? (
                      <Check className="h-3.5 w-3.5 text-[var(--accent-loop)]" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedKind === 'view' ? 'Copied Watch Link' : 'Copy Watch-Only Link'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <Users className="h-3.5 w-3.5 text-[var(--accent-loop)]" />
                    <span>Collaborators ({peers.length + 1})</span>
                  </span>
                  {blobTransfers.size > 0 && (
                    <span className="font-mono text-[11px] text-[var(--accent-loop)]">
                      Syncing {blobTransfers.size} media blob(s)…
                    </span>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between rounded bg-[var(--bg-surface)] px-2.5 py-1.5">
                    <span className="font-medium text-[var(--text-primary)]">{localName} (You)</span>
                    <span className="text-[11px] text-[var(--text-muted)]">{activeRoom.mode}</span>
                  </div>
                  {peers.map((peer) => (
                    <div
                      key={peer.clientId}
                      className="flex items-center justify-between rounded bg-[var(--bg-surface)] px-2.5 py-1.5"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: peer.color }}
                        />
                        <span className="font-medium text-[var(--text-primary)]">{peer.name}</span>
                      </div>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {formatTimecode(peer.playhead)} ·{' '}
                        {peer.followTransport ? 'Following' : 'Free'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          {activeRoom ? (
            <button
              type="button"
              onClick={() => {
                onLeaveRoom();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-danger-border)] bg-[var(--bg-panel)] px-3 py-2 text-xs font-medium text-[var(--accent-danger)] hover:bg-[var(--accent-danger-bg)] cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Leave Room (Keep Local Copy)</span>
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
