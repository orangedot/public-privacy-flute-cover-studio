export interface NtpSample {
  rttMs: number;
  offsetMs: number;
}

export interface TransportAnchor {
  state: 'playing' | 'paused';
  anchorTimelineSec: number;
  anchorServerMs: number;
  rate: number;
}

export function computeNtpOffsetFromSamples(samples: NtpSample[]): number {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = [...samples].sort((a, b) => a.rttMs - b.rttMs);
  const kept = sorted.length >= 4 ? sorted.slice(0, sorted.length - 1) : sorted;
  let sum = 0;
  for (const s of kept) {
    sum += s.offsetMs;
  }
  return Math.round(sum / kept.length);
}

export function computeEffectiveTransportTime(
  anchor: TransportAnchor,
  serverClockOffsetMs: number,
  nowMs = Date.now()
): number {
  if (anchor.state !== 'playing') {
    return Math.max(0, anchor.anchorTimelineSec);
  }
  const estimatedServerNowMs = nowMs + serverClockOffsetMs;
  const elapsedSec = (estimatedServerNowMs - anchor.anchorServerMs) / 1000;
  return Math.max(0, anchor.anchorTimelineSec + elapsedSec * anchor.rate);
}

export class NtpClockEstimator {
  private samples: NtpSample[] = [];
  private offsetMs = 0;

  public reset(): void {
    this.samples = [];
    this.offsetMs = 0;
  }

  public addPong(
    clientSendMs: number,
    serverRecvMs: number,
    serverSendMs: number,
    clientRecvMs = Date.now()
  ): number {
    const rttMs = Math.max(0, clientRecvMs - clientSendMs - (serverSendMs - serverRecvMs));
    const offsetMs = (serverRecvMs - clientSendMs + (serverSendMs - clientRecvMs)) / 2;
    this.samples.push({ rttMs, offsetMs });
    this.offsetMs = computeNtpOffsetFromSamples(this.samples);
    return this.offsetMs;
  }

  public getOffsetMs(): number {
    return this.offsetMs;
  }

  public getSampleCount(): number {
    return this.samples.length;
  }
}
