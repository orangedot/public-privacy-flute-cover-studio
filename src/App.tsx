import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Activity,
  Download,
  ExternalLink,
  FileCode2,
  FileDown,
  HelpCircle,
  Info,
  Monitor as MonitorIcon,
  Moon,
  MoreHorizontal,
  PanelRight,
  Plus,
  Radio,
  RotateCcw,
  Share2,
  Sparkles,
  Sun,
} from 'lucide-react';
import { AddTakeModal } from './components/AddTakeModal';
import { DiagnosticsModal } from './components/DiagnosticsModal';
import { ExportModal } from './components/ExportModal';
import { ImportFcpxmlModal } from './components/ImportFcpxmlModal';
import { Inspector } from './components/Inspector';
import { Monitor, TransportBar } from './components/Monitor';
import { ShareRoomModal } from './components/ShareRoomModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { Timeline } from './components/Timeline';
import { evaluateStageAutomation } from './engine/compositor';
import { exportFcpxml } from './engine/fcpxmlExporter';
import type { FcpParsedProject } from './engine/fcpxmlParser';
import { LocalHistoryManager } from './engine/history';
import { LATENCY_OFFSET_STORAGE_KEY } from './engine/recorderEngine';
import { seedDemoChain, shouldSuppressAutoSeed } from './engine/seedGenerator';
import { StudioEngine } from './engine/studioEngine';
import { clearWaveformCache, type StoredWaveform } from './engine/waveform';
import {
  clearStudioDatabase,
  deleteClipRecord,
  deleteTrackRecord,
  loadStudioState,
  replaceFullState,
  saveClip,
  saveMarkers,
  saveProjectMeta,
  saveStageAutomation,
  saveTrack,
} from './storage/db';
import {
  clearOpfsFiles,
  deleteOpfsFile,
  readBlobByHash,
  readOpfsFile,
  writeBlobByHash,
} from './storage/opfs';
import {
  RoomClient,
  createRoomOnWorker,
  getDefaultSyncBaseUrl,
  type PeerPresence,
  type SyncConnectionState,
} from './sync/roomClient';
import {
  buildRoomShareUrl,
  generateRoomSecrets,
  parseRoomLocation,
  type RoomAccessMode,
} from './sync/roomCrypto';
import type {
  Clip,
  LayoutMode,
  LoopRegion,
  StageAutomationEvent,
  StudioState,
  TimelineMarker,
  Track,
} from './types/studio';
import {
  applyThemePreference,
  getSystemPrefersDark,
  readThemePreference,
  resolveTheme,
  type ResolvedTheme,
  type ThemePreference,
} from './utils/theme';
import { computeMultiClipMove, reorderTracks } from './utils/timelineHelpers';
import { isEditableTarget, matchShortcut } from './utils/shortcuts';
import { diagnostics } from './utils/diagnostics';

const TRACK_COLORS = ['#C8D7C2', '#E4C8BA', '#C5D5E4', '#DFD3B8', '#D3C9DE'];
const MARKER_COLORS = ['#DCE5D5', '#E8D8C8', '#D5DFE8', '#E4D8E8', '#E9DFC0'];
const SYNC_URL_STORAGE_KEY = 'flute-chain-sync-url';
const PEER_NAME_STORAGE_KEY = 'flute-chain-peer-name';
const SPLIT_PCT_STORAGE_KEY = 'flute-chain-split-pct';

function clampSplitPct(value: number): number {
  return Math.max(22, Math.min(72, value));
}

function readStoredSplitPct(): number {
  try {
    const raw = localStorage.getItem(SPLIT_PCT_STORAGE_KEY);
    if (!raw) {
      return 46;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampSplitPct(parsed) : 46;
  } catch {
    return 46;
  }
}

function readStoredString(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

export function App() {
  const engineRef = useRef<StudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new StudioEngine();
  }

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const monitorContainerRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const historyRef = useRef(new LocalHistoryManager<StudioState>(80));
  const dragBatchActiveRef = useRef(false);
  const roomClientRef = useRef<RoomClient | null>(null);
  const applyingRemoteRef = useRef(false);
  const lastAwarenessSentRef = useRef(0);

  const [state, setState] = useState<StudioState | null>(null);
  const [historyTick, setHistoryTick] = useState(0);
  const [waveforms, setWaveforms] = useState<Map<string, StoredWaveform>>(new Map());
  const [seedingStatus, setSeedingStatus] = useState<{
    label: string;
    ratio: number;
  } | null>(null);

  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [selectedStageEventId, setSelectedStageEventId] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showAboutPiece, setShowAboutPiece] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showDiagnosticsModal, setShowDiagnosticsModal] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const diagSnap = useSyncExternalStore(diagnostics.subscribe, diagnostics.getSnapshot);
  const [confirmResetDemo, setConfirmResetDemo] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [viewMode, setViewMode] = useState<'studio' | 'stage'>(() => {
    const parsed =
      typeof window !== 'undefined'
        ? parseRoomLocation(window.location.search, window.location.hash)
        : null;
    return parsed?.mode === 'view' ? 'stage' : 'studio';
  });
  const [splitPct, setSplitPct] = useState<number>(() => readStoredSplitPct());
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [pxPerSec, setPxPerSec] = useState(22);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const clipboardClipsRef = useRef<Clip[]>([]);
  const [isMonitorFullscreen, setIsMonitorFullscreen] = useState(false);
  const [themePref, setThemePref] = useState<ThemePreference>(() => readThemePreference());
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    resolveTheme(readThemePreference(), getSystemPrefersDark())
  );

  useEffect(() => {
    diagnostics.installGlobalListeners();
  }, []);

  useEffect(() => {
    const handleFsChange = () => {
      setIsMonitorFullscreen(
        Boolean(monitorContainerRef.current && document.fullscreenElement === monitorContainerRef.current)
      );
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  useEffect(() => {
    if (!showMoreMenu) {
      setConfirmResetDemo(false);
      return;
    }
    const handleOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowMoreMenu(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [showMoreMenu]);

  useEffect(() => {
    if (!draggingSplit) {
      return;
    }
    const handleMove = (e: MouseEvent) => {
      const el = workspaceRef.current;
      if (!el) {
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) {
        return;
      }
      const pct = clampSplitPct(((e.clientY - rect.top) / rect.height) * 100);
      setSplitPct(pct);
      try {
        localStorage.setItem(SPLIT_PCT_STORAGE_KEY, String(Math.round(pct * 10) / 10));
      } catch {
        undefined;
      }
    };
    const handleUp = () => setDraggingSplit(false);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [draggingSplit]);

  const toggleMonitorFullscreen = useCallback(async () => {
    const el = monitorContainerRef.current;
    if (!el) {
      return;
    }
    if (document.fullscreenElement === el) {
      await document.exitFullscreen();
    } else {
      await el.requestFullscreen();
    }
  }, []);

  useEffect(() => {
    setResolvedTheme(applyThemePreference(themePref));
    if (themePref !== 'system' || typeof window === 'undefined' || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleMediaChange = () => {
      setResolvedTheme(applyThemePreference('system'));
    };
    mq.addEventListener('change', handleMediaChange);
    return () => {
      mq.removeEventListener('change', handleMediaChange);
    };
  }, [themePref]);

  const [activeRoom, setActiveRoom] = useState<{
    roomId: string;
    token: string;
    mode: RoomAccessMode;
    baseUrl: string;
  } | null>(null);
  const [syncConnection, setSyncConnection] =
    useState<SyncConnectionState>('disconnected');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [peers, setPeers] = useState<PeerPresence[]>([]);
  const [blobTransfers, setBlobTransfers] = useState<Map<string, number>>(new Map());
  const [followTransport, setFollowTransport] = useState(true);
  const [localPeerName, setLocalPeerName] = useState(() =>
    readStoredString(PEER_NAME_STORAGE_KEY, 'Flutist')
  );

  useEffect(() => {
    diagnostics.registerRuntimeContextProvider(() => {
      const current = state;
      const engine = engineRef.current;
      const audioDiag = engine?.getAudioDiagnostics();
      const stageEval = current
        ? evaluateStageAutomation(
            current.stageAutomation ?? [],
            current.project.layoutMode,
            engine?.getPlayhead() ?? playhead
          )
        : null;
      const ntpStats = roomClientRef.current?.getNtpStats();
      let latencyOffsetMs = 0;
      try {
        latencyOffsetMs = Number(localStorage.getItem(LATENCY_OFFSET_STORAGE_KEY) ?? '0') || 0;
      } catch {
        latencyOffsetMs = 0;
      }
      return {
        engineState: !current ? 'idle' : isPlaying ? 'playing' : 'paused',
        audioCtxState: audioDiag?.state ?? 'uninitialized',
        audioSampleRate: audioDiag?.sampleRate ?? 0,
        audioBaseLatency: audioDiag?.baseLatency ?? 0,
        audioOutputLatency: audioDiag?.outputLatency ?? 0,
        trackCount: current?.tracks.length ?? 0,
        activeTrackCount: current ? current.tracks.filter((t) => !t.muted).length : 0,
        clipCount: current?.clips.length ?? 0,
        layoutMode: current?.project.layoutMode ?? 'auto',
        displacementPct: stageEval ? Math.round(stageEval.displacement * 100) : 0,
        pcmCacheMb: Number(
          ((engine?.getAudioBufferCache().getTotalCachedBytes() ?? 0) / (1024 * 1024)).toFixed(2)
        ),
        syncMode: activeRoom ? activeRoom.mode : 'local',
        syncStatus: syncConnection,
        roomId: activeRoom?.roomId ?? null,
        ntpOffsetMs: ntpStats ? ntpStats.offsetMs : null,
        ntpRttMs: ntpStats ? ntpStats.rttMs : null,
        latencyOffsetMs,
        activeTheme: `${themePref} (${resolvedTheme})`,
      };
    });
  }, [activeRoom, isPlaying, playhead, resolvedTheme, state, syncConnection, themePref]);

  const attachRoomClient = useCallback(
    async (
      params: {
        roomId: string;
        token: string;
        mode: RoomAccessMode;
        baseUrl: string;
        localName: string;
      },
      initialSeed?: StudioState
    ): Promise<StudioState | null> => {
      roomClientRef.current?.disconnect();
      const client = new RoomClient({
        roomId: params.roomId,
        token: params.token,
        mode: params.mode,
        baseUrl: params.baseUrl,
        localName: params.localName,
        callbacks: {
          onConnectionChange: (status, err) => {
            setSyncConnection(status);
            setSyncError(err ?? null);
          },
          onRemoteState: (remoteState) => {
            applyingRemoteRef.current = true;
            setState(remoteState);
            setHistoryTick((t) => t + 1);
            window.setTimeout(() => {
              applyingRemoteRef.current = false;
            }, 0);
          },
          onRemoteTransport: (effectivePlayhead, shouldPlay) => {
            const eng = engineRef.current;
            if (!eng) {
              return;
            }
            eng.seek(effectivePlayhead);
            if (shouldPlay && !eng.isPlaying()) {
              void eng.play();
            } else if (!shouldPlay && eng.isPlaying()) {
              eng.pause();
            }
          },
          onPeersChange: (nextPeers) => setPeers(nextPeers),
          onBlobTransferProgress: (map) => setBlobTransfers(map),
          onBlobReadyLocally: (opfsFileName, sha256) => {
            engineRef.current?.notifyBlobAvailable(opfsFileName, sha256);
          },
        },
      });
      roomClientRef.current = client;
      setActiveRoom({
        roomId: params.roomId,
        token: params.token,
        mode: params.mode,
        baseUrl: params.baseUrl,
      });
      if (params.mode === 'view') {
        setViewMode('stage');
      }
      setFollowTransport(true);
      return await client.connect(initialSeed);
    },
    []
  );

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) {
      return;
    }
    engine.attachCanvas(canvasRef.current);
    engine.setCallbacks(
      (timeSec) => setPlayhead(timeSec),
      (playing) => setIsPlaying(playing),
      (nextWaveforms) => setWaveforms(nextWaveforms)
    );

    let active = true;
    const boot = async () => {
      const parsedRoom = parseRoomLocation(
        window.location.search,
        window.location.hash
      );
      const suppressSeed = shouldSuppressAutoSeed(window.location.search);

      if (parsedRoom) {
        setSeedingStatus({ label: `Joining room ${parsedRoom.roomId}…`, ratio: 0.4 });
        const syncBaseUrl = readStoredString(
          SYNC_URL_STORAGE_KEY,
          getDefaultSyncBaseUrl()
        );
        const syncedState = await attachRoomClient({
          roomId: parsedRoom.roomId,
          token: parsedRoom.token,
          mode: parsedRoom.mode,
          baseUrl: syncBaseUrl,
          localName: readStoredString(PEER_NAME_STORAGE_KEY, 'Flutist'),
        });
        if (!active) {
          return;
        }
        setSeedingStatus(null);
        setState(
          syncedState ?? {
            project: {
              id: 'default',
              title: 'Shared Public Privacy #1 Room',
              layoutMode: 'auto',
              masterVolume: 0.9,
              seeded: true,
              updatedAt: Date.now(),
              loopRegion: { enabled: false, inSec: 0, outSec: 16 },
            },
            tracks: [],
            clips: [],
            markers: [],
            stageAutomation: [],
          }
        );
        return;
      }

      const loaded = await loadStudioState();
      if (!active) {
        return;
      }
      let needsSeed = !loaded.project.seeded && !suppressSeed;
      if (
        !needsSeed &&
        !suppressSeed &&
        loaded.project.seeded &&
        loaded.clips.length > 0 &&
        loaded.clips.every((c) => c.id.startsWith('seed-'))
      ) {
        const firstSeed = loaded.clips[0];
        const firstBlob = firstSeed.contentHash
          ? await readBlobByHash(firstSeed.contentHash, firstSeed.opfsFileName)
          : await readOpfsFile(firstSeed.opfsFileName);
        if (!firstBlob || firstBlob.size === 0) {
          needsSeed = true;
          await clearOpfsFiles();
        }
      }
      if (needsSeed) {
        setSeedingStatus({ label: 'Preparing Public Privacy #1 Flute Cover Studio…', ratio: 0 });
        const seeded = await seedDemoChain((label, ratio) => {
          if (active) {
            setSeedingStatus({ label, ratio });
          }
        });
        if (!active) {
          return;
        }
        setSeedingStatus(null);
        setState(seeded);
      } else {
        setState(loaded);
      }
    };

    void boot();

    return () => {
      active = false;
      roomClientRef.current?.disconnect();
      roomClientRef.current = null;
      engine.dispose();
    };
  }, [attachRoomClient]);

  useEffect(() => {
    if (!state || !engineRef.current) {
      return;
    }
    engineRef.current.attachCanvas(canvasRef.current);
    engineRef.current.syncState(
      state.tracks,
      state.clips,
      state.project.layoutMode,
      state.project.masterVolume,
      state.stageAutomation ?? [],
      state.project.loopRegion
    );
    const client = roomClientRef.current;
    if (client && client.getRole() === 'edit' && !applyingRemoteRef.current) {
      client.binding.applyLocalState(state);
    }
  }, [state]);

  const primarySelectedClipId = selectedClipIds[0] ?? null;

  useEffect(() => {
    const client = roomClientRef.current;
    if (!client) {
      return;
    }
    const now = performance.now();
    if (now - lastAwarenessSentRef.current >= 140) {
      lastAwarenessSentRef.current = now;
      client.updateLocalAwareness(playhead, primarySelectedClipId);
    }
  }, [playhead, primarySelectedClipId]);

  const recordHistorySnapshot = useCallback((snapshot: StudioState) => {
    if (roomClientRef.current) {
      return;
    }
    historyRef.current.record(snapshot);
    setHistoryTick((t) => t + 1);
  }, []);

  const handleBeginEdit = useCallback(() => {
    if (!state) {
      return;
    }
    dragBatchActiveRef.current = true;
    recordHistorySnapshot(state);
  }, [state, recordHistorySnapshot]);

  const handleEndEdit = useCallback(() => {
    dragBatchActiveRef.current = false;
  }, []);

  const handleUndo = useCallback(() => {
    const client = roomClientRef.current;
    if (client) {
      if (client.getRole() !== 'edit') {
        return;
      }
      const prev = client.binding.undo();
      if (prev) {
        applyingRemoteRef.current = true;
        setState(prev);
        setHistoryTick((t) => t + 1);
        window.setTimeout(() => {
          applyingRemoteRef.current = false;
        }, 0);
      }
      return;
    }
    setState((curr) => {
      if (!curr) {
        return curr;
      }
      const prev = historyRef.current.undo(curr);
      if (!prev) {
        return curr;
      }
      setHistoryTick((t) => t + 1);
      void replaceFullState(prev);
      return prev;
    });
  }, []);

  const handleRedo = useCallback(() => {
    const client = roomClientRef.current;
    if (client) {
      if (client.getRole() !== 'edit') {
        return;
      }
      const next = client.binding.redo();
      if (next) {
        applyingRemoteRef.current = true;
        setState(next);
        setHistoryTick((t) => t + 1);
        window.setTimeout(() => {
          applyingRemoteRef.current = false;
        }, 0);
      }
      return;
    }
    setState((curr) => {
      if (!curr) {
        return curr;
      }
      const next = historyRef.current.redo(curr);
      if (!next) {
        return curr;
      }
      setHistoryTick((t) => t + 1);
      void replaceFullState(next);
      return next;
    });
  }, []);

  const togglePlay = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) {
      return;
    }
    const client = roomClientRef.current;
    if (engine.isPlaying()) {
      engine.pause();
      if (client && client.isFollowingTransport() && client.getRole() === 'edit') {
        client.broadcastTransport(false, engine.getPlayhead());
      }
    } else {
      const startAt = engine.getPlayhead();
      void engine.play().then(() => {
        if (client && client.isFollowingTransport() && client.getRole() === 'edit') {
          client.broadcastTransport(true, startAt);
        }
      });
    }
  }, []);

  const handleSeek = useCallback((timeSec: number) => {
    const engine = engineRef.current;
    if (!engine) {
      return;
    }
    engine.seek(timeSec);
    const client = roomClientRef.current;
    if (client && client.isFollowingTransport() && client.getRole() === 'edit') {
      client.broadcastTransport(engine.isPlaying(), timeSec);
    }
  }, []);

  const handleStop = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) {
      return;
    }
    engine.stop();
    const client = roomClientRef.current;
    if (client && client.isFollowingTransport() && client.getRole() === 'edit') {
      client.broadcastTransport(false, 0);
    }
  }, []);

  const handleAddMarkerAt = useCallback(
    (timeSec: number) => {
      setState((prev) => {
        if (!prev) {
          return prev;
        }
        recordHistorySnapshot(prev);
        const existing = prev.markers ?? [];
        const newMarker: TimelineMarker = {
          id: `marker-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          timeSec: Number(Math.max(0, timeSec).toFixed(2)),
          label: `Cue ${existing.length + 1}`,
          color: MARKER_COLORS[existing.length % MARKER_COLORS.length],
        };
        const nextMarkers = [...existing, newMarker].sort((a, b) => a.timeSec - b.timeSec);
        void saveMarkers(nextMarkers);
        return { ...prev, markers: nextMarkers };
      });
    },
    [recordHistorySnapshot]
  );

  const handleUpdateLoopRegion = useCallback(
    (region: LoopRegion) => {
      setState((prev) => {
        if (!prev) {
          return prev;
        }
        if (!dragBatchActiveRef.current) {
          recordHistorySnapshot(prev);
        }
        dragBatchActiveRef.current = false;
        const nextProject = { ...prev.project, loopRegion: region };
        void saveProjectMeta(nextProject);
        return { ...prev, project: nextProject };
      });
    },
    [recordHistorySnapshot]
  );

  const handleDeleteClips = useCallback((clipIds: string[]) => {
    const idSet = new Set(clipIds);
    if (idSet.size === 0) {
      return;
    }
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const remainingClips = prev.clips.filter((c) => !idSet.has(c.id));
      for (const target of prev.clips) {
        if (!idSet.has(target.id)) {
          continue;
        }
        void deleteClipRecord(target.id);
        const stillUsed = remainingClips.some((c) => c.opfsFileName === target.opfsFileName);
        if (!stillUsed) {
          void deleteOpfsFile(target.opfsFileName);
        }
      }
      setSelectedClipIds((ids) => ids.filter((id) => !idSet.has(id)));
      return {
        ...prev,
        clips: remainingClips,
      };
    });
  }, [recordHistorySnapshot]);

  const totalDuration = useMemo(() => {
    if (!state) {
      return 30;
    }
    let maxEnd = 30;
    for (const clip of state.clips) {
      const end = clip.startTime + Math.max(0, clip.trimEnd - clip.trimStart);
      if (end > maxEnd) {
        maxEnd = end;
      }
    }
    return maxEnd;
  }, [state]);

  useEffect(() => {
    const anyBlockingModal =
      showAddModal || showImportModal || showExportModal || showShareModal;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target as HTMLElement | null)) {
        if (e.key === 'Escape' && showShortcutsModal) {
          setShowShortcutsModal(false);
        } else if (e.key === 'Escape' && showDiagnosticsModal) {
          setShowDiagnosticsModal(false);
        }
        return;
      }

      if (anyBlockingModal) {
        return;
      }

      const matched = matchShortcut(e);
      if (!matched) {
        return;
      }

      if (showShortcutsModal && matched.action !== 'selection.clear' && matched.action !== 'help.shortcuts') {
        return;
      }
      if (
        showDiagnosticsModal &&
        matched.action !== 'selection.clear' &&
        matched.action !== 'view.toggleDiagnostics'
      ) {
        return;
      }

      const readOnly = activeRoom?.mode === 'view';
      const nowT = engineRef.current?.getPlayhead() ?? playhead;

      switch (matched.action) {
        case 'help.shortcuts': {
          e.preventDefault();
          setShowShortcutsModal((v) => !v);
          return;
        }
        case 'view.toggleDiagnostics': {
          e.preventDefault();
          setShowDiagnosticsModal((v) => !v);
          return;
        }
        case 'selection.clear': {
          e.preventDefault();
          if (showShortcutsModal) {
            setShowShortcutsModal(false);
          } else if (showDiagnosticsModal) {
            setShowDiagnosticsModal(false);
          } else if (showAboutPiece) {
            setShowAboutPiece(false);
          } else {
            setSelectedClipIds([]);
            setSelectedTrackId(null);
            setSelectedStageEventId(null);
          }
          return;
        }
        case 'view.cycleTheme': {
          e.preventDefault();
          setThemePref((prev) =>
            prev === 'light' ? 'dark' : prev === 'dark' ? 'system' : 'light'
          );
          return;
        }
        case 'view.toggleInspector': {
          e.preventDefault();
          setShowInspector((v) => !v);
          return;
        }
        case 'view.toggleStage': {
          e.preventDefault();
          setViewMode((prev) => (prev === 'studio' ? 'stage' : 'studio'));
          return;
        }
        case 'timeline.toggleSnap': {
          e.preventDefault();
          setSnapEnabled((s) => !s);
          return;
        }
        case 'timeline.zoomIn': {
          e.preventDefault();
          setPxPerSec((px) => Math.min(64, Math.round(px * 1.2)));
          return;
        }
        case 'timeline.zoomOut': {
          e.preventDefault();
          setPxPerSec((px) => Math.max(8, Math.round(px * 0.83)));
          return;
        }
        case 'timeline.fitProject': {
          e.preventDefault();
          const avail = Math.max(240, window.innerWidth - 300);
          const fit = Math.floor(avail / Math.max(12, totalDuration));
          setPxPerSec(Math.max(8, Math.min(64, fit)));
          return;
        }
        case 'playback.toggle': {
          e.preventDefault();
          togglePlay();
          return;
        }
        case 'playback.seekStart': {
          e.preventDefault();
          handleSeek(0);
          return;
        }
        case 'playback.seekEnd': {
          e.preventDefault();
          handleSeek(totalDuration);
          return;
        }
        case 'playback.stepBack': {
          e.preventDefault();
          handleSeek(Math.max(0, nowT - (matched.amountSec ?? 0.25)));
          return;
        }
        case 'playback.stepForward': {
          e.preventDefault();
          handleSeek(Math.min(totalDuration, nowT + (matched.amountSec ?? 0.25)));
          return;
        }
        case 'marker.prev':
        case 'marker.next': {
          if (!state || (state.markers?.length ?? 0) === 0) {
            return;
          }
          e.preventDefault();
          const sorted = [...(state.markers ?? [])].sort((a, b) => a.timeSec - b.timeSec);
          if (matched.action === 'marker.prev') {
            const prevM =
              [...sorted].reverse().find((m) => m.timeSec < nowT - 0.15) ??
              sorted[sorted.length - 1];
            handleSeek(prevM.timeSec);
          } else {
            const nextM = sorted.find((m) => m.timeSec > nowT + 0.15) ?? sorted[0];
            handleSeek(nextM.timeSec);
          }
          return;
        }
        default:
          break;
      }

      if (!state || readOnly) {
        return;
      }

      switch (matched.action) {
        case 'edit.undo': {
          e.preventDefault();
          handleUndo();
          return;
        }
        case 'edit.redo': {
          e.preventDefault();
          handleRedo();
          return;
        }
        case 'marker.add': {
          e.preventDefault();
          handleAddMarkerAt(nowT);
          return;
        }
        case 'loop.setIn': {
          e.preventDefault();
          const curr = state.project.loopRegion ?? { enabled: false, inSec: 0, outSec: 16 };
          handleUpdateLoopRegion({
            ...curr,
            inSec: Number(Math.min(nowT, curr.outSec - 0.5).toFixed(2)),
          });
          return;
        }
        case 'loop.setOut': {
          e.preventDefault();
          const curr = state.project.loopRegion ?? { enabled: false, inSec: 0, outSec: 16 };
          handleUpdateLoopRegion({
            ...curr,
            outSec: Number(Math.max(nowT, curr.inSec + 0.5).toFixed(2)),
          });
          return;
        }
        case 'loop.toggle': {
          e.preventDefault();
          const curr = state.project.loopRegion ?? { enabled: false, inSec: 0, outSec: 16 };
          handleUpdateLoopRegion({ ...curr, enabled: !curr.enabled });
          return;
        }
        case 'selection.selectAll': {
          e.preventDefault();
          setSelectedClipIds(state.clips.map((c) => c.id));
          return;
        }
        case 'edit.split': {
          e.preventDefault();
          const target =
            state.clips.find(
              (c) =>
                selectedClipIds.includes(c.id) &&
                nowT > c.startTime + 0.5 &&
                nowT < c.startTime + (c.trimEnd - c.trimStart) - 0.5
            ) ??
            state.clips.find(
              (c) =>
                nowT > c.startTime + 0.5 &&
                nowT < c.startTime + (c.trimEnd - c.trimStart) - 0.5
            );
          if (target) {
            handleSplitClipAtPlayhead(target.id);
          }
          return;
        }
        case 'edit.trimStartToPlayhead':
        case 'edit.trimEndToPlayhead': {
          e.preventDefault();
          const target =
            state.clips.find(
              (c) =>
                selectedClipIds.includes(c.id) &&
                nowT > c.startTime &&
                nowT < c.startTime + (c.trimEnd - c.trimStart)
            ) ??
            state.clips.find(
              (c) =>
                nowT > c.startTime && nowT < c.startTime + (c.trimEnd - c.trimStart)
            );
          if (!target) {
            return;
          }
          const offsetFromStart = nowT - target.startTime;
          const dur = target.trimEnd - target.trimStart;
          if (matched.action === 'edit.trimStartToPlayhead' && dur - offsetFromStart >= 0.5) {
            recordHistorySnapshot(state);
            const updated: Clip = {
              ...target,
              startTime: Number(nowT.toFixed(2)),
              trimStart: Number((target.trimStart + offsetFromStart).toFixed(2)),
            };
            void saveClip(updated);
            setState((prev) =>
              prev
                ? { ...prev, clips: prev.clips.map((c) => (c.id === updated.id ? updated : c)) }
                : prev
            );
          } else if (matched.action === 'edit.trimEndToPlayhead' && offsetFromStart >= 0.5) {
            recordHistorySnapshot(state);
            const updated: Clip = {
              ...target,
              trimEnd: Number((target.trimStart + offsetFromStart).toFixed(2)),
            };
            void saveClip(updated);
            setState((prev) =>
              prev
                ? { ...prev, clips: prev.clips.map((c) => (c.id === updated.id ? updated : c)) }
                : prev
            );
          }
          return;
        }
        case 'edit.toggleDisable': {
          if (selectedClipIds.length === 0) {
            return;
          }
          e.preventDefault();
          const idSet = new Set(selectedClipIds);
          const selected = state.clips.filter((c) => idSet.has(c.id));
          const allDisabled = selected.every((c) => c.disabled);
          recordHistorySnapshot(state);
          const nextClips = state.clips.map((c) =>
            idSet.has(c.id) ? { ...c, disabled: !allDisabled } : c
          );
          for (const c of nextClips) {
            if (idSet.has(c.id)) {
              void saveClip(c);
            }
          }
          setState((prev) => (prev ? { ...prev, clips: nextClips } : prev));
          return;
        }
        case 'edit.copy': {
          if (selectedClipIds.length === 0) {
            return;
          }
          e.preventDefault();
          const idSet = new Set(selectedClipIds);
          clipboardClipsRef.current = state.clips.filter((c) => idSet.has(c.id));
          return;
        }
        case 'edit.paste': {
          if (clipboardClipsRef.current.length === 0) {
            return;
          }
          e.preventDefault();
          const minStart = Math.min(...clipboardClipsRef.current.map((c) => c.startTime));
          const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
          const validTrackIds = new Set(state.tracks.map((t) => t.id));
          const fallbackTrackId = state.tracks[0]?.id;
          if (!fallbackTrackId) {
            return;
          }
          const pasted = clipboardClipsRef.current.map((c, idx) => ({
            ...c,
            id: `clip-${stamp}-${idx}`,
            trackId: validTrackIds.has(c.trackId) ? c.trackId : fallbackTrackId,
            name: `${c.name} (Copy)`,
            startTime: Number(Math.max(0, nowT + (c.startTime - minStart)).toFixed(2)),
          }));
          recordHistorySnapshot(state);
          for (const c of pasted) {
            void saveClip(c);
          }
          setSelectedClipIds(pasted.map((c) => c.id));
          setState((prev) =>
            prev ? { ...prev, clips: [...prev.clips, ...pasted] } : prev
          );
          return;
        }
        case 'edit.duplicate': {
          if (selectedClipIds.length === 0) {
            return;
          }
          e.preventDefault();
          const idSet = new Set(selectedClipIds);
          const targets = state.clips.filter((c) => idSet.has(c.id));
          const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
          const copies = targets.map((c, idx) => ({
            ...c,
            id: `clip-${stamp}-${idx}`,
            name: `${c.name} (Copy)`,
            startTime: Number((c.startTime + Math.max(0.5, c.trimEnd - c.trimStart)).toFixed(2)),
          }));
          recordHistorySnapshot(state);
          for (const c of copies) {
            void saveClip(c);
          }
          setSelectedClipIds(copies.map((c) => c.id));
          setState((prev) =>
            prev ? { ...prev, clips: [...prev.clips, ...copies] } : prev
          );
          return;
        }
        case 'edit.delete': {
          if (selectedClipIds.length > 0) {
            e.preventDefault();
            handleDeleteClips(selectedClipIds);
          } else if (selectedStageEventId) {
            e.preventDefault();
            handleDeleteStageEvent(selectedStageEventId);
            setSelectedStageEventId(null);
          }
          return;
        }
        case 'edit.rippleDelete': {
          if (selectedClipIds.length === 0) {
            return;
          }
          e.preventDefault();
          const idSet = new Set(selectedClipIds);
          const removed = state.clips.filter((c) => idSet.has(c.id));
          const remaining = state.clips.filter((c) => !idSet.has(c.id));
          const shifted = remaining.map((clip) => {
            let delta = 0;
            for (const del of removed) {
              if (del.trackId === clip.trackId && del.startTime < clip.startTime) {
                delta += Math.max(0.5, del.trimEnd - del.trimStart);
              }
            }
            return delta > 0
              ? { ...clip, startTime: Number(Math.max(0, clip.startTime - delta).toFixed(2)) }
              : clip;
          });
          recordHistorySnapshot(state);
          for (const target of removed) {
            void deleteClipRecord(target.id);
            const stillUsed = remaining.some((c) => c.opfsFileName === target.opfsFileName);
            if (!stillUsed) {
              void deleteOpfsFile(target.opfsFileName);
            }
          }
          for (const clip of shifted) {
            void saveClip(clip);
          }
          setSelectedClipIds([]);
          setState((prev) => (prev ? { ...prev, clips: shifted } : prev));
          return;
        }
        case 'clip.nudgeLeft':
        case 'clip.nudgeRight': {
          if (selectedClipIds.length === 0) {
            return;
          }
          e.preventDefault();
          const step =
            matched.action === 'clip.nudgeLeft'
              ? -(matched.amountSec ?? 0.25)
              : matched.amountSec ?? 0.25;
          const idSet = new Set(selectedClipIds);
          recordHistorySnapshot(state);
          const nextClips = state.clips.map((c) =>
            idSet.has(c.id)
              ? { ...c, startTime: Number(Math.max(0, c.startTime + step).toFixed(2)) }
              : c
          );
          for (const c of nextClips) {
            if (idSet.has(c.id)) {
              void saveClip(c);
            }
          }
          setState((prev) => (prev ? { ...prev, clips: nextClips } : prev));
          return;
        }
        case 'clip.moveTrackUp':
        case 'clip.moveTrackDown': {
          if (selectedClipIds.length === 0 || state.tracks.length < 2) {
            return;
          }
          e.preventDefault();
          const sorted = [...state.tracks].sort((a, b) => a.order - b.order);
          const delta = matched.action === 'clip.moveTrackUp' ? -1 : 1;
          const idSet = new Set(selectedClipIds);
          recordHistorySnapshot(state);
          const nextClips = state.clips.map((c) => {
            if (!idSet.has(c.id)) {
              return c;
            }
            const idx = sorted.findIndex((t) => t.id === c.trackId);
            if (idx < 0) {
              return c;
            }
            const nextIdx = Math.max(0, Math.min(sorted.length - 1, idx + delta));
            return { ...c, trackId: sorted[nextIdx].id };
          });
          for (const c of nextClips) {
            if (idSet.has(c.id)) {
              void saveClip(c);
            }
          }
          setState((prev) => (prev ? { ...prev, clips: nextClips } : prev));
          return;
        }
        case 'track.toggleMute':
        case 'track.toggleSolo': {
          const fallbackClip = state.clips.find((c) => selectedClipIds.includes(c.id));
          const targetTrackId = selectedTrackId ?? fallbackClip?.trackId ?? state.tracks[0]?.id;
          const track = state.tracks.find((t) => t.id === targetTrackId);
          if (!track) {
            return;
          }
          e.preventDefault();
          const updated: Track =
            matched.action === 'track.toggleMute'
              ? { ...track, muted: !track.muted }
              : { ...track, solo: !track.solo };
          recordHistorySnapshot(state);
          void saveTrack(updated);
          setState((prev) =>
            prev
              ? { ...prev, tracks: prev.tracks.map((t) => (t.id === updated.id ? updated : t)) }
              : prev
          );
          return;
        }
        default:
          return;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeRoom?.mode,
    handleAddMarkerAt,
    handleDeleteClips,
    handleRedo,
    handleSeek,
    handleUndo,
    handleUpdateLoopRegion,
    playhead,
    recordHistorySnapshot,
    selectedClipIds,
    selectedStageEventId,
    selectedTrackId,
    showAboutPiece,
    showAddModal,
    showExportModal,
    showImportModal,
    showShareModal,
    showShortcutsModal,
    showDiagnosticsModal,
    state,
    togglePlay,
    totalDuration,
  ]);

  const activeCount = useMemo(() => {
    if (!state) {
      return 0;
    }
    let count = 0;
    for (const clip of state.clips) {
      if (clip.disabled) {
        continue;
      }
      const dur = Math.max(0, clip.trimEnd - clip.trimStart);
      if (playhead >= clip.startTime && playhead < clip.startTime + dur) {
        count += 1;
      }
    }
    return count;
  }, [state, playhead]);

  const currentStageState = useMemo(() => {
    if (!state) {
      return evaluateStageAutomation([], 'auto', 0);
    }
    return evaluateStageAutomation(
      state.stageAutomation ?? [],
      state.project.layoutMode,
      playhead
    );
  }, [state, playhead]);

  const handleLayoutChange = (layoutMode: LayoutMode) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const nextProject = { ...prev.project, layoutMode };
      void saveProjectMeta(nextProject);
      return { ...prev, project: nextProject };
    });
  };

  const handleMasterVolumeChange = (masterVolume: number) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      const nextProject = { ...prev.project, masterVolume };
      void saveProjectMeta(nextProject);
      return { ...prev, project: nextProject };
    });
  };

  const handleTitleCommit = () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!trimmed || !state || trimmed === state.project.title) {
      return;
    }
    setState((prev) => {
      if (!prev || prev.project.title === trimmed) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const nextProject = { ...prev.project, title: trimmed, updatedAt: Date.now() };
      void saveProjectMeta(nextProject);
      return { ...prev, project: nextProject };
    });
  };

  const stripSeedDemo = (prev: StudioState): StudioState => {
    const hasSeed =
      prev.tracks.some((t) => t.id.startsWith('seed-')) ||
      prev.clips.some((c) => c.id.startsWith('seed-'));
    if (!hasSeed) {
      return prev;
    }
    for (const clip of prev.clips) {
      if (clip.id.startsWith('seed-')) {
        void deleteClipRecord(clip.id);
        void deleteOpfsFile(clip.opfsFileName);
      }
    }
    for (const track of prev.tracks) {
      if (track.id.startsWith('seed-')) {
        void deleteTrackRecord(track.id);
      }
    }
    const remainingTracks = prev.tracks
      .filter((t) => !t.id.startsWith('seed-'))
      .map((t, idx) => ({ ...t, order: idx }));
    const remainingClips = prev.clips.filter((c) => !c.id.startsWith('seed-'));
    return {
      ...prev,
      tracks: remainingTracks,
      clips: remainingClips,
    };
  };

  const handleAddEmptyTrack = () => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const clean = stripSeedDemo(prev);
      const order = clean.tracks.length;
      const newTrack: Track = {
        id: `track-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `Track ${order + 1}`,
        performer: `Performer ${order + 1}`,
        instrument: 'Flute',
        role: 'Layer',
        stageRole: 'collage',
        color: TRACK_COLORS[order % TRACK_COLORS.length],
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        order,
      };
      void saveTrack(newTrack);
      return {
        ...clean,
        tracks: [...clean.tracks, newTrack],
      };
    });
  };

  const handleDuplicateTrack = (trackId: string) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      const source = prev.tracks.find((t) => t.id === trackId);
      if (!source) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newTrackId = `track-${stamp}`;
      const newTrack: Track = {
        ...source,
        id: newTrackId,
        name: `${source.name} (Copy)`,
        performer: `${source.performer} (Copy)`,
        order: prev.tracks.length,
      };
      const sourceClips = prev.clips.filter((c) => c.trackId === trackId);
      const copiedClips: Clip[] = sourceClips.map((c, idx) => ({
        ...c,
        id: `clip-${stamp}-${idx}`,
        trackId: newTrackId,
        name: `${c.name} (Copy)`,
      }));
      void saveTrack(newTrack);
      for (const clip of copiedClips) {
        void saveClip(clip);
      }
      return {
        ...prev,
        tracks: [...prev.tracks, newTrack],
        clips: [...prev.clips, ...copiedClips],
      };
    });
  };

  const handleDuplicateClip = (clipId: string) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      const clip = prev.clips.find((c) => c.id === clipId);
      if (!clip) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const dur = Math.max(0.5, clip.trimEnd - clip.trimStart);
      const newClip: Clip = {
        ...clip,
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${clip.name} (Copy)`,
        startTime: Number((clip.startTime + dur).toFixed(2)),
      };
      void saveClip(newClip);
      setSelectedClipIds([newClip.id]);
      return {
        ...prev,
        clips: [...prev.clips, newClip],
      };
    });
  };

  const handleUpdateTrack = (updated: Track) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      const existing = prev.tracks.find((t) => t.id === updated.id);
      if (
        existing &&
        (existing.muted !== updated.muted ||
          existing.solo !== updated.solo ||
          existing.stageRole !== updated.stageRole)
      ) {
        recordHistorySnapshot(prev);
      }
      void saveTrack(updated);
      return {
        ...prev,
        tracks: prev.tracks.map((t) => (t.id === updated.id ? updated : t)),
      };
    });
  };

  const handleDeleteTrack = (trackId: string) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const removedClips = prev.clips.filter((c) => c.trackId === trackId);
      for (const clip of removedClips) {
        void deleteClipRecord(clip.id);
        void deleteOpfsFile(clip.opfsFileName);
      }
      void deleteTrackRecord(trackId);
      return {
        ...prev,
        tracks: prev.tracks.filter((t) => t.id !== trackId),
        clips: prev.clips.filter((c) => c.trackId !== trackId),
      };
    });
  };

  const handleUpdateClip = (updated: Clip) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      if (!dragBatchActiveRef.current) {
        recordHistorySnapshot(prev);
      }
      void saveClip(updated);
      return {
        ...prev,
        clips: prev.clips.map((c) => (c.id === updated.id ? updated : c)),
      };
    });
  };

  const handleUpdateClips = (updatedList: Clip[]) => {
    const byId = new Map(updatedList.map((c) => [c.id, c]));
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      if (!dragBatchActiveRef.current) {
        recordHistorySnapshot(prev);
      }
      for (const updated of updatedList) {
        void saveClip(updated);
      }
      return {
        ...prev,
        clips: prev.clips.map((c) => byId.get(c.id) ?? c),
      };
    });
  };

  const handleReorderTracks = (fromIndex: number, toIndex: number) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      const sorted = [...prev.tracks].sort((a, b) => a.order - b.order);
      const reordered = reorderTracks(sorted, fromIndex, toIndex);
      if (!dragBatchActiveRef.current) {
        recordHistorySnapshot(prev);
      }
      for (const track of reordered) {
        void saveTrack(track);
      }
      return {
        ...prev,
        tracks: reordered,
      };
    });
  };

  const handleCreateTrackWithClips = (
    movedIds: string[],
    dtSec: number,
    anchorClipId: string
  ) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      const clean = stripSeedDemo(prev);
      const sorted = [...clean.tracks].sort((a, b) => a.order - b.order);
      const order = sorted.length;
      const newTrack: Track = {
        id: `track-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `Track ${order + 1}`,
        performer: `Performer ${order + 1}`,
        instrument: 'Flute',
        role: 'Layer',
        stageRole: 'collage',
        color: TRACK_COLORS[order % TRACK_COLORS.length],
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        order,
      };
      const extendedTracks = [...sorted, newTrack];
      const movedSet = new Set(movedIds);
      const shifted = computeMultiClipMove(
        clean.clips,
        movedSet,
        anchorClipId,
        dtSec,
        newTrack.id,
        extendedTracks
      ).map((clip) => (movedSet.has(clip.id) ? { ...clip, trackId: newTrack.id } : clip));

      if (!dragBatchActiveRef.current) {
        recordHistorySnapshot(prev);
      }
      void saveTrack(newTrack);
      for (const clip of shifted) {
        if (movedSet.has(clip.id)) {
          void saveClip(clip);
        }
      }
      return {
        ...clean,
        tracks: extendedTracks,
        clips: shifted,
      };
    });
  };

  const handleDeleteClip = (clipId: string) => {
    handleDeleteClips([clipId]);
  };

  const handleSplitClipAtPlayhead = (clipId: string) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      const clip = prev.clips.find((c) => c.id === clipId);
      if (!clip) {
        return prev;
      }
      const clipEnd = clip.startTime + (clip.trimEnd - clip.trimStart);
      if (playhead <= clip.startTime + 0.5 || playhead >= clipEnd - 0.5) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const splitOffsetInSource = clip.trimStart + (playhead - clip.startTime);
      const leftClip: Clip = {
        ...clip,
        trimEnd: Number(splitOffsetInSource.toFixed(2)),
      };
      const rightClip: Clip = {
        ...clip,
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${clip.name} (2)`,
        startTime: Number(playhead.toFixed(2)),
        trimStart: Number(splitOffsetInSource.toFixed(2)),
      };
      void saveClip(leftClip);
      void saveClip(rightClip);
      return {
        ...prev,
        clips: prev.clips.map((c) => (c.id === clipId ? leftClip : c)).concat(rightClip),
      };
    });
  };

  const handleUpdateMarker = (marker: TimelineMarker) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      if (!dragBatchActiveRef.current) {
        recordHistorySnapshot(prev);
      }
      dragBatchActiveRef.current = false;
      const nextMarkers = (prev.markers ?? [])
        .map((m) => (m.id === marker.id ? marker : m))
        .sort((a, b) => a.timeSec - b.timeSec);
      void saveMarkers(nextMarkers);
      return { ...prev, markers: nextMarkers };
    });
  };

  const handleDeleteMarker = (markerId: string) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const nextMarkers = (prev.markers ?? []).filter((m) => m.id !== markerId);
      void saveMarkers(nextMarkers);
      return { ...prev, markers: nextMarkers };
    });
  };

  const handleAddStageEvent = (timeSec: number) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const existing = prev.stageAutomation ?? [];
      const evalAt = evaluateStageAutomation(existing, prev.project.layoutMode, timeSec);
      const nextEv: StageAutomationEvent = {
        id: `stage-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        timeSec: Number(Math.max(0, timeSec).toFixed(2)),
        layoutMode: evalAt.layoutMode,
        crossfadeSec: 1.0,
        displacement: Number(evalAt.displacement.toFixed(2)),
      };
      const nextEvents = [...existing, nextEv].sort((a, b) => a.timeSec - b.timeSec);
      void saveStageAutomation(nextEvents);
      return { ...prev, stageAutomation: nextEvents };
    });
  };

  const handleUpdateStageEvent = (ev: StageAutomationEvent) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      if (!dragBatchActiveRef.current) {
        recordHistorySnapshot(prev);
      }
      dragBatchActiveRef.current = false;
      const nextEvents = (prev.stageAutomation ?? [])
        .map((item) => (item.id === ev.id ? ev : item))
        .sort((a, b) => a.timeSec - b.timeSec);
      void saveStageAutomation(nextEvents);
      return { ...prev, stageAutomation: nextEvents };
    });
  };

  const handleDeleteStageEvent = (eventId: string) => {
    setState((prev) => {
      if (!prev) {
        return prev;
      }
      recordHistorySnapshot(prev);
      const nextEvents = (prev.stageAutomation ?? []).filter((e) => e.id !== eventId);
      void saveStageAutomation(nextEvents);
      return { ...prev, stageAutomation: nextEvents };
    });
  };

  const handleExportFcpxml = () => {
    if (!state) {
      return;
    }
    const xml = exportFcpxml(state);
    const blob = new Blob([xml], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${state.project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.fcpxml`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveNewTake = async (payload: {
    blob: Blob;
    performer: string;
    instrument: string;
    role: string;
    stageRole?: 'collage' | 'soloist';
    startTime: number;
    trimStart?: number;
    duration: number;
  }) => {
    if (!state) {
      return;
    }
    const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const hashed = await writeBlobByHash(payload.blob);

    const nonSeedTracks = state.tracks.filter((t) => !t.id.startsWith('seed-'));
    const trackNumber = nonSeedTracks.length + 1;
    const takeLabel = `Take ${String(trackNumber).padStart(2, '0')} — ${payload.performer}`;
    const newTrack: Track = {
      id: `track-${idSuffix}`,
      name: takeLabel,
      performer: payload.performer,
      instrument: payload.instrument,
      role: payload.role,
      stageRole: payload.stageRole ?? 'collage',
      color: TRACK_COLORS[nonSeedTracks.length % TRACK_COLORS.length],
      volume: 0.9,
      pan: 0,
      muted: false,
      solo: false,
      order: nonSeedTracks.length,
    };

    const trimStart = Math.max(0, Math.min(payload.duration - 0.25, payload.trimStart ?? 0));
    const mediaKind = payload.blob.type.startsWith('image/')
      ? 'image'
      : payload.blob.type.startsWith('audio/')
        ? 'audio'
        : 'video';
    const newClip: Clip = {
      id: `clip-${idSuffix}`,
      trackId: newTrack.id,
      opfsFileName: hashed.opfsFileName,
      contentHash: hashed.sha256,
      mimeType: payload.blob.type || undefined,
      mediaKind,
      name: takeLabel,
      startTime: Number(payload.startTime.toFixed(3)),
      trimStart: Number(trimStart.toFixed(3)),
      trimEnd: Number(payload.duration.toFixed(3)),
      sourceDuration: Number(payload.duration.toFixed(3)),
    };

    await saveTrack(newTrack);
    await saveClip(newClip);

    if (roomClientRef.current && roomClientRef.current.getRole() === 'edit') {
      void roomClientRef.current.uploadBlobToRoom(payload.blob, hashed.sha256);
    }

    setState((prev) => {
      if (!prev) {
        return prev;
      }
      const clean = stripSeedDemo(prev);
      return {
        ...clean,
        tracks: [...clean.tracks, newTrack],
        clips: [...clean.clips, newClip],
      };
    });
    setSelectedClipIds([newClip.id]);
  };

  const handleImportFcpxml = async (payload: {
    parsed: FcpParsedProject;
    matchedFiles: Map<string, File>;
    mode: 'append' | 'replace';
  }) => {
    if (!state) {
      return;
    }
    const { parsed, matchedFiles, mode } = payload;
    const assetOpfsMap = new Map<
      string,
      { opfsFileName: string; contentHash: string; mimeType?: string }
    >();
    const stamp = Date.now();

    for (const [assetId, file] of matchedFiles.entries()) {
      const hashed = await writeBlobByHash(file);
      assetOpfsMap.set(assetId, {
        opfsFileName: hashed.opfsFileName,
        contentHash: hashed.sha256,
        mimeType: file.type || undefined,
      });
      if (roomClientRef.current && roomClientRef.current.getRole() === 'edit') {
        void roomClientRef.current.uploadBlobToRoom(file, hashed.sha256);
      }
    }

    const cleanBase = stripSeedDemo(state);
    const baseTracks = mode === 'replace' ? [] : [...cleanBase.tracks];
    const baseClips = mode === 'replace' ? [] : [...cleanBase.clips];
    if (mode === 'replace') {
      await clearOpfsFiles();
      for (const [assetId, file] of matchedFiles.entries()) {
        const hashed = await writeBlobByHash(file);
        assetOpfsMap.set(assetId, {
          opfsFileName: hashed.opfsFileName,
          contentHash: hashed.sha256,
          mimeType: file.type || undefined,
        });
      }
    }

    const laneToTrack = new Map<number, Track>();
    const newTracks: Track[] = [];
    const newClips: Clip[] = [];

    for (const lane of parsed.lanes) {
      const order = baseTracks.length + newTracks.length;
      const track: Track = {
        id: `fcp-track-${stamp}-${lane}`,
        name: lane === 0 ? 'Primary Spine' : `Lane ${lane}`,
        performer: lane === 0 ? 'Soloist / Primary' : `Cover Lane ${lane}`,
        instrument: 'Flute',
        role: lane === 0 ? 'Soloist' : 'YouTube Collage',
        stageRole: lane === 0 ? 'soloist' : 'collage',
        color: TRACK_COLORS[order % TRACK_COLORS.length],
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        order,
      };
      laneToTrack.set(lane, track);
      newTracks.push(track);
    }

    for (const fcpClip of parsed.clips) {
      const assetMeta = assetOpfsMap.get(fcpClip.assetId);
      const track = laneToTrack.get(fcpClip.lane);
      if (!assetMeta || !track) {
        continue;
      }
      newClips.push({
        id: `fcp-clip-${stamp}-${fcpClip.id}`,
        trackId: track.id,
        opfsFileName: assetMeta.opfsFileName,
        contentHash: assetMeta.contentHash,
        mimeType: assetMeta.mimeType,
        name: fcpClip.name,
        startTime: fcpClip.startTime,
        trimStart: fcpClip.trimStart,
        trimEnd: fcpClip.trimEnd,
        sourceDuration: fcpClip.sourceDuration,
      });
    }

    const nextState: StudioState = {
      project: {
        ...state.project,
        title: parsed.projectName || state.project.title,
        seeded: true,
        updatedAt: Date.now(),
      },
      tracks: [...baseTracks, ...newTracks],
      clips: [...baseClips, ...newClips],
    };

    await replaceFullState(nextState);
    setState(nextState);
    setSelectedClipIds(newClips[0]?.id ? [newClips[0].id] : []);
  };

  const handleCreateRoom = async (syncBaseUrl: string, displayName: string) => {
    if (!state) {
      return;
    }
    try {
      localStorage.setItem(SYNC_URL_STORAGE_KEY, syncBaseUrl);
      localStorage.setItem(PEER_NAME_STORAGE_KEY, displayName);
    } catch {
      undefined;
    }
    setLocalPeerName(displayName);

    const hashedClips: Clip[] = [];
    for (const clip of state.clips) {
      if (clip.contentHash) {
        hashedClips.push(clip);
        continue;
      }
      const blob = await readOpfsFile(clip.opfsFileName);
      if (blob) {
        const hashed = await writeBlobByHash(blob);
        hashedClips.push({
          ...clip,
          opfsFileName: hashed.opfsFileName,
          contentHash: hashed.sha256,
        });
      } else {
        hashedClips.push(clip);
      }
    }

    const preparedState: StudioState = {
      ...state,
      clips: hashedClips,
    };
    setState(preparedState);
    await replaceFullState(preparedState);

    const secrets = await generateRoomSecrets();
    await createRoomOnWorker(
      syncBaseUrl,
      secrets.roomId,
      secrets.editHash,
      secrets.viewHash
    );

    const shareUrl = buildRoomShareUrl(
      window.location.origin,
      window.location.pathname,
      secrets.roomId,
      secrets.editSecret,
      'edit'
    );
    window.history.replaceState(null, '', shareUrl);

    await attachRoomClient(
      {
        roomId: secrets.roomId,
        token: secrets.editSecret,
        mode: 'edit',
        baseUrl: syncBaseUrl,
        localName: displayName,
      },
      preparedState
    );
  };

  const handleLeaveRoom = () => {
    roomClientRef.current?.disconnect();
    roomClientRef.current = null;
    setActiveRoom(null);
    setPeers([]);
    setBlobTransfers(new Map());
    setSyncConnection('disconnected');
    setSyncError(null);
    window.history.replaceState(null, '', window.location.pathname);
    if (state) {
      void replaceFullState(state);
    }
  };

  const handleResetDemo = async () => {
    engineRef.current?.pause();
    setSelectedClipIds([]);
    setSelectedTrackId(null);
    setSelectedStageEventId(null);
    historyRef.current.clear();
    setHistoryTick((t) => t + 1);
    setSeedingStatus({ label: 'Re-synthesizing demo chain…', ratio: 0 });
    await clearOpfsFiles();
    const seeded = await seedDemoChain((label, ratio) => {
      setSeedingStatus({ label, ratio });
    });
    setSeedingStatus(null);
    setState(seeded);
    engineRef.current?.seek(0);
  };

  const handleRebuildCaches = async () => {
    await engineRef.current?.rebuildWaveformsAndAudioCache();
  };

  const handleResetAllStorage = async () => {
    engineRef.current?.pause();
    setSelectedClipIds([]);
    setSelectedTrackId(null);
    setSelectedStageEventId(null);
    historyRef.current.clear();
    setHistoryTick((t) => t + 1);
    setSeedingStatus({ label: 'Clearing local storage & re-seeding demo…', ratio: 0 });
    await clearOpfsFiles();
    await clearWaveformCache();
    await clearStudioDatabase();
    const seeded = await seedDemoChain((label, ratio) => {
      setSeedingStatus({ label, ratio });
    });
    setSeedingStatus(null);
    setState(seeded);
    engineRef.current?.seek(0);
  };

  if (seedingStatus || !state) {
    const pct = Math.round((seedingStatus?.ratio ?? 0) * 100);
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-app)] p-6">
        <div className="w-full max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-6 shadow-xs">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Sparkles className="h-4 w-4 text-[var(--accent-solo)]" />
            <span>Public Privacy #1 Flute Cover Studio</span>
          </div>
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            {seedingStatus?.label ?? 'Loading local OPFS & IndexedDB workspace…'}
          </p>
          <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
            <div
              className="h-full rounded-full bg-[var(--accent-solo)] transition-all duration-200"
              style={{ width: `${Math.max(8, pct)}%` }}
            />
          </div>
        </div>
      </div>
    );
  }

  const isReadOnlyRoom = activeRoom?.mode === 'view';

  return (
    <div className="flex h-dvh w-screen flex-col gap-2 overflow-hidden bg-[var(--bg-app)] p-2 select-none">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="shrink-0 text-sm font-semibold tracking-tight text-[var(--text-primary)]">
            Public Privacy #1 Flute Cover Studio
          </h1>
          <span className="text-[var(--border-strong)]">/</span>
          {editingTitle && !isReadOnlyRoom ? (
            <input
              type="text"
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={handleTitleCommit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  handleTitleCommit();
                } else if (e.key === 'Escape') {
                  setEditingTitle(false);
                }
              }}
              aria-label="Piece title"
              className="w-44 rounded border border-[var(--border-focus)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-medium text-[var(--text-primary)]"
            />
          ) : (
            <button
              type="button"
              disabled={isReadOnlyRoom}
              onClick={() => {
                setTitleDraft(state.project.title);
                setEditingTitle(true);
              }}
              title={isReadOnlyRoom ? state.project.title : 'Click to rename piece'}
              className="max-w-[180px] truncate rounded px-1.5 py-0.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:hover:bg-transparent cursor-pointer"
            >
              {state.project.title}
            </button>
          )}
          <span className="hidden lg:inline-block shrink-0 text-[11px] text-[var(--text-muted)]">
            {state.tracks.length} {state.tracks.length === 1 ? 'performer' : 'performers'}
          </span>
          {activeRoom ? (
            <button
              type="button"
              onClick={() => setShowDiagnosticsModal(true)}
              title="Open Diagnostics & Logs (Cmd/Ctrl+Shift+D)"
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium transition hover:opacity-85 cursor-pointer ${
                diagSnap.errorCount > 0
                  ? 'bg-[var(--accent-danger-bg)] text-[var(--accent-danger)]'
                  : syncConnection === 'connected'
                    ? 'bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                    : 'bg-[var(--accent-warn-bg)] text-[var(--accent-warn)]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  diagSnap.errorCount > 0
                    ? 'bg-[var(--accent-danger)]'
                    : diagSnap.warnCount > 0 || syncConnection !== 'connected'
                      ? 'bg-[var(--accent-warn)]'
                      : 'bg-[var(--accent-solo)]'
                }`}
              />
              <Radio className="h-3 w-3" />
              <span>
                Room {activeRoom.roomId} · {activeRoom.mode === 'edit' ? 'Edit' : 'View'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowDiagnosticsModal(true)}
              title="Open Diagnostics & Logs (Cmd/Ctrl+Shift+D)"
              className={`hidden sm:inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-[10px] font-medium transition hover:bg-[var(--bg-hover)] cursor-pointer ${
                diagSnap.errorCount > 0
                  ? 'bg-[var(--accent-danger-bg)] text-[var(--accent-danger)]'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  diagSnap.errorCount > 0
                    ? 'bg-[var(--accent-danger)]'
                    : diagSnap.warnCount > 0
                      ? 'bg-[var(--accent-warn)]'
                      : 'bg-[var(--accent-solo)]'
                }`}
              />
              <span>Local-First</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {activeRoom && (
            <>
              <button
                type="button"
                onClick={() => {
                  const next = !followTransport;
                  setFollowTransport(next);
                  roomClientRef.current?.setFollowTransport(next);
                }}
                className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition cursor-pointer ${
                  followTransport
                    ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                }`}
                title="Follow shared room transport vs inspect locally"
              >
                <span>{followTransport ? 'Following' : 'Free'}</span>
              </button>

              {peers.length > 0 && (
                <div className="hidden xl:flex items-center -space-x-1.5 px-1">
                  {peers.slice(0, 4).map((p) => (
                    <span
                      key={p.clientId}
                      title={`${p.name} (${p.followTransport ? 'Following' : 'Free'})`}
                      style={{ backgroundColor: p.color }}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--bg-panel)] text-[10px] font-semibold text-white"
                    >
                      {p.name.slice(0, 2).toUpperCase()}
                    </span>
                  ))}
                </div>
              )}
            </>
          )}

          <div
            className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
            role="group"
            aria-label="Workspace view"
          >
            {(['studio', 'stage'] as const).map((mode) => {
              const active = viewMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setViewMode(mode)}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium capitalize transition cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {mode}
                </button>
              );
            })}
          </div>

          <div
            className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
            role="group"
            aria-label="Theme preference"
          >
            {(
              [
                { id: 'light', label: 'Light theme', icon: Sun },
                { id: 'system', label: 'System theme', icon: MonitorIcon },
                { id: 'dark', label: 'Dark theme', icon: Moon },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = themePref === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setThemePref(id)}
                  title={label}
                  aria-label={label}
                  aria-pressed={active}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-fg)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowShortcutsModal(true)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </button>

          {viewMode === 'studio' && (
            <button
              type="button"
              onClick={() => setShowInspector((v) => !v)}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
                showInspector
                  ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              title="Toggle Inspector (Cmd/Ctrl+I)"
            >
              <PanelRight className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Inspector</span>
            </button>
          )}

          {!isReadOnlyRoom && (
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-medium text-[var(--accent-primary-fg)] transition hover:opacity-90 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Take</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowShareModal(true)}
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
              activeRoom
                ? 'border-[var(--accent-solo-border)] bg-[var(--accent-solo-bg)] text-[var(--accent-solo)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <Share2 className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{activeRoom ? 'Room' : 'Share'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowExportModal(true)}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Export</span>
          </button>

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setShowMoreMenu((v) => !v)}
              aria-label="More studio actions"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] cursor-pointer"
              title="More actions"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {showMoreMenu && (
              <div className="absolute right-0 top-9 z-40 w-52 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-xs shadow-lg">
                {!isReadOnlyRoom && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false);
                      setShowImportModal(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                    <span>Import Final Cut</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false);
                    handleExportFcpxml();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <FileDown className="h-3.5 w-3.5" />
                  <span>Export FCPXML</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false);
                    setShowAboutPiece((v) => !v);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Info className="h-3.5 w-3.5" />
                  <span>About Piece</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false);
                    setShowDiagnosticsModal(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Activity className="h-3.5 w-3.5" />
                  <span>Diagnostics &amp; Logs</span>
                </button>
                {!isReadOnlyRoom && (
                  <>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    {confirmResetDemo ? (
                      <div className="rounded-lg bg-[var(--accent-danger-bg)] p-2">
                        <p className="mb-1.5 text-[11px] font-medium text-[var(--accent-danger)]">
                          Replace current takes with demo?
                        </p>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setShowMoreMenu(false);
                              setConfirmResetDemo(false);
                              void handleResetDemo();
                            }}
                            className="flex-1 rounded bg-[var(--accent-danger)] px-2 py-1 text-[11px] font-medium text-white hover:opacity-90 cursor-pointer"
                          >
                            Confirm Reset
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmResetDemo(false)}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-secondary)] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmResetDemo(true)}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--accent-danger)] hover:bg-[var(--accent-danger-bg)] cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Reset Demo</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <div ref={workspaceRef} className="flex flex-1 min-h-0 flex-col">
        {viewMode === 'stage' ? (
          <div className="flex flex-1 min-h-0 flex-col">
            <Monitor
              canvasRef={canvasRef}
              containerRef={monitorContainerRef}
              isPlaying={isPlaying}
              playhead={playhead}
              totalDuration={totalDuration}
              layoutMode={state.project.layoutMode}
              effectiveLayoutMode={currentStageState.layoutMode}
              displacement={currentStageState.displacement}
              loopRegion={state.project.loopRegion}
              masterVolume={state.project.masterVolume}
              activeCount={activeCount}
              isStageMode
              isFullscreen={isMonitorFullscreen}
              readOnly={isReadOnlyRoom}
              onTogglePlay={togglePlay}
              onStop={handleStop}
              onSeek={handleSeek}
              onLayoutChange={handleLayoutChange}
              onMasterVolumeChange={handleMasterVolumeChange}
              onToggleLoop={() => {
                const curr = state.project.loopRegion ?? { enabled: false, inSec: 0, outSec: 16 };
                handleUpdateLoopRegion({ ...curr, enabled: !curr.enabled });
              }}
              onToggleFullscreen={() => void toggleMonitorFullscreen()}
            />
          </div>
        ) : (
          <>
            <div
              style={{ height: `${splitPct}%` }}
              className="flex min-h-0 shrink-0 gap-2"
            >
              <div className="flex-1 min-w-0 min-h-0">
                <Monitor
                  canvasRef={canvasRef}
                  containerRef={monitorContainerRef}
                  isPlaying={isPlaying}
                  playhead={playhead}
                  totalDuration={totalDuration}
                  layoutMode={state.project.layoutMode}
                  effectiveLayoutMode={currentStageState.layoutMode}
                  displacement={currentStageState.displacement}
                  loopRegion={state.project.loopRegion}
                  masterVolume={state.project.masterVolume}
                  activeCount={activeCount}
                  isStageMode={false}
                  isFullscreen={isMonitorFullscreen}
                  readOnly={isReadOnlyRoom}
                  onTogglePlay={togglePlay}
                  onStop={handleStop}
                  onSeek={handleSeek}
                  onLayoutChange={handleLayoutChange}
                  onMasterVolumeChange={handleMasterVolumeChange}
                  onToggleLoop={() => {
                    const curr =
                      state.project.loopRegion ?? { enabled: false, inSec: 0, outSec: 16 };
                    handleUpdateLoopRegion({ ...curr, enabled: !curr.enabled });
                  }}
                  onToggleFullscreen={() => void toggleMonitorFullscreen()}
                />
              </div>

              {showInspector && (
                <Inspector
                  tracks={[...state.tracks].sort((a, b) => a.order - b.order)}
                  selectedClips={state.clips.filter((c) => selectedClipIds.includes(c.id))}
                  selectedTrack={
                    state.tracks.find((t) => t.id === selectedTrackId) ?? null
                  }
                  selectedStageEvent={
                    (state.stageAutomation ?? []).find(
                      (ev) => ev.id === selectedStageEventId
                    ) ?? null
                  }
                  readOnly={isReadOnlyRoom}
                  onClose={() => setShowInspector(false)}
                  onBeginEdit={handleBeginEdit}
                  onEndEdit={handleEndEdit}
                  onUpdateClip={handleUpdateClip}
                  onUpdateClips={handleUpdateClips}
                  onDeleteClips={handleDeleteClips}
                  onDuplicateClip={handleDuplicateClip}
                  onSplitClipAtPlayhead={handleSplitClipAtPlayhead}
                  onUpdateTrack={handleUpdateTrack}
                  onDuplicateTrack={handleDuplicateTrack}
                  onDeleteTrack={handleDeleteTrack}
                  onUpdateStageEvent={handleUpdateStageEvent}
                  onDeleteStageEvent={(id) => {
                    handleDeleteStageEvent(id);
                    setSelectedStageEventId(null);
                  }}
                />
              )}
            </div>

            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize monitor and timeline split"
              onMouseDown={(e) => {
                e.preventDefault();
                setDraggingSplit(true);
              }}
              className={`group flex h-1.5 shrink-0 cursor-row-resize items-center justify-center rounded transition ${
                draggingSplit ? 'bg-[var(--border-focus)]' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="h-0.5 w-10 rounded-full bg-[var(--border-strong)] group-hover:bg-[var(--text-muted)]" />
            </div>

            <TransportBar
              isPlaying={isPlaying}
              playhead={playhead}
              totalDuration={totalDuration}
              layoutMode={state.project.layoutMode}
              effectiveLayoutMode={currentStageState.layoutMode}
              loopRegion={state.project.loopRegion}
              masterVolume={state.project.masterVolume}
              isFullscreen={isMonitorFullscreen}
              showScrubber={false}
              readOnly={isReadOnlyRoom}
              onTogglePlay={togglePlay}
              onStop={handleStop}
              onSeek={handleSeek}
              onLayoutChange={handleLayoutChange}
              onMasterVolumeChange={handleMasterVolumeChange}
              onToggleLoop={() => {
                const curr = state.project.loopRegion ?? { enabled: false, inSec: 0, outSec: 16 };
                handleUpdateLoopRegion({ ...curr, enabled: !curr.enabled });
              }}
              onToggleFullscreen={() => void toggleMonitorFullscreen()}
              className="mb-2 shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            />

            <div className="flex-1 min-h-0">
              <Timeline
                key={historyTick >= 0 ? 'timeline' : 'timeline'}
                resolvedTheme={resolvedTheme}
                tracks={[...state.tracks].sort((a, b) => a.order - b.order)}
                clips={state.clips}
                markers={state.markers ?? []}
                stageAutomation={state.stageAutomation ?? []}
                loopRegion={state.project.loopRegion ?? { enabled: false, inSec: 0, outSec: 16 }}
                waveforms={waveforms}
                peers={peers}
                blobTransfers={blobTransfers}
                readOnly={isReadOnlyRoom}
                playhead={playhead}
                totalDuration={totalDuration}
                selectedClipIds={selectedClipIds}
                selectedTrackId={selectedTrackId}
                selectedStageEventId={selectedStageEventId}
                pxPerSec={pxPerSec}
                snapEnabled={snapEnabled}
                onPxPerSecChange={setPxPerSec}
                onToggleSnap={() => setSnapEnabled((s) => !s)}
                canUndo={
                  roomClientRef.current
                    ? roomClientRef.current.binding.canUndo()
                    : historyRef.current.canUndo()
                }
                canRedo={
                  roomClientRef.current
                    ? roomClientRef.current.binding.canRedo()
                    : historyRef.current.canRedo()
                }
                onUndo={handleUndo}
                onRedo={handleRedo}
                onBeginEdit={handleBeginEdit}
                onEndEdit={handleEndEdit}
                onSelectClips={(ids, openInspector) => {
                  setSelectedClipIds(ids);
                  if (ids.length > 0) {
                    setSelectedTrackId(null);
                    setSelectedStageEventId(null);
                  }
                  if (openInspector) {
                    setShowInspector(true);
                  }
                }}
                onSelectTrack={(trackId, openInspector) => {
                  setSelectedTrackId(trackId);
                  if (trackId) {
                    setSelectedClipIds([]);
                    setSelectedStageEventId(null);
                  }
                  if (openInspector) {
                    setShowInspector(true);
                  }
                }}
                onSelectStageEvent={(eventId, openInspector) => {
                  setSelectedStageEventId(eventId);
                  if (eventId) {
                    setSelectedClipIds([]);
                    setSelectedTrackId(null);
                  }
                  if (openInspector) {
                    setShowInspector(true);
                  }
                }}
                onSeek={handleSeek}
                onAddEmptyTrack={handleAddEmptyTrack}
                onDuplicateTrack={handleDuplicateTrack}
                onUpdateTrack={handleUpdateTrack}
                onDeleteTrack={handleDeleteTrack}
                onReorderTracks={handleReorderTracks}
                onDuplicateClip={handleDuplicateClip}
                onUpdateClip={handleUpdateClip}
                onUpdateClips={handleUpdateClips}
                onDeleteClip={handleDeleteClip}
                onCreateTrackWithClips={handleCreateTrackWithClips}
                onSplitClipAtPlayhead={handleSplitClipAtPlayhead}
                onAddMarker={handleAddMarkerAt}
                onUpdateMarker={handleUpdateMarker}
                onDeleteMarker={handleDeleteMarker}
                onUpdateLoopRegion={handleUpdateLoopRegion}
                onAddStageEvent={handleAddStageEvent}
                onUpdateStageEvent={handleUpdateStageEvent}
                onDeleteStageEvent={handleDeleteStageEvent}
              />
            </div>
          </>
        )}
      </div>

      {showAboutPiece && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowAboutPiece(false)}
        >
          <section
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 text-xs text-[var(--text-secondary)] shadow-xl"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    Brigitta Muntendorf — Public Privacy #1 Flute Cover (2013)
                  </span>
                  <span className="rounded bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                    for flute solo and fixed media · Social Composing
                  </span>
                </div>
                <p className="leading-relaxed">
                  <em>Flute Cover</em> is the first piece in Brigitta Muntendorf&apos;s series{' '}
                  <em>Public Privacy</em>, in which a live performer enters into a dialogue with
                  YouTube instrumentalists. Amateur and professional flute covers of popular songs
                  are collaged into a social-media-inspired grid, exploring virtuosity, everyday
                  living spaces, and the boundary between private and public—before private-environment
                  performer feeds progressively displace the YouTube videos.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href="https://brigitta-muntendorf.de/works/public-privacy-1-flute-cover-2013/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                >
                  <span>Composer Work Page</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => setShowAboutPiece(false)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {showShortcutsModal && (
        <ShortcutsModal onClose={() => setShowShortcutsModal(false)} />
      )}

      {showDiagnosticsModal && (
        <DiagnosticsModal
          onClose={() => setShowDiagnosticsModal(false)}
          onRebuildCaches={handleRebuildCaches}
          onResetAllStorage={handleResetAllStorage}
        />
      )}

      {showAddModal && (
        <AddTakeModal
          defaultStartTime={playhead}
          engine={engineRef.current}
          onClose={() => setShowAddModal(false)}
          onSaveTake={handleSaveNewTake}
        />
      )}

      {showImportModal && (
        <ImportFcpxmlModal
          onClose={() => setShowImportModal(false)}
          onImport={handleImportFcpxml}
        />
      )}

      {showExportModal && (
        <ExportModal
          state={state}
          totalDuration={totalDuration}
          engine={engineRef.current}
          canvas={canvasRef.current}
          onClose={() => setShowExportModal(false)}
        />
      )}

      {showShareModal && (
        <ShareRoomModal
          activeRoom={activeRoom}
          connectionState={syncConnection}
          connectionError={syncError}
          peers={peers}
          blobTransfers={blobTransfers}
          defaultSyncUrl={readStoredString(
            SYNC_URL_STORAGE_KEY,
            getDefaultSyncBaseUrl()
          )}
          localName={localPeerName}
          onChangeLocalName={(name) => {
            setLocalPeerName(name);
            try {
              localStorage.setItem(PEER_NAME_STORAGE_KEY, name);
            } catch {
              undefined;
            }
          }}
          onCreateRoom={handleCreateRoom}
          onLeaveRoom={handleLeaveRoom}
          onClose={() => setShowShareModal(false)}
        />
      )}
    </div>
  );
}
