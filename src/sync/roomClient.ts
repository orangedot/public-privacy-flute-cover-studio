import { hasBlobByHash, readBlobByHash, writeBlobByHash } from '../storage/opfs.ts';
import type { Clip, StudioState } from '../types/studio.ts';
import { diagnostics } from '../utils/diagnostics.ts';
import {
  NtpClockEstimator,
  computeEffectiveTransportTime,
  type TransportAnchor,
} from './ntpClock.ts';
import type { RoomAccessMode } from './roomCrypto.ts';
import { YjsStudioBinding, type BlobSyncStatus } from './yjsStudioBinding.ts';

export interface PeerPresence {
  clientId: string;
  name: string;
  color: string;
  playhead: number;
  selectedClipId: string | null;
  followTransport: boolean;
  role: RoomAccessMode;
  updatedAt: number;
}

export type SyncConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export interface RoomClientCallbacks {
  onConnectionChange: (status: SyncConnectionState, error?: string) => void;
  onRemoteState: (state: StudioState) => void;
  onRemoteTransport: (effectivePlayheadSec: number, playing: boolean) => void;
  onPeersChange: (peers: PeerPresence[]) => void;
  onBlobTransferProgress: (progressMap: Map<string, number>) => void;
  onBlobReadyLocally: (opfsFileName: string, sha256: string) => void;
}

const MSG_TYPE_YJS_UPDATE = 0x01;
const PEER_COLORS = ['#7C9885', '#B5838D', '#6D8EA0', '#C29B61', '#8D7B9B'];

export function getDefaultSyncBaseUrl(): string {
  const envUrl = (import.meta as unknown as { env?: Record<string, string> }).env
    ?.VITE_SYNC_WORKER_URL;
  if (envUrl && envUrl.trim().length > 0) {
    return envUrl.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    return window.location.origin;
  }
  return '';
}

export async function createRoomOnWorker(
  baseUrl: string,
  roomId: string,
  editHash: string,
  viewHash: string
): Promise<void> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const res = await fetch(`${cleanBase}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId, editHash, viewHash }),
  });
  if (!res.ok) {
    throw new Error(`Room creation failed (${res.status})`);
  }
}

export class RoomClient {
  public readonly roomId: string;
  public readonly token: string;
  public readonly mode: RoomAccessMode;
  public readonly baseUrl: string;
  public readonly clientId: string;
  public readonly binding: YjsStudioBinding;

  private readonly ntp = new NtpClockEstimator();
  private readonly callbacks: RoomClientCallbacks;
  private readonly peers = new Map<string, PeerPresence>();
  private readonly blobProgress = new Map<string, number>();
  private readonly activeDownloads = new Set<string>();
  private readonly activeUploads = new Set<string>();

  private ws: WebSocket | null = null;
  private closed = false;
  private reconnectTimer = 0;
  private reconnectAttempt = 0;
  private ntpTimer = 0;
  private effectiveRole: RoomAccessMode;
  private followTransport = true;
  private localName: string;
  private localColor: string;
  private localPlayhead = 0;
  private localSelectedClipId: string | null = null;
  private lastTransportAnchor: TransportAnchor | null = null;
  private lastNtpRttMs: number | null = null;

  constructor(params: {
    roomId: string;
    token: string;
    mode: RoomAccessMode;
    baseUrl: string;
    localName?: string;
    callbacks: RoomClientCallbacks;
  }) {
    this.roomId = params.roomId;
    this.token = params.token;
    this.mode = params.mode;
    this.effectiveRole = params.mode;
    this.baseUrl = params.baseUrl.replace(/\/+$/, '');
    this.clientId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `peer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.localName = params.localName || 'Flutist';
    this.localColor = PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)];
    this.callbacks = params.callbacks;
    this.binding = new YjsStudioBinding(this.roomId, true);

    this.binding.onStateChange((state) => {
      this.callbacks.onRemoteState(state);
      void this.reconcileClipsMedia(state.clips);
    });

    this.binding.onLocalUpdate((update) => {
      if (this.effectiveRole === 'edit' && this.ws?.readyState === WebSocket.OPEN) {
        const frame = new Uint8Array(1 + update.byteLength);
        frame[0] = MSG_TYPE_YJS_UPDATE;
        frame.set(update, 1);
        this.ws.send(frame);
      }
    });

    this.binding.onBlobStatusChange(() => {
      const st = this.binding.toStudioState();
      if (st) {
        void this.reconcileClipsMedia(st.clips);
      }
    });
  }

  public getRole(): RoomAccessMode {
    return this.effectiveRole;
  }

  public getNtpStats(): { offsetMs: number; rttMs: number | null } {
    return {
      offsetMs: Math.round(this.ntp.getOffsetMs()),
      rttMs: this.lastNtpRttMs,
    };
  }

  public isFollowingTransport(): boolean {
    return this.followTransport;
  }

  public setFollowTransport(follow: boolean): void {
    this.followTransport = follow;
    this.sendAwareness();
    if (follow && this.lastTransportAnchor) {
      const effective = computeEffectiveTransportTime(
        this.lastTransportAnchor,
        this.ntp.getOffsetMs()
      );
      this.callbacks.onRemoteTransport(
        effective,
        this.lastTransportAnchor.state === 'playing'
      );
    }
  }

  public updateLocalAwareness(playhead: number, selectedClipId: string | null): void {
    this.localPlayhead = playhead;
    this.localSelectedClipId = selectedClipId;
    this.sendAwareness();
  }

  public broadcastTransport(
    playing: boolean,
    timelineSec: number,
    rate = 1
  ): void {
    if (this.effectiveRole !== 'edit' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const anchor: TransportAnchor = {
      state: playing ? 'playing' : 'paused',
      anchorTimelineSec: timelineSec,
      anchorServerMs: Date.now() + this.ntp.getOffsetMs(),
      rate,
    };
    this.lastTransportAnchor = anchor;
    this.ws.send(JSON.stringify({ type: 'TRANSPORT', payload: anchor }));
  }

  public async connect(initialLocalSeedState?: StudioState): Promise<StudioState | null> {
    await this.binding.waitForLocalPersistence();
    if (initialLocalSeedState && this.mode === 'edit') {
      this.binding.applyLocalState(initialLocalSeedState);
      void this.reconcileClipsMedia(initialLocalSeedState.clips);
    }

    return await new Promise<StudioState | null>((resolve) => {
      let initialResolved = false;
      const finishInitial = (st: StudioState | null) => {
        if (!initialResolved) {
          initialResolved = true;
          resolve(st);
        }
      };

      const fallbackTimeout = window.setTimeout(() => {
        finishInitial(this.binding.toStudioState());
      }, 2500);

      const openSocket = () => {
        if (this.closed) {
          return;
        }
        this.callbacks.onConnectionChange('connecting');
        diagnostics.info('sync', 'room_ws_connecting', {
          roomId: this.roomId,
          mode: this.mode,
        });
        const wsBase = this.baseUrl
          .replace(/^https:/, 'wss:')
          .replace(/^http:/, 'ws:');
        const ws = new WebSocket(`${wsBase}/api/rooms/${this.roomId}/ws`);
        ws.binaryType = 'arraybuffer';
        this.ws = ws;

        ws.onopen = () => {
          this.reconnectAttempt = 0;
          ws.send(
            JSON.stringify({
              type: 'AUTH',
              token: this.token,
              mode: this.mode,
              clientId: this.clientId,
              name: this.localName,
              color: this.localColor,
            })
          );
        };

        ws.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(event.data);
            if (bytes.byteLength > 1 && bytes[0] === MSG_TYPE_YJS_UPDATE) {
              this.binding.applyRemoteUpdate(bytes.subarray(1));
              window.clearTimeout(fallbackTimeout);
              finishInitial(this.binding.toStudioState());
            }
            return;
          }

          if (typeof event.data !== 'string') {
            return;
          }
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(event.data) as Record<string, unknown>;
          } catch {
            return;
          }

          if (msg.type === 'AUTH_ERROR') {
            diagnostics.error('sync', 'room_auth_error', {
              roomId: this.roomId,
              message: String(msg.message ?? 'Unauthorized'),
            });
            this.callbacks.onConnectionChange('error', String(msg.message ?? 'Unauthorized'));
            window.clearTimeout(fallbackTimeout);
            finishInitial(this.binding.toStudioState());
            return;
          }

          if (msg.type === 'AUTH_OK') {
            this.effectiveRole = msg.role === 'edit' ? 'edit' : 'view';
            diagnostics.info('sync', 'room_ws_connected', {
              roomId: this.roomId,
              role: this.effectiveRole,
            });
            this.callbacks.onConnectionChange('connected');
            this.runNtpSync();
            this.sendAwareness();
            if (this.effectiveRole === 'edit') {
              const localState = this.binding.getEncodedState();
              if (localState.byteLength > 2) {
                const frame = new Uint8Array(1 + localState.byteLength);
                frame[0] = MSG_TYPE_YJS_UPDATE;
                frame.set(localState, 1);
                ws.send(frame);
              }
            }
            window.setTimeout(() => {
              window.clearTimeout(fallbackTimeout);
              finishInitial(this.binding.toStudioState());
            }, 350);
            return;
          }

          if (msg.type === 'NTP_PONG') {
            const clientSendMs = Number(msg.clientSendMs);
            const nowMs = Date.now();
            this.lastNtpRttMs = Math.max(0, Math.round(nowMs - clientSendMs));
            this.ntp.addPong(
              clientSendMs,
              Number(msg.serverRecvMs),
              Number(msg.serverSendMs),
              nowMs
            );
            diagnostics.verbose('sync', 'ntp_pong', {
              offsetMs: Math.round(this.ntp.getOffsetMs()),
              rttMs: this.lastNtpRttMs,
            });
            return;
          }

          if (msg.type === 'TRANSPORT' && msg.payload) {
            const anchor = msg.payload as TransportAnchor;
            this.lastTransportAnchor = anchor;
            if (this.followTransport) {
              const effective = computeEffectiveTransportTime(
                anchor,
                this.ntp.getOffsetMs()
              );
              this.callbacks.onRemoteTransport(effective, anchor.state === 'playing');
            }
            return;
          }

          if (msg.type === 'AWARENESS' && msg.clientId && msg.payload) {
            const cid = String(msg.clientId);
            if (cid === this.clientId) {
              return;
            }
            const p = msg.payload as Partial<PeerPresence>;
            this.peers.set(cid, {
              clientId: cid,
              name: String(p.name ?? 'Collaborator'),
              color: String(p.color ?? '#7C9885'),
              playhead: Number(p.playhead ?? 0),
              selectedClipId: p.selectedClipId ? String(p.selectedClipId) : null,
              followTransport: Boolean(p.followTransport ?? true),
              role: p.role === 'edit' ? 'edit' : 'view',
              updatedAt: Date.now(),
            });
            this.emitPeers();
            return;
          }

          if (msg.type === 'PEER_LEFT' && msg.clientId) {
            this.peers.delete(String(msg.clientId));
            this.emitPeers();
          }
        };

        ws.onclose = (event) => {
          if (this.closed) {
            diagnostics.info('sync', 'room_ws_closed', {
              code: event.code,
              reason: event.reason || '',
              clean: event.wasClean,
            });
            this.callbacks.onConnectionChange('disconnected');
            return;
          }
          diagnostics.warn('sync', 'room_ws_reconnecting', {
            code: event.code,
            reason: event.reason || '',
            attempt: this.reconnectAttempt + 1,
          });
          this.callbacks.onConnectionChange('connecting');
          const delay = Math.min(8000, 600 * Math.pow(2, this.reconnectAttempt));
          this.reconnectAttempt += 1;
          this.reconnectTimer = window.setTimeout(openSocket, delay);
        };
      };

      openSocket();
    });
  }

  private emitPeers(): void {
    const now = Date.now();
    const list: PeerPresence[] = [];
    for (const [id, peer] of this.peers.entries()) {
      if (now - peer.updatedAt < 45000) {
        list.push(peer);
      } else {
        this.peers.delete(id);
      }
    }
    this.callbacks.onPeersChange(list);
  }

  private sendAwareness(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        type: 'AWARENESS',
        payload: {
          name: this.localName,
          color: this.localColor,
          playhead: this.localPlayhead,
          selectedClipId: this.localSelectedClipId,
          followTransport: this.followTransport,
          role: this.effectiveRole,
        },
      })
    );
  }

  private runNtpSync(): void {
    this.ntp.reset();
    window.clearInterval(this.ntpTimer);
    let sent = 0;
    const sendOne = () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || sent >= 4) {
        window.clearInterval(this.ntpTimer);
        return;
      }
      sent += 1;
      this.ws.send(JSON.stringify({ type: 'NTP_PING', clientSendMs: Date.now() }));
    };
    sendOne();
    this.ntpTimer = window.setInterval(sendOne, 180);
  }

  public async uploadBlobToRoom(blob: Blob, sha256: string): Promise<void> {
    if (this.effectiveRole !== 'edit') {
      return;
    }
    const cleanHash = sha256.toLowerCase();
    if (this.activeUploads.has(cleanHash)) {
      return;
    }
    this.activeUploads.add(cleanHash);
    try {
      const headers = {
        Authorization: `Bearer ${this.token}`,
        'X-Room-Mode': this.effectiveRole,
      };
      const headRes = await fetch(
        `${this.baseUrl}/api/rooms/${this.roomId}/blobs/${cleanHash}`,
        { method: 'HEAD', headers }
      );
      if (headRes.ok) {
        diagnostics.verbose('sync', 'r2_blob_head_hit', { sha256: cleanHash });
        const status: BlobSyncStatus = {
          sha256: cleanHash,
          state: 'ready',
          size: blob.size,
          mimeType: blob.type,
        };
        this.binding.setBlobStatus(status);
        return;
      }
      if (headRes.status !== 404) {
        diagnostics.warn('sync', 'r2_blob_head_status', {
          sha256: cleanHash,
          status: headRes.status,
        });
      }

      this.binding.setBlobStatus({
        sha256: cleanHash,
        state: 'uploading',
        size: blob.size,
        mimeType: blob.type,
      });
      this.blobProgress.set(cleanHash, 0.15);
      this.callbacks.onBlobTransferProgress(new Map(this.blobProgress));

      const presignRes = await fetch(
        `${this.baseUrl}/api/rooms/${this.roomId}/blobs/${cleanHash}/presign`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'PUT' }),
        }
      );

      let uploadOk = false;
      if (presignRes.ok) {
        const meta = (await presignRes.json()) as {
          presignedUrl?: string;
          directWorkerUrl?: string;
        };
        if (meta.presignedUrl) {
          const putRes = await fetch(meta.presignedUrl, {
            method: 'PUT',
            headers: { 'Content-Type': blob.type || 'application/octet-stream' },
            body: blob,
          });
          uploadOk = putRes.ok;
        }
      }

      if (!uploadOk) {
        const directRes = await fetch(
          `${this.baseUrl}/api/rooms/${this.roomId}/blobs/${cleanHash}`,
          {
            method: 'PUT',
            headers: {
              ...headers,
              'Content-Type': blob.type || 'application/octet-stream',
            },
            body: blob,
          }
        );
        uploadOk = directRes.ok;
      }

      this.blobProgress.delete(cleanHash);
      this.callbacks.onBlobTransferProgress(new Map(this.blobProgress));

      this.binding.setBlobStatus({
        sha256: cleanHash,
        state: uploadOk ? 'ready' : 'error',
        size: blob.size,
        mimeType: blob.type,
      });
      if (uploadOk) {
        diagnostics.info('sync', 'r2_blob_put_ok', { sha256: cleanHash, bytes: blob.size });
      } else {
        diagnostics.error('sync', 'r2_blob_put_failed', { sha256: cleanHash, bytes: blob.size });
      }
    } catch (err) {
      diagnostics.error('sync', 'r2_blob_put_error', {
        sha256: cleanHash,
        error: err instanceof Error ? err.message : String(err),
      });
      this.blobProgress.delete(cleanHash);
      this.callbacks.onBlobTransferProgress(new Map(this.blobProgress));
      this.binding.setBlobStatus({
        sha256: cleanHash,
        state: 'error',
        size: blob.size,
        mimeType: blob.type,
      });
    } finally {
      this.activeUploads.delete(cleanHash);
    }
  }

  public async reconcileClipsMedia(clips: Clip[]): Promise<void> {
    const statuses = this.binding.getBlobStatuses();
    for (const clip of clips) {
      const sha = clip.contentHash?.toLowerCase();
      if (!sha) {
        continue;
      }
      const localExists = await hasBlobByHash(sha);
      if (localExists) {
        if (this.effectiveRole === 'edit') {
          const st = statuses.get(sha);
          if (!st || st.state === 'error') {
            const localBlob = await readBlobByHash(sha, clip.opfsFileName);
            if (localBlob) {
              void this.uploadBlobToRoom(localBlob, sha);
            }
          }
        }
        continue;
      }

      const remoteStatus = statuses.get(sha);
      if (remoteStatus && remoteStatus.state === 'uploading') {
        continue;
      }

      if (!this.activeDownloads.has(sha)) {
        void this.downloadBlobFromRoom(sha, clip.opfsFileName, remoteStatus?.mimeType);
      }
    }
  }

  private async downloadBlobFromRoom(
    sha256: string,
    opfsFileName: string,
    mimeType?: string
  ): Promise<void> {
    this.activeDownloads.add(sha256);
    this.blobProgress.set(sha256, 0.05);
    this.callbacks.onBlobTransferProgress(new Map(this.blobProgress));
    try {
      const headers = {
        Authorization: `Bearer ${this.token}`,
        'X-Room-Mode': this.effectiveRole,
      };
      let res = await fetch(
        `${this.baseUrl}/api/rooms/${this.roomId}/blobs/${sha256}`,
        { method: 'GET', headers }
      );
      if (!res.ok) {
        const presignRes = await fetch(
          `${this.baseUrl}/api/rooms/${this.roomId}/blobs/${sha256}/presign`,
          {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ method: 'GET' }),
          }
        );
        if (presignRes.ok) {
          const info = (await presignRes.json()) as { presignedUrl?: string };
          if (info.presignedUrl) {
            res = await fetch(info.presignedUrl);
          }
        }
      }
      if (!res.ok) {
        diagnostics.error('sync', 'r2_blob_get_failed', {
          sha256,
          status: res.status,
        });
        return;
      }

      const total = Number(res.headers.get('Content-Length') ?? '0');
      const reader = res.body?.getReader();
      let blob: Blob;
      if (reader) {
        const chunks: BlobPart[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (value) {
            chunks.push(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
            received += value.byteLength;
            if (total > 0) {
              this.blobProgress.set(sha256, Math.min(0.99, received / total));
              this.callbacks.onBlobTransferProgress(new Map(this.blobProgress));
            }
          }
        }
        blob = new Blob(chunks, {
          type: mimeType || res.headers.get('Content-Type') || 'video/webm',
        });
      } else {
        const raw = await res.blob();
        blob = mimeType ? new Blob([raw], { type: mimeType }) : raw;
      }

      await writeBlobByHash(blob, sha256);
      diagnostics.info('sync', 'r2_blob_get_ok', { sha256, bytes: blob.size });
      this.callbacks.onBlobReadyLocally(opfsFileName, sha256);
    } catch (err) {
      diagnostics.error('sync', 'r2_blob_get_error', {
        sha256,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.activeDownloads.delete(sha256);
      this.blobProgress.delete(sha256);
      this.callbacks.onBlobTransferProgress(new Map(this.blobProgress));
    }
  }

  public disconnect(): void {
    this.closed = true;
    window.clearTimeout(this.reconnectTimer);
    window.clearInterval(this.ntpTimer);
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client disconnect');
      } catch {
        undefined;
      }
      this.ws = null;
    }
    this.binding.destroy();
  }
}
