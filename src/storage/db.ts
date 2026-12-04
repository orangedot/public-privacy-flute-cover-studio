import type {
  Clip,
  ProjectMeta,
  StageAutomationEvent,
  StudioState,
  TimelineMarker,
  Track,
} from '../types/studio';
import { diagnostics } from '../utils/diagnostics.ts';

const DB_NAME = 'flute-chain-studio-db';
const DB_VERSION = 2;
const STORE_PROJECT = 'project';
const STORE_TRACKS = 'tracks';
const STORE_CLIPS = 'clips';
const STORE_MARKERS = 'markers';
const STORE_STAGE_AUTOMATION = 'stage_automation';

const DEFAULT_PROJECT: ProjectMeta = {
  id: 'default',
  title: 'Breath & Resonance — Chain Piece No. 1',
  layoutMode: 'auto',
  masterVolume: 0.9,
  seeded: false,
  updatedAt: Date.now(),
  loopRegion: { enabled: false, inSec: 0, outSec: 16 },
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_PROJECT)) {
        db.createObjectStore(STORE_PROJECT, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_TRACKS)) {
        db.createObjectStore(STORE_TRACKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CLIPS)) {
        db.createObjectStore(STORE_CLIPS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_MARKERS)) {
        db.createObjectStore(STORE_MARKERS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_STAGE_AUTOMATION)) {
        db.createObjectStore(STORE_STAGE_AUTOMATION, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      diagnostics.error('storage', 'studio_db_open_failed', {
        error: request.error?.message ?? 'IndexedDB open error',
      });
      reject(request.error);
    };
  });
}

function txPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      diagnostics.error('storage', 'studio_db_open_failed', {
        error: request.error?.message ?? 'IndexedDB open error',
      });
      reject(request.error);
    };
  });
}

function waitTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function loadStudioState(): Promise<StudioState> {
  const db = await openDatabase();
  const tx = db.transaction(
    [STORE_PROJECT, STORE_TRACKS, STORE_CLIPS, STORE_MARKERS, STORE_STAGE_AUTOMATION],
    'readonly'
  );
  const project = await txPromise<ProjectMeta | undefined>(
    tx.objectStore(STORE_PROJECT).get('default')
  );
  const tracks = await txPromise<Track[]>(tx.objectStore(STORE_TRACKS).getAll());
  const clips = await txPromise<Clip[]>(tx.objectStore(STORE_CLIPS).getAll());
  const markers = await txPromise<TimelineMarker[]>(
    tx.objectStore(STORE_MARKERS).getAll()
  );
  const stageAutomation = await txPromise<StageAutomationEvent[]>(
    tx.objectStore(STORE_STAGE_AUTOMATION).getAll()
  );
  db.close();

  const sortedTracks = [...tracks]
    .map((track) => ({
      ...track,
      stageRole: track.stageRole ?? 'collage',
    }))
    .sort((a, b) => a.order - b.order);
  const normalizedClips = clips.map((clip) => ({
    ...clip,
    fadeIn: clip.fadeIn ?? 0,
    fadeOut: clip.fadeOut ?? 0,
  }));
  const sortedMarkers = [...markers].sort((a, b) => a.timeSec - b.timeSec);
  const sortedAutomation = [...stageAutomation].sort((a, b) => a.timeSec - b.timeSec);

  return {
    project: {
      ...(project ?? { ...DEFAULT_PROJECT, updatedAt: Date.now() }),
      loopRegion: project?.loopRegion ?? { enabled: false, inSec: 0, outSec: 16 },
    },
    tracks: sortedTracks,
    clips: normalizedClips,
    markers: sortedMarkers,
    stageAutomation: sortedAutomation,
  };
}

export async function saveProjectMeta(project: ProjectMeta): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_PROJECT, 'readwrite');
  tx.objectStore(STORE_PROJECT).put({ ...project, updatedAt: Date.now() });
  await waitTransaction(tx);
  db.close();
}

export async function saveTrack(track: Track): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_TRACKS, 'readwrite');
  tx.objectStore(STORE_TRACKS).put(track);
  await waitTransaction(tx);
  db.close();
}

export async function deleteTrackRecord(trackId: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_TRACKS, 'readwrite');
  tx.objectStore(STORE_TRACKS).delete(trackId);
  await waitTransaction(tx);
  db.close();
}

export async function saveClip(clip: Clip): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_CLIPS, 'readwrite');
  tx.objectStore(STORE_CLIPS).put(clip);
  await waitTransaction(tx);
  db.close();
}

export async function deleteClipRecord(clipId: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_CLIPS, 'readwrite');
  tx.objectStore(STORE_CLIPS).delete(clipId);
  await waitTransaction(tx);
  db.close();
}

export async function saveMarkers(markers: TimelineMarker[]): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_MARKERS, 'readwrite');
  const store = tx.objectStore(STORE_MARKERS);
  store.clear();
  for (const m of markers) {
    store.put(m);
  }
  await waitTransaction(tx);
  db.close();
}

export async function saveStageAutomation(events: StageAutomationEvent[]): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_STAGE_AUTOMATION, 'readwrite');
  const store = tx.objectStore(STORE_STAGE_AUTOMATION);
  store.clear();
  for (const ev of events) {
    store.put(ev);
  }
  await waitTransaction(tx);
  db.close();
}

export async function replaceFullState(state: StudioState): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(
    [STORE_PROJECT, STORE_TRACKS, STORE_CLIPS, STORE_MARKERS, STORE_STAGE_AUTOMATION],
    'readwrite'
  );
  const projectStore = tx.objectStore(STORE_PROJECT);
  const tracksStore = tx.objectStore(STORE_TRACKS);
  const clipsStore = tx.objectStore(STORE_CLIPS);
  const markersStore = tx.objectStore(STORE_MARKERS);
  const automationStore = tx.objectStore(STORE_STAGE_AUTOMATION);

  projectStore.clear();
  tracksStore.clear();
  clipsStore.clear();
  markersStore.clear();
  automationStore.clear();

  projectStore.put({ ...state.project, updatedAt: Date.now() });
  for (const track of state.tracks) {
    tracksStore.put(track);
  }
  for (const clip of state.clips) {
    clipsStore.put(clip);
  }
  for (const marker of state.markers ?? []) {
    markersStore.put(marker);
  }
  for (const ev of state.stageAutomation ?? []) {
    automationStore.put(ev);
  }

  await waitTransaction(tx);
  db.close();
}

export async function clearStudioDatabase(): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(
    [STORE_PROJECT, STORE_TRACKS, STORE_CLIPS, STORE_MARKERS, STORE_STAGE_AUTOMATION],
    'readwrite'
  );
  tx.objectStore(STORE_PROJECT).clear();
  tx.objectStore(STORE_TRACKS).clear();
  tx.objectStore(STORE_CLIPS).clear();
  tx.objectStore(STORE_MARKERS).clear();
  tx.objectStore(STORE_STAGE_AUTOMATION).clear();
  await waitTransaction(tx);
  db.close();
  diagnostics.info('storage', 'studio_db_cleared');
}
