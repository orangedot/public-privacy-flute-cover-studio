import type {
  ClipFraming,
  LayoutMode,
  StageAutomationEvent,
  Track,
} from '../types/studio';

export interface ActiveVideoTile {
  clipId: string;
  track: Track;
  video?: HTMLVideoElement;
  image?: HTMLImageElement;
  fallbackCanvas?: HTMLCanvasElement;
  opacity: number;
  framing?: ClipFraming;
}

export interface EvaluatedStageState {
  layoutMode: LayoutMode;
  previousLayoutMode: LayoutMode;
  transitionProgress: number;
  displacement: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  rounded: boolean;
  tileOpacity: number;
  tileScale: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

export function evaluateStageAutomation(
  events: StageAutomationEvent[],
  fallbackLayout: LayoutMode,
  timeSec: number
): EvaluatedStageState {
  if (!events || events.length === 0) {
    return {
      layoutMode: fallbackLayout,
      previousLayoutMode: fallbackLayout,
      transitionProgress: 1,
      displacement: 0.21,
    };
  }

  const sorted = [...events].sort((a, b) => a.timeSec - b.timeSec);
  let prevIdx = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].timeSec <= timeSec) {
      prevIdx = i;
    } else {
      break;
    }
  }

  if (prevIdx === -1) {
    const first = sorted[0];
    return {
      layoutMode: fallbackLayout,
      previousLayoutMode: fallbackLayout,
      transitionProgress: 1,
      displacement: clamp01(first.displacement),
    };
  }

  const curr = sorted[prevIdx];
  const prev = prevIdx > 0 ? sorted[prevIdx - 1] : null;
  const next = prevIdx + 1 < sorted.length ? sorted[prevIdx + 1] : null;

  let displacement = clamp01(curr.displacement);
  if (next && next.timeSec > curr.timeSec) {
    const ratio = (timeSec - curr.timeSec) / (next.timeSec - curr.timeSec);
    displacement = clamp01(
      curr.displacement + (next.displacement - curr.displacement) * smoothstep(ratio)
    );
  }

  const crossfade = Math.max(0, Math.min(3, curr.crossfadeSec));
  const elapsedSinceEvent = timeSec - curr.timeSec;
  if (crossfade > 0 && elapsedSinceEvent < crossfade) {
    const prevLayout = prev ? prev.layoutMode : fallbackLayout;
    return {
      layoutMode: curr.layoutMode,
      previousLayoutMode: prevLayout,
      transitionProgress: smoothstep(elapsedSinceEvent / crossfade),
      displacement,
    };
  }

  return {
    layoutMode: curr.layoutMode,
    previousLayoutMode: curr.layoutMode,
    transitionProgress: 1,
    displacement,
  };
}

function computeGridInRegion(
  count: number,
  regionX: number,
  regionY: number,
  regionW: number,
  regionH: number,
  pad: number,
  gap: number,
  rounded: boolean,
  tileOpacity = 1,
  tileScale = 1
): Rect[] {
  if (count <= 0) {
    return [];
  }
  if (count === 1) {
    return [
      {
        x: regionX + pad,
        y: regionY + pad,
        w: regionW - pad * 2,
        h: regionH - pad * 2,
        rounded,
        tileOpacity,
        tileScale,
      },
    ];
  }
  const cols = count <= 2 ? 2 : count <= 4 ? 2 : Math.ceil(Math.sqrt(count));
  const rows = count <= 2 ? 1 : count <= 4 ? 2 : Math.ceil(count / cols);
  const tileW = (regionW - pad * 2 - gap * (cols - 1)) / cols;
  const tileH = (regionH - pad * 2 - gap * (rows - 1)) / rows;

  return Array.from({ length: count }, (_, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    return {
      x: regionX + pad + col * (tileW + gap),
      y: regionY + pad + row * (tileH + gap),
      w: tileW,
      h: tileH,
      rounded,
      tileOpacity,
      tileScale,
    };
  });
}

function computeTileRects(
  tiles: ActiveVideoTile[],
  width: number,
  height: number,
  mode: LayoutMode,
  displacement: number,
  reserveEmptyStageSlots = false
): Rect[] {
  const count = tiles.length;
  if (count <= 0) {
    return [];
  }

  if (mode === 'stage') {
    const collageIndices: number[] = [];
    const soloistIndices: number[] = [];
    tiles.forEach((tile, idx) => {
      if (tile.track.stageRole === 'soloist') {
        soloistIndices.push(idx);
      } else {
        collageIndices.push(idx);
      }
    });

    const d = clamp01(displacement);
    if (
      (collageIndices.length > 0 && soloistIndices.length > 0) ||
      reserveEmptyStageSlots
    ) {
      const collageWidthFraction = Math.max(0.2, 0.72 - d * 0.52);
      const splitX = Math.round(width * collageWidthFraction);
      const collageOpacity = 1 - d * 0.62;
      const collageScale = 1 - d * 0.14;

      const collageRects = computeGridInRegion(
        collageIndices.length,
        0,
        0,
        splitX,
        height,
        12,
        10,
        true,
        collageOpacity,
        collageScale
      );
      const soloistRects = computeGridInRegion(
        soloistIndices.length,
        splitX,
        0,
        width - splitX,
        height,
        12,
        10,
        true,
        1,
        1
      );
      const out = new Array<Rect>(count);
      collageIndices.forEach((origIdx, i) => {
        out[origIdx] = collageRects[i];
      });
      soloistIndices.forEach((origIdx, i) => {
        out[origIdx] = soloistRects[i];
      });
      return out;
    }

    return computeGridInRegion(
      count,
      0,
      0,
      width,
      height,
      count > 1 ? 12 : 0,
      12,
      count > 1,
      collageIndices.length === count ? 1 - d * 0.35 : 1,
      1
    );
  }

  if (mode === 'pip' && count > 1) {
    const rects: Rect[] = [
      { x: 0, y: 0, w: width, h: height, rounded: false, tileOpacity: 1, tileScale: 1 },
    ];
    const pipW = Math.round(width * 0.24);
    const pipH = Math.round(pipW * (9 / 16));
    const margin = 20;
    const gap = 12;
    const pipCount = count - 1;
    for (let i = 0; i < pipCount; i += 1) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = width - margin - (col + 1) * pipW - col * gap;
      const y = height - margin - (row + 1) * pipH - row * gap;
      rects.push({ x, y, w: pipW, h: pipH, rounded: true, tileOpacity: 1, tileScale: 1 });
    }
    return rects;
  }

  if (mode === 'side-by-side') {
    const gap = count > 1 ? 12 : 0;
    const pad = count > 1 ? 12 : 0;
    const availW = width - pad * 2 - gap * (count - 1);
    const tileW = availW / count;
    const tileH = height - pad * 2;
    return Array.from({ length: count }, (_, i) => ({
      x: pad + i * (tileW + gap),
      y: pad,
      w: tileW,
      h: tileH,
      rounded: count > 1,
      tileOpacity: 1,
      tileScale: 1,
    }));
  }

  if (count === 1) {
    return [{ x: 0, y: 0, w: width, h: height, rounded: false, tileOpacity: 1, tileScale: 1 }];
  }

  return computeGridInRegion(count, 0, 0, width, height, 12, 12, true, 1, 1);
}

function interpolateRect(a: Rect, b: Rect, t: number): Rect {
  const k = clamp01(t);
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    w: a.w + (b.w - a.w) * k,
    h: a.h + (b.h - a.h) * k,
    rounded: k < 0.5 ? a.rounded : b.rounded,
    tileOpacity: a.tileOpacity + (b.tileOpacity - a.tileOpacity) * k,
    tileScale: a.tileScale + (b.tileScale - a.tileScale) * k,
  };
}

function drawRoundedPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawFramedMedia(
  ctx: CanvasRenderingContext2D,
  media: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  vw: number,
  vh: number,
  rect: Rect,
  framing?: ClipFraming
): void {
  const safeW = vw || 640;
  const safeH = vh || 360;
  const fitMode = framing?.fitMode ?? 'cover';
  const focalX = clamp01(framing?.focalX ?? 0.5);
  const focalY = clamp01(framing?.focalY ?? 0.5);
  const zoom = Math.max(1, Math.min(3, framing?.scale ?? 1));
  const flipX = Boolean(framing?.flipX);

  ctx.save();
  if (flipX) {
    ctx.translate(rect.x + rect.w, rect.y);
    ctx.scale(-1, 1);
  } else {
    ctx.translate(rect.x, rect.y);
  }

  const mediaRatio = safeW / safeH;
  const rectRatio = rect.w / rect.h;

  if (fitMode === 'contain') {
    ctx.fillStyle = '#141715';
    ctx.fillRect(0, 0, rect.w, rect.h);
    let drawW = rect.w;
    let drawH = rect.h;
    if (mediaRatio > rectRatio) {
      drawH = rect.w / mediaRatio;
    } else {
      drawW = rect.h * mediaRatio;
    }
    drawW *= zoom;
    drawH *= zoom;
    const dx = (rect.w - drawW) * focalX;
    const dy = (rect.h - drawH) * focalY;
    ctx.drawImage(media, 0, 0, safeW, safeH, dx, dy, drawW, drawH);
    ctx.restore();
    return;
  }

  let sw = safeW;
  let sh = safeH;
  if (mediaRatio > rectRatio) {
    sw = safeH * rectRatio;
  } else {
    sh = safeW / rectRatio;
  }
  sw /= zoom;
  sh /= zoom;

  const sx = (safeW - sw) * focalX;
  const sy = (safeH - sh) * focalY;
  ctx.drawImage(media, sx, sy, sw, sh, 0, 0, rect.w, rect.h);
  ctx.restore();
}

export interface RenderCompositeOptions {
  showEmptyStageSlots?: boolean;
}

function drawEmptyStageSlot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  subtitle: string
): void {
  if (w < 48 || h < 48) {
    return;
  }
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
  drawRoundedPath(ctx, x, y, w, h, 12);
  ctx.fill();

  ctx.setLineDash([7, 6]);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.lineWidth = 1.5;
  drawRoundedPath(ctx, x, y, w, h, 12);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.textAlign = 'center';
  ctx.font = '500 13px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(232, 234, 240, 0.72)';
  ctx.fillText(title, x + w / 2, y + h / 2 - 6, Math.max(40, w - 24));
  ctx.font = '400 11px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(154, 163, 156, 0.65)';
  ctx.fillText(subtitle, x + w / 2, y + h / 2 + 13, Math.max(40, w - 24));
  ctx.textAlign = 'start';
  ctx.restore();
}

export function renderCompositeFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  tiles: ActiveVideoTile[],
  layoutMode: LayoutMode,
  stageState?: EvaluatedStageState,
  options?: RenderCompositeOptions
): void {
  ctx.fillStyle = '#181B19';
  ctx.fillRect(0, 0, width, height);

  const effectiveLayout = stageState?.layoutMode ?? layoutMode;
  const displacement = stageState?.displacement ?? 0.21;
  const showEmptyStageSlots = Boolean(options?.showEmptyStageSlots && effectiveLayout === 'stage');

  if (tiles.length === 0) {
    if (showEmptyStageSlots) {
      const d = clamp01(displacement);
      const splitX = Math.round(width * Math.max(0.2, 0.72 - d * 0.52));
      drawEmptyStageSlot(
        ctx,
        12,
        12,
        splitX - 18,
        height - 24,
        'Grid Collage',
        'No active clip'
      );
      drawEmptyStageSlot(
        ctx,
        splitX + 6,
        12,
        width - splitX - 18,
        height - 24,
        'Solo Stage',
        'No active clip'
      );
      return;
    }

    ctx.font = '500 18px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#9AA39C';
    ctx.fillText('No active performers at playhead', width / 2, height / 2 - 6);
    ctx.font = '400 13px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#6E7770';
    ctx.fillText('Scrub timeline or add a new flute take', width / 2, height / 2 + 18);
    ctx.textAlign = 'start';
    return;
  }

  const toRects = computeTileRects(
    tiles,
    width,
    height,
    effectiveLayout,
    displacement,
    showEmptyStageSlots
  );

  let rects = toRects;
  if (
    stageState &&
    stageState.transitionProgress < 1 &&
    stageState.previousLayoutMode !== stageState.layoutMode
  ) {
    const fromRects = computeTileRects(
      tiles,
      width,
      height,
      stageState.previousLayoutMode,
      displacement,
      false
    );
    rects = toRects.map((r, idx) =>
      interpolateRect(fromRects[idx] ?? r, r, stageState.transitionProgress)
    );
  }

  if (showEmptyStageSlots) {
    const hasCollage = tiles.some((t) => t.track.stageRole !== 'soloist');
    const hasSoloist = tiles.some((t) => t.track.stageRole === 'soloist');
    const d = clamp01(displacement);
    const splitX = Math.round(width * Math.max(0.2, 0.72 - d * 0.52));
    if (!hasCollage) {
      drawEmptyStageSlot(
        ctx,
        12,
        12,
        splitX - 18,
        height - 24,
        'Grid Collage',
        'No active clip'
      );
    }
    if (!hasSoloist) {
      drawEmptyStageSlot(
        ctx,
        splitX + 6,
        12,
        width - splitX - 18,
        height - 24,
        'Solo Stage',
        'No active clip'
      );
    }
  }

  for (let i = 0; i < tiles.length; i += 1) {
    const tile = tiles[i];
    const baseRect = rects[i];
    const scale = baseRect.tileScale;
    const scaledW = baseRect.w * scale;
    const scaledH = baseRect.h * scale;
    const rect: Rect = {
      ...baseRect,
      x: baseRect.x + (baseRect.w - scaledW) / 2,
      y: baseRect.y + (baseRect.h - scaledH) / 2,
      w: scaledW,
      h: scaledH,
    };

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, tile.opacity * baseRect.tileOpacity));
    if (rect.rounded) {
      drawRoundedPath(ctx, rect.x, rect.y, rect.w, rect.h, 12);
      ctx.clip();
    }

    if (tile.image && tile.image.complete && tile.image.naturalWidth > 0) {
      drawFramedMedia(
        ctx,
        tile.image,
        tile.image.naturalWidth,
        tile.image.naturalHeight,
        rect,
        tile.framing
      );
    } else if (tile.video && tile.video.readyState >= 2) {
      if (tile.video.videoWidth > 0) {
        drawFramedMedia(
          ctx,
          tile.video,
          tile.video.videoWidth,
          tile.video.videoHeight,
          rect,
          tile.framing
        );
      } else {
        ctx.fillStyle = '#262B28';
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      }
    } else if (tile.fallbackCanvas && tile.fallbackCanvas.width > 0) {
      drawFramedMedia(
        ctx,
        tile.fallbackCanvas,
        tile.fallbackCanvas.width,
        tile.fallbackCanvas.height,
        rect,
        tile.framing
      );
    } else {
      ctx.fillStyle = '#242826';
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }

    const labelText = `${tile.track.performer} · ${tile.track.instrument}`;
    ctx.font = '500 13px system-ui, -apple-system, sans-serif';
    const textWidth = ctx.measureText(labelText).width;
    const pillX = rect.x + 12;
    const pillY = rect.y + rect.h - 34;
    const pillW = Math.min(rect.w - 24, textWidth + 20);
    const pillH = 24;

    if (pillW > 24) {
      ctx.fillStyle = 'rgba(24, 27, 25, 0.72)';
      drawRoundedPath(ctx, pillX, pillY, pillW, pillH, 6);
      ctx.fill();

      ctx.fillStyle = '#F6F4EF';
      ctx.fillText(labelText, pillX + 10, pillY + 16, pillW - 16);
    }
    ctx.restore();

    if (rect.rounded) {
      ctx.save();
      ctx.strokeStyle =
        tile.track.stageRole === 'soloist' && effectiveLayout === 'stage'
          ? 'rgba(233, 239, 230, 0.45)'
          : 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth =
        tile.track.stageRole === 'soloist' && effectiveLayout === 'stage' ? 2 : 1.5;
      drawRoundedPath(ctx, rect.x, rect.y, rect.w, rect.h, 12);
      ctx.stroke();
      ctx.restore();
    }
  }
}
