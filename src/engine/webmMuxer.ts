export interface MuxedPacket {
  trackNumber: 1 | 2;
  timestampMs: number;
  isKeyframe: boolean;
  data: Uint8Array;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function encodeSizeVint(size: number): Uint8Array {
  if (size < 127) {
    return new Uint8Array([0x80 | size]);
  }
  if (size < 16383) {
    return new Uint8Array([0x40 | (size >> 8), size & 0xff]);
  }
  if (size < 2097151) {
    return new Uint8Array([0x20 | (size >> 16), (size >> 8) & 0xff, size & 0xff]);
  }
  return new Uint8Array([
    0x10 | ((size >>> 24) & 0x0f),
    (size >>> 16) & 0xff,
    (size >>> 8) & 0xff,
    size & 0xff,
  ]);
}

function ebmlElement(id: number[], payload: Uint8Array): Uint8Array {
  return concatBytes([new Uint8Array(id), encodeSizeVint(payload.length), payload]);
}

function ebmlString(id: number[], value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  return ebmlElement(id, bytes);
}

function ebmlUint(id: number[], value: number): Uint8Array {
  if (value === 0) {
    return ebmlElement(id, new Uint8Array([0]));
  }
  const bytes: number[] = [];
  let v = value;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return ebmlElement(id, new Uint8Array(bytes));
}

function ebmlFloat64(id: number[], value: number): Uint8Array {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, value, false);
  return ebmlElement(id, new Uint8Array(buf));
}

function createOpusHead(sampleRate: number, channels: number): Uint8Array {
  const buf = new Uint8Array(19);
  const magic = new TextEncoder().encode('OpusHead');
  buf.set(magic, 0);
  buf[8] = 1;
  buf[9] = channels;
  const view = new DataView(buf.buffer);
  view.setUint16(10, 0, true);
  view.setUint32(12, sampleRate, true);
  view.setUint16(16, 0, true);
  buf[18] = 0;
  return buf;
}

function buildSimpleBlock(packet: MuxedPacket, clusterTimeMs: number): Uint8Array {
  const relTime = Math.max(-32768, Math.min(32767, Math.round(packet.timestampMs - clusterTimeMs)));
  const header = new Uint8Array(4);
  header[0] = 0x80 | packet.trackNumber;
  header[1] = (relTime >> 8) & 0xff;
  header[2] = relTime & 0xff;
  header[3] = packet.isKeyframe ? 0x80 : 0x00;
  const payload = concatBytes([header, packet.data]);
  return ebmlElement([0xa3], payload);
}

export function muxWebm(
  packets: MuxedPacket[],
  width: number,
  height: number,
  durationMs: number,
  sampleRate: number,
  channels: number,
  videoCodecId: 'V_VP8' | 'V_VP9' = 'V_VP8'
): Blob {
  const ebmlHeader = ebmlElement(
    [0x1a, 0x45, 0xdf, 0xa3],
    concatBytes([
      ebmlUint([0x42, 0x86], 1),
      ebmlUint([0x42, 0xf7], 1),
      ebmlUint([0x42, 0xf2], 4),
      ebmlUint([0x42, 0xf3], 8),
      ebmlString([0x42, 0x82], 'webm'),
      ebmlUint([0x42, 0x87], 2),
      ebmlUint([0x42, 0x85], 2),
    ])
  );

  const segmentInfo = ebmlElement(
    [0x15, 0x49, 0xa9, 0x66],
    concatBytes([
      ebmlUint([0x2a, 0xd7, 0xb1], 1000000),
      ebmlFloat64([0x44, 0x89], durationMs),
      ebmlString([0x4d, 0x80], 'FluteChainStudio'),
      ebmlString([0x57, 0x41], 'FluteChainStudio'),
    ])
  );

  const videoTrack = ebmlElement(
    [0xae],
    concatBytes([
      ebmlUint([0xd7], 1),
      ebmlUint([0x73, 0xc5], 1),
      ebmlUint([0x83], 1),
      ebmlUint([0x9c], 0),
      ebmlString([0x86], videoCodecId),
      ebmlElement(
        [0xe0],
        concatBytes([ebmlUint([0xb0], width), ebmlUint([0xba], height)])
      ),
    ])
  );

  const audioTrack = ebmlElement(
    [0xae],
    concatBytes([
      ebmlUint([0xd7], 2),
      ebmlUint([0x73, 0xc5], 2),
      ebmlUint([0x83], 2),
      ebmlUint([0x9c], 0),
      ebmlString([0x86], 'A_OPUS'),
      ebmlElement([0x63, 0xa2], createOpusHead(sampleRate, channels)),
      ebmlElement(
        [0xe1],
        concatBytes([
          ebmlFloat64([0xb5], sampleRate),
          ebmlUint([0x9f], channels),
        ])
      ),
    ])
  );

  const tracksElement = ebmlElement(
    [0x16, 0x54, 0xae, 0x6b],
    concatBytes([videoTrack, audioTrack])
  );

  const sorted = [...packets].sort((a, b) => a.timestampMs - b.timestampMs);
  const clusters: Uint8Array[] = [];
  let clusterStartMs = 0;
  let clusterBlocks: Uint8Array[] = [];

  for (const pkt of sorted) {
    const shouldSplit =
      clusterBlocks.length > 0 &&
      ((pkt.trackNumber === 1 && pkt.isKeyframe && pkt.timestampMs - clusterStartMs >= 2000) ||
        pkt.timestampMs - clusterStartMs >= 25000);

    if (shouldSplit) {
      clusters.push(
        ebmlElement(
          [0x1f, 0x43, 0xb6, 0x75],
          concatBytes([ebmlUint([0xe7], Math.round(clusterStartMs)), ...clusterBlocks])
        )
      );
      clusterStartMs = Math.max(0, Math.round(pkt.timestampMs));
      clusterBlocks = [];
    } else if (clusterBlocks.length === 0) {
      clusterStartMs = Math.max(0, Math.round(pkt.timestampMs));
    }

    clusterBlocks.push(buildSimpleBlock(pkt, clusterStartMs));
  }

  if (clusterBlocks.length > 0) {
    clusters.push(
      ebmlElement(
        [0x1f, 0x43, 0xb6, 0x75],
        concatBytes([ebmlUint([0xe7], Math.round(clusterStartMs)), ...clusterBlocks])
      )
    );
  }

  const segmentPayload = concatBytes([segmentInfo, tracksElement, ...clusters]);
  const segment = ebmlElement([0x18, 0x53, 0x80, 0x67], segmentPayload);
  const full = concatBytes([ebmlHeader, segment]);
  return new Blob([full.buffer as ArrayBuffer], { type: 'video/webm' });
}
