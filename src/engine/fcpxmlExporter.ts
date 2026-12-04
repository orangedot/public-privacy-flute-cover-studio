import type { Clip, StudioState, Track } from '../types/studio';

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function toFcpRationalTime(seconds: number, timebase = 2400): string {
  const safe = Math.max(0, seconds);
  const ticks = Math.round(safe * timebase);
  if (ticks === 0) {
    return '0s';
  }
  const divisor = gcd(ticks, timebase);
  const num = ticks / divisor;
  const den = timebase / divisor;
  if (den === 1) {
    return `${num}s`;
  }
  return `${num}/${den}s`;
}

function gainToDbString(volume: number): string {
  if (volume <= 0.0001) {
    return '-96dB';
  }
  const db = 20 * Math.log10(volume);
  return `${db.toFixed(2)}dB`;
}

interface SpineSegment {
  kind: 'clip' | 'gap';
  timelineStart: number;
  duration: number;
  mediaStart: number;
  clip?: Clip;
  track?: Track;
  children: Array<{ clip: Clip; track: Track; lane: number }>;
}

export function exportFcpxml(state: StudioState): string {
  const sortedTracks = [...state.tracks].sort((a, b) => a.order - b.order);
  const trackMap = new Map(sortedTracks.map((t) => [t.id, t]));

  const assetByFile = new Map<
    string,
    { id: string; name: string; opfsFileName: string; duration: number; hasVideo: boolean; hasAudio: boolean }
  >();

  let assetCounter = 1;
  for (const clip of state.clips) {
    const existing = assetByFile.get(clip.opfsFileName);
    const dur = Math.max(clip.sourceDuration, clip.trimEnd, 0.5);
    if (!existing) {
      const isAudioOnly = clip.mediaKind === 'audio' || clip.opfsFileName.toLowerCase().endsWith('.wav');
      const isImage = clip.mediaKind === 'image';
      assetByFile.set(clip.opfsFileName, {
        id: `r${assetCounter}`,
        name: clip.name || clip.opfsFileName,
        opfsFileName: clip.opfsFileName,
        duration: dur,
        hasVideo: !isAudioOnly,
        hasAudio: !isImage && clip.hasAudio !== false,
      });
      assetCounter += 1;
    } else if (dur > existing.duration) {
      existing.duration = dur;
    }
  }

  let totalDuration = 0;
  for (const clip of state.clips) {
    const end = clip.startTime + Math.max(0.5, clip.trimEnd - clip.trimStart);
    if (end > totalDuration) {
      totalDuration = end;
    }
  }
  totalDuration = Math.max(1, totalDuration);

  const spineTrack =
    sortedTracks.find((t) => t.stageRole === 'soloist') ?? sortedTracks[0] ?? null;

  const trackLaneMap = new Map<string, number>();
  let nextLane = 1;
  for (const track of sortedTracks) {
    if (spineTrack && track.id === spineTrack.id) {
      trackLaneMap.set(track.id, 0);
    } else {
      trackLaneMap.set(track.id, nextLane);
      nextLane += 1;
    }
  }

  const spineClips = spineTrack
    ? state.clips
        .filter((c) => c.trackId === spineTrack.id)
        .sort((a, b) => a.startTime - b.startTime)
    : [];

  const segments: SpineSegment[] = [];
  let cursor = 0;

  for (const clip of spineClips) {
    const start = Math.max(cursor, clip.startTime);
    if (start > cursor + 0.001) {
      segments.push({
        kind: 'gap',
        timelineStart: cursor,
        duration: start - cursor,
        mediaStart: 0,
        children: [],
      });
    }
    const dur = Math.max(0.5, clip.trimEnd - clip.trimStart);
    segments.push({
      kind: 'clip',
      timelineStart: start,
      duration: dur,
      mediaStart: clip.trimStart,
      clip,
      track: spineTrack ?? undefined,
      children: [],
    });
    cursor = start + dur;
  }

  if (cursor < totalDuration || segments.length === 0) {
    segments.push({
      kind: 'gap',
      timelineStart: cursor,
      duration: Math.max(1, totalDuration - cursor),
      mediaStart: 0,
      children: [],
    });
  }

  const connectedClips = state.clips
    .filter((c) => !spineTrack || c.trackId !== spineTrack.id)
    .sort((a, b) => a.startTime - b.startTime);

  for (const clip of connectedClips) {
    const track = trackMap.get(clip.trackId);
    if (!track) {
      continue;
    }
    const lane = trackLaneMap.get(track.id) ?? 1;
    let host = segments[0];
    for (const seg of segments) {
      if (seg.timelineStart <= clip.startTime + 0.0001) {
        host = seg;
      } else {
        break;
      }
    }
    host.children.push({ clip, track, lane });
  }

  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<fcpxml version="1.10">');
  lines.push('  <resources>');
  lines.push(
    '    <format id="f0" name="FFVideoFormat1080p30" frameDuration="100/3000s" width="1920" height="1080"/>'
  );
  for (const asset of assetByFile.values()) {
    const src = `file:/media/${encodeURIComponent(asset.opfsFileName)}`;
    lines.push(
      `    <asset id="${asset.id}" name="${escapeXml(asset.name)}" src="${escapeXml(src)}" start="0s" duration="${toFcpRationalTime(asset.duration)}" hasVideo="${asset.hasVideo ? '1' : '0'}" hasAudio="${asset.hasAudio ? '1' : '0'}"/>`
    );
  }
  lines.push('  </resources>');
  lines.push('  <library>');
  lines.push('    <event name="Public Privacy #1 Flute Cover Studio">');
  lines.push(`      <project name="${escapeXml(state.project.title)}">`);
  lines.push(
    `        <sequence format="f0" duration="${toFcpRationalTime(totalDuration)}">`
  );
  lines.push('          <spine>');

  const renderAdjustments = (clip: Clip, track: Track | undefined, indent: string) => {
    if (track) {
      lines.push(
        `${indent}<adjust-volume amount="${gainToDbString(track.muted ? 0 : track.volume)}"/>`
      );
      lines.push(`${indent}<adjust-panner pan="${track.pan.toFixed(2)}"/>`);
    }
    const fadeIn = clip.fadeIn ?? 0;
    const fadeOut = clip.fadeOut ?? 0;
    if (fadeIn > 0 || fadeOut > 0) {
      lines.push(
        `${indent}<audio-fade fadeIn="${toFcpRationalTime(fadeIn)}" fadeOut="${toFcpRationalTime(fadeOut)}"/>`
      );
    }
  };

  for (const seg of segments) {
    if (seg.kind === 'gap') {
      const hasChildren = seg.children.length > 0;
      const gapTag = `            <gap name="Gap" offset="${toFcpRationalTime(seg.timelineStart)}" start="0s" duration="${toFcpRationalTime(seg.duration)}"${hasChildren ? '>' : '/>'}`;
      lines.push(gapTag);
      if (hasChildren) {
        for (const child of seg.children) {
          const asset = assetByFile.get(child.clip.opfsFileName);
          if (!asset) {
            continue;
          }
          const childDur = Math.max(0.5, child.clip.trimEnd - child.clip.trimStart);
          const childOffset = seg.mediaStart + (child.clip.startTime - seg.timelineStart);
          const roleLabel = child.track.stageRole === 'soloist' ? 'Solo' : 'Grid';
          lines.push(
            `              <asset-clip ref="${asset.id}" lane="${child.lane}" offset="${toFcpRationalTime(childOffset)}" name="${escapeXml(child.clip.name)}" start="${toFcpRationalTime(child.clip.trimStart)}" duration="${toFcpRationalTime(childDur)}" role="${roleLabel}">`
          );
          renderAdjustments(child.clip, child.track, '                ');
          lines.push('              </asset-clip>');
        }
        lines.push('            </gap>');
      }
      continue;
    }

    if (seg.clip) {
      const asset = assetByFile.get(seg.clip.opfsFileName);
      if (!asset) {
        continue;
      }
      const roleLabel = seg.track?.stageRole === 'soloist' ? 'Solo' : 'Grid';
      lines.push(
        `            <asset-clip ref="${asset.id}" offset="${toFcpRationalTime(seg.timelineStart)}" name="${escapeXml(seg.clip.name)}" start="${toFcpRationalTime(seg.clip.trimStart)}" duration="${toFcpRationalTime(seg.duration)}" role="${roleLabel}">`
      );
      renderAdjustments(seg.clip, seg.track, '              ');
      for (const child of seg.children) {
        const childAsset = assetByFile.get(child.clip.opfsFileName);
        if (!childAsset) {
          continue;
        }
        const childDur = Math.max(0.5, child.clip.trimEnd - child.clip.trimStart);
        const childOffset = seg.mediaStart + (child.clip.startTime - seg.timelineStart);
        const childRole = child.track.stageRole === 'soloist' ? 'Solo' : 'Grid';
        lines.push(
          `              <asset-clip ref="${childAsset.id}" lane="${child.lane}" offset="${toFcpRationalTime(childOffset)}" name="${escapeXml(child.clip.name)}" start="${toFcpRationalTime(child.clip.trimStart)}" duration="${toFcpRationalTime(childDur)}" role="${childRole}">`
        );
        renderAdjustments(child.clip, child.track, '                ');
        lines.push('              </asset-clip>');
      }
      lines.push('            </asset-clip>');
    }
  }

  lines.push('          </spine>');
  lines.push('        </sequence>');
  lines.push('      </project>');
  lines.push('    </event>');
  lines.push('  </library>');
  lines.push('</fcpxml>');
  return lines.join('\n');
}
