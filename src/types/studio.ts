export type LayoutMode = 'auto' | 'side-by-side' | 'pip' | 'stage';

export type StageRole = 'collage' | 'soloist';

export type MediaKind = 'video' | 'audio' | 'image';

export interface ClipFraming {
  fitMode: 'cover' | 'contain';
  focalX: number;
  focalY: number;
  scale: number;
  flipX: boolean;
}

export interface TimelineMarker {
  id: string;
  timeSec: number;
  label: string;
  color: string;
}

export interface LoopRegion {
  enabled: boolean;
  inSec: number;
  outSec: number;
}

export interface StageAutomationEvent {
  id: string;
  timeSec: number;
  layoutMode: LayoutMode;
  crossfadeSec: number;
  displacement: number;
}

export interface Track {
  id: string;
  name: string;
  performer: string;
  instrument: string;
  role: string;
  stageRole?: StageRole;
  color: string;
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  order: number;
}

export interface Clip {
  id: string;
  trackId: string;
  opfsFileName: string;
  name: string;
  startTime: number;
  trimStart: number;
  trimEnd: number;
  sourceDuration: number;
  fadeIn?: number;
  fadeOut?: number;
  disabled?: boolean;
  mediaKind?: MediaKind;
  hasAudio?: boolean;
  contentHash?: string;
  mimeType?: string;
  framing?: ClipFraming;
}

export interface ProjectMeta {
  id: string;
  title: string;
  layoutMode: LayoutMode;
  masterVolume: number;
  seeded: boolean;
  updatedAt: number;
  loopRegion?: LoopRegion;
}

export interface StudioState {
  project: ProjectMeta;
  tracks: Track[];
  clips: Clip[];
  markers?: TimelineMarker[];
  stageAutomation?: StageAutomationEvent[];
}
