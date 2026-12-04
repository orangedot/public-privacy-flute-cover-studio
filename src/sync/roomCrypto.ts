export type RoomAccessMode = 'edit' | 'view';

export interface RoomSecrets {
  roomId: string;
  editSecret: string;
  viewSecret: string;
  editHash: string;
  viewHash: string;
}

export interface ParsedRoomLink {
  roomId: string;
  token: string;
  mode: RoomAccessMode;
}

async function sha256HexString(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < arr.length; i += 1) {
    out += arr[i].toString(16).padStart(2, '0');
  }
  return out;
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function deriveCapabilityHash(
  token: string,
  mode: RoomAccessMode
): Promise<string> {
  return await sha256HexString(`${mode}:${token}`);
}

export async function deriveViewSecretFromEdit(editSecret: string): Promise<string> {
  const hex = await sha256HexString(`view-cap:${editSecret}`);
  return hex.slice(0, 44);
}

export async function generateRoomSecrets(): Promise<RoomSecrets> {
  const roomId = randomBase64Url(9);
  const editSecret = randomBase64Url(24);
  const viewSecret = await deriveViewSecretFromEdit(editSecret);
  const editHash = await deriveCapabilityHash(editSecret, 'edit');
  const viewHash = await deriveCapabilityHash(viewSecret, 'view');
  return { roomId, editSecret, viewSecret, editHash, viewHash };
}

export function parseRoomLocation(
  locationSearch: string,
  locationHash: string
): ParsedRoomLink | null {
  try {
    const query = new URLSearchParams(locationSearch);
    const roomId = query.get('room')?.trim();
    if (!roomId) {
      return null;
    }
    const cleanHash = locationHash.startsWith('#') ? locationHash.slice(1) : locationHash;
    const hashParams = new URLSearchParams(cleanHash);
    const token = hashParams.get('k')?.trim() ?? '';
    const mode: RoomAccessMode = hashParams.get('mode') === 'edit' ? 'edit' : 'view';
    if (!token) {
      return null;
    }
    return { roomId, token, mode };
  } catch {
    return null;
  }
}

export function buildRoomShareUrl(
  origin: string,
  pathname: string,
  roomId: string,
  token: string,
  mode: RoomAccessMode
): string {
  const base = `${origin}${pathname}?room=${encodeURIComponent(roomId)}`;
  return `${base}#k=${encodeURIComponent(token)}&mode=${mode}`;
}
