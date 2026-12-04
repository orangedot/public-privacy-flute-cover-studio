import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import type {
  Clip,
  LayoutMode,
  LoopRegion,
  ProjectMeta,
  StageAutomationEvent,
  StudioState,
  TimelineMarker,
  Track,
} from '../types/studio.ts';

export const LOCAL_YJS_ORIGIN = 'local-studio-edit';

export interface BlobSyncStatus {
  sha256: string;
  state: 'uploading' | 'ready' | 'error';
  size?: number;
  mimeType?: string;
}

function syncRecordMap<T extends { id: string }>(
  ymap: Y.Map<T>,
  items: T[]
): void {
  const nextMap = new Map(items.map((item) => [item.id, item]));
  for (const existingKey of Array.from(ymap.keys())) {
    if (!nextMap.has(existingKey)) {
      ymap.delete(existingKey);
    }
  }
  for (const [id, item] of nextMap.entries()) {
    const prev = ymap.get(id);
    if (!prev || JSON.stringify(prev) !== JSON.stringify(item)) {
      ymap.set(id, item);
    }
  }
}

export class YjsStudioBinding {
  public readonly doc: Y.Doc;
  public readonly projectMeta: Y.Map<unknown>;
  public readonly tracks: Y.Map<Track>;
  public readonly clips: Y.Map<Clip>;
  public readonly markers: Y.Map<TimelineMarker>;
  public readonly stageAutomation: Y.Map<StageAutomationEvent>;
  public readonly blobStatus: Y.Map<BlobSyncStatus>;
  public readonly undoManager: Y.UndoManager;

  private persistence: IndexeddbPersistence | null = null;
  private onStateCallbacks = new Set<(state: StudioState) => void>();
  private onLocalUpdateCallbacks = new Set<(update: Uint8Array) => void>();
  private onBlobStatusCallbacks = new Set<(statuses: Map<string, BlobSyncStatus>) => void>();

  constructor(roomId: string, enablePersistence = true) {
    this.doc = new Y.Doc();
    this.projectMeta = this.doc.getMap('projectMeta');
    this.tracks = this.doc.getMap<Track>('tracks');
    this.clips = this.doc.getMap<Clip>('clips');
    this.markers = this.doc.getMap<TimelineMarker>('markers');
    this.stageAutomation = this.doc.getMap<StageAutomationEvent>('stageAutomation');
    this.blobStatus = this.doc.getMap<BlobSyncStatus>('blobStatus');

    this.undoManager = new Y.UndoManager(
      [this.projectMeta, this.tracks, this.clips, this.markers, this.stageAutomation],
      {
        trackedOrigins: new Set([LOCAL_YJS_ORIGIN]),
        captureTimeout: 400,
      }
    );

    if (enablePersistence && typeof indexedDB !== 'undefined') {
      this.persistence = new IndexeddbPersistence(`flute-chain-yjs-${roomId}`, this.doc);
    }

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === LOCAL_YJS_ORIGIN || origin === this.undoManager) {
        for (const cb of this.onLocalUpdateCallbacks) {
          cb(update);
        }
      }
      const next = this.toStudioState();
      if (next) {
        for (const cb of this.onStateCallbacks) {
          cb(next);
        }
      }
    });

    this.blobStatus.observe(() => {
      const map = new Map<string, BlobSyncStatus>();
      this.blobStatus.forEach((v, k) => map.set(k, v));
      for (const cb of this.onBlobStatusCallbacks) {
        cb(map);
      }
    });
  }

  public async waitForLocalPersistence(): Promise<void> {
    if (!this.persistence) {
      return;
    }
    await this.persistence.whenSynced;
  }

  public onStateChange(cb: (state: StudioState) => void): () => void {
    this.onStateCallbacks.add(cb);
    return () => this.onStateCallbacks.delete(cb);
  }

  public onLocalUpdate(cb: (update: Uint8Array) => void): () => void {
    this.onLocalUpdateCallbacks.add(cb);
    return () => this.onLocalUpdateCallbacks.delete(cb);
  }

  public onBlobStatusChange(
    cb: (statuses: Map<string, BlobSyncStatus>) => void
  ): () => void {
    this.onBlobStatusCallbacks.add(cb);
    return () => this.onBlobStatusCallbacks.delete(cb);
  }

  public applyRemoteUpdate(update: Uint8Array): void {
    Y.applyUpdate(this.doc, update, 'remote-sync');
  }

  public getEncodedState(): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc);
  }

  public isEmpty(): boolean {
    return (
      this.tracks.size === 0 &&
      this.clips.size === 0 &&
      !this.projectMeta.has('title')
    );
  }

  public applyLocalState(state: StudioState): void {
    this.doc.transact(() => {
      this.setProjectField('id', state.project.id);
      this.setProjectField('title', state.project.title);
      this.setProjectField('layoutMode', state.project.layoutMode);
      this.setProjectField('masterVolume', state.project.masterVolume);
      this.setProjectField('seeded', state.project.seeded);
      this.setProjectField('updatedAt', state.project.updatedAt);
      if (state.project.loopRegion) {
        this.setProjectField('loopRegion', state.project.loopRegion);
      }
      syncRecordMap(this.tracks, state.tracks);
      syncRecordMap(this.clips, state.clips);
      syncRecordMap(this.markers, state.markers ?? []);
      syncRecordMap(this.stageAutomation, state.stageAutomation ?? []);
    }, LOCAL_YJS_ORIGIN);
  }

  private setProjectField(key: string, value: unknown): void {
    const prev = this.projectMeta.get(key);
    if (JSON.stringify(prev) !== JSON.stringify(value)) {
      this.projectMeta.set(key, value);
    }
  }

  public setBlobStatus(status: BlobSyncStatus): void {
    this.doc.transact(() => {
      this.blobStatus.set(status.sha256, status);
    }, LOCAL_YJS_ORIGIN);
  }

  public getBlobStatuses(): Map<string, BlobSyncStatus> {
    const map = new Map<string, BlobSyncStatus>();
    this.blobStatus.forEach((v, k) => map.set(k, v));
    return map;
  }

  public toStudioState(): StudioState | null {
    if (this.isEmpty()) {
      return null;
    }
    const project: ProjectMeta = {
      id: String(this.projectMeta.get('id') ?? 'default'),
      title: String(this.projectMeta.get('title') ?? 'Shared Public Privacy #1 Room'),
      layoutMode: (this.projectMeta.get('layoutMode') as LayoutMode) ?? 'auto',
      masterVolume: Number(this.projectMeta.get('masterVolume') ?? 0.9),
      seeded: Boolean(this.projectMeta.get('seeded') ?? true),
      updatedAt: Number(this.projectMeta.get('updatedAt') ?? Date.now()),
      loopRegion: (this.projectMeta.get('loopRegion') as LoopRegion | undefined) ?? {
        enabled: false,
        inSec: 0,
        outSec: 16,
      },
    };

    const tracks: Track[] = [];
    this.tracks.forEach((t) => tracks.push(t));
    tracks.sort((a, b) => a.order - b.order);

    const clips: Clip[] = [];
    this.clips.forEach((c) => clips.push(c));

    const markers: TimelineMarker[] = [];
    this.markers.forEach((m) => markers.push(m));
    markers.sort((a, b) => a.timeSec - b.timeSec);

    const stageAutomation: StageAutomationEvent[] = [];
    this.stageAutomation.forEach((e) => stageAutomation.push(e));
    stageAutomation.sort((a, b) => a.timeSec - b.timeSec);

    return { project, tracks, clips, markers, stageAutomation };
  }

  public canUndo(): boolean {
    return this.undoManager.canUndo();
  }

  public canRedo(): boolean {
    return this.undoManager.canRedo();
  }

  public undo(): StudioState | null {
    if (!this.undoManager.canUndo()) {
      return null;
    }
    this.undoManager.undo();
    return this.toStudioState();
  }

  public redo(): StudioState | null {
    if (!this.undoManager.canRedo()) {
      return null;
    }
    this.undoManager.redo();
    return this.toStudioState();
  }

  public destroy(): void {
    this.undoManager.destroy();
    void this.persistence?.destroy();
    this.doc.destroy();
  }
}
