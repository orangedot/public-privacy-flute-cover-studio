import { AwsClient } from 'aws4fetch';
import { DurableObject } from 'cloudflare:workers';
import * as Y from 'yjs';

export interface Env {
  ROOM_DO: DurableObjectNamespace<RoomDurableObject>;
  MEDIA_BUCKET: R2Bucket;
  ALLOWED_ORIGIN: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
}

type RoomRole = 'edit' | 'view';

interface SocketAttachment {
  authenticated: boolean;
  role: RoomRole;
  clientId: string;
  name: string;
  color: string;
}

interface TransportPayload {
  state: 'playing' | 'paused';
  anchorTimelineSec: number;
  anchorServerMs: number;
  rate: number;
}

const MAX_BLOB_BYTES = 500 * 1024 * 1024;
const MSG_TYPE_YJS_UPDATE = 0x01;

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < arr.length; i += 1) {
    out += arr[i].toString(16).padStart(2, '0');
  }
  return out;
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function encodeYjsFrame(update: Uint8Array): Uint8Array {
  const frame = new Uint8Array(1 + update.byteLength);
  frame[0] = MSG_TYPE_YJS_UPDATE;
  frame.set(update, 1);
  return frame;
}

function corsHeaders(env: Env, request: Request): HeadersInit {
  const reqOrigin = request.headers.get('Origin');
  const allowOrigin =
    env.ALLOWED_ORIGIN === '*' ? reqOrigin || '*' : env.ALLOWED_ORIGIN;
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Room-Mode, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag',
  };
}

function jsonResponse(
  data: unknown,
  status: number,
  env: Env,
  request: Request
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(env, request),
    },
  });
}

export class RoomDurableObject extends DurableObject<Env> {
  private ydoc: Y.Doc | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_auth (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          edit_hash TEXT NOT NULL,
          view_hash TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS yjs_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          state BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS transport_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          state_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
    });
  }

  private getOrLoadDoc(): Y.Doc {
    if (this.ydoc) {
      return this.ydoc;
    }
    const doc = new Y.Doc();
    const row = this.ctx.storage.sql
      .exec<{ state: ArrayBuffer }>('SELECT state FROM yjs_state WHERE id = 1')
      .toArray()[0];
    if (row && row.state) {
      Y.applyUpdate(doc, new Uint8Array(row.state));
    }
    this.ydoc = doc;
    return doc;
  }

  private persistDoc(doc: Y.Doc): void {
    const encoded = Y.encodeStateAsUpdate(doc);
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO yjs_state (id, state, updated_at) VALUES (1, ?, ?)',
      encoded,
      Date.now()
    );
  }

  public async initRoom(
    editHash: string,
    viewHash: string
  ): Promise<{ ok: boolean; alreadyExists: boolean }> {
    const existing = this.ctx.storage.sql
      .exec<{ edit_hash: string }>('SELECT edit_hash FROM room_auth WHERE id = 1')
      .toArray()[0];
    if (existing) {
      return { ok: true, alreadyExists: true };
    }
    this.ctx.storage.sql.exec(
      'INSERT INTO room_auth (id, edit_hash, view_hash, created_at) VALUES (1, ?, ?, ?)',
      editHash,
      viewHash,
      Date.now()
    );
    return { ok: true, alreadyExists: false };
  }

  public async verifyCapability(
    token: string,
    mode: RoomRole
  ): Promise<{ ok: boolean; role: RoomRole | null }> {
    const auth = this.ctx.storage.sql
      .exec<{ edit_hash: string; view_hash: string }>(
        'SELECT edit_hash, view_hash FROM room_auth WHERE id = 1'
      )
      .toArray()[0];
    if (!auth) {
      return { ok: false, role: null };
    }
    const candidateEdit = await sha256Hex(`edit:${token}`);
    if (constantTimeEquals(candidateEdit, auth.edit_hash)) {
      return { ok: true, role: mode === 'view' ? 'view' : 'edit' };
    }
    const candidateView = await sha256Hex(`view:${token}`);
    if (constantTimeEquals(candidateView, auth.view_hash)) {
      return { ok: true, role: 'view' };
    }
    return { ok: false, role: null };
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const initialAttachment: SocketAttachment = {
      authenticated: false,
      role: 'view',
      clientId: '',
      name: 'Peer',
      color: '#C8D7C2',
    };
    server.serializeAttachment(initialAttachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;

    if (typeof message === 'string') {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(message) as Record<string, unknown>;
      } catch {
        return;
      }

      if (parsed.type === 'AUTH') {
        const token = String(parsed.token ?? '');
        const mode: RoomRole = parsed.mode === 'edit' ? 'edit' : 'view';
        const verified = await this.verifyCapability(token, mode);
        if (!verified.ok || !verified.role) {
          ws.send(JSON.stringify({ type: 'AUTH_ERROR', message: 'Invalid room key' }));
          ws.close(4003, 'Unauthorized');
          return;
        }
        const nextAtt: SocketAttachment = {
          authenticated: true,
          role: verified.role,
          clientId: String(parsed.clientId ?? crypto.randomUUID()),
          name: String(parsed.name ?? 'Flutist'),
          color: String(parsed.color ?? '#C8D7C2'),
        };
        ws.serializeAttachment(nextAtt);
        ws.send(
          JSON.stringify({
            type: 'AUTH_OK',
            role: nextAtt.role,
            clientId: nextAtt.clientId,
          })
        );

        const doc = this.getOrLoadDoc();
        const stateUpdate = Y.encodeStateAsUpdate(doc);
        if (stateUpdate.byteLength > 0) {
          ws.send(encodeYjsFrame(stateUpdate));
        }

        const transportRow = this.ctx.storage.sql
          .exec<{ state_json: string }>(
            'SELECT state_json FROM transport_state WHERE id = 1'
          )
          .toArray()[0];
        if (transportRow?.state_json) {
          ws.send(
            JSON.stringify({
              type: 'TRANSPORT',
              payload: JSON.parse(transportRow.state_json),
            })
          );
        }
        return;
      }

      if (!att?.authenticated) {
        ws.close(4001, 'Authentication required');
        return;
      }

      if (parsed.type === 'NTP_PING') {
        const nowMs = Date.now();
        ws.send(
          JSON.stringify({
            type: 'NTP_PONG',
            clientSendMs: parsed.clientSendMs,
            serverRecvMs: nowMs,
            serverSendMs: Date.now(),
          })
        );
        return;
      }

      if (parsed.type === 'AWARENESS') {
        this.broadcastJson(
          {
            type: 'AWARENESS',
            clientId: att.clientId,
            payload: parsed.payload,
          },
          ws
        );
        return;
      }

      if (parsed.type === 'TRANSPORT') {
        if (att.role !== 'edit') {
          return;
        }
        const payload = parsed.payload as TransportPayload;
        this.ctx.storage.sql.exec(
          'INSERT OR REPLACE INTO transport_state (id, state_json, updated_at) VALUES (1, ?, ?)',
          JSON.stringify(payload),
          Date.now()
        );
        this.broadcastJson({ type: 'TRANSPORT', payload, from: att.clientId }, ws);
      }
      return;
    }

    if (!att?.authenticated || att.role !== 'edit') {
      return;
    }

    const bytes = new Uint8Array(message);
    if (bytes.byteLength < 2 || bytes[0] !== MSG_TYPE_YJS_UPDATE) {
      return;
    }
    const update = bytes.subarray(1);
    const doc = this.getOrLoadDoc();
    Y.applyUpdate(doc, update);
    this.persistDoc(doc);
    this.broadcastBinary(bytes, ws);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att?.authenticated && att.clientId) {
      this.broadcastJson({ type: 'PEER_LEFT', clientId: att.clientId }, ws);
    }
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      ws.close(code, reason);
    } else {
      ws.close();
    }
  }

  private broadcastJson(data: unknown, exclude?: WebSocket): void {
    const msg = JSON.stringify(data);
    for (const client of this.ctx.getWebSockets()) {
      if (client === exclude || client.readyState !== WebSocket.OPEN) {
        continue;
      }
      const att = client.deserializeAttachment() as SocketAttachment | null;
      if (att?.authenticated) {
        client.send(msg);
      }
    }
  }

  private broadcastBinary(frame: Uint8Array, exclude?: WebSocket): void {
    for (const client of this.ctx.getWebSockets()) {
      if (client === exclude || client.readyState !== WebSocket.OPEN) {
        continue;
      }
      const att = client.deserializeAttachment() as SocketAttachment | null;
      if (att?.authenticated) {
        client.send(frame);
      }
    }
  }
}

function parseBearerToken(request: Request): {
  token: string;
  mode: RoomRole;
} {
  const auth = request.headers.get('Authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const modeHeader = request.headers.get('X-Room-Mode');
  const mode: RoomRole = modeHeader === 'edit' ? 'edit' : 'view';
  return { token, mode };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/api/rooms') {
      let body: { roomId?: string; editHash?: string; viewHash?: string };
      try {
        body = (await request.json()) as {
          roomId?: string;
          editHash?: string;
          viewHash?: string;
        };
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400, env, request);
      }
      const roomId = String(body.roomId ?? '').trim();
      const editHash = String(body.editHash ?? '').trim();
      const viewHash = String(body.viewHash ?? '').trim();
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(roomId) || !editHash || !viewHash) {
        return jsonResponse({ error: 'Invalid room payload' }, 400, env, request);
      }
      const stub = env.ROOM_DO.getByName(roomId);
      const res = await stub.initRoom(editHash, viewHash);
      return jsonResponse({ roomId, ...res }, 200, env, request);
    }

    const wsMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9_-]{6,64})\/ws$/);
    if (wsMatch && request.method === 'GET') {
      const roomId = wsMatch[1];
      const stub = env.ROOM_DO.getByName(roomId);
      return await stub.fetch(request);
    }

    const presignMatch = url.pathname.match(
      /^\/api\/rooms\/([A-Za-z0-9_-]{6,64})\/blobs\/([a-f0-9]{64})\/presign$/
    );
    if (presignMatch && request.method === 'POST') {
      const [, roomId, sha256] = presignMatch;
      const { token, mode } = parseBearerToken(request);
      const stub = env.ROOM_DO.getByName(roomId);
      const auth = await stub.verifyCapability(token, mode);
      if (!auth.ok || !auth.role) {
        return jsonResponse({ error: 'Unauthorized' }, 403, env, request);
      }

      let action: 'GET' | 'PUT' = 'GET';
      try {
        const body = (await request.json()) as { method?: string };
        if (body.method === 'PUT') {
          action = 'PUT';
        }
      } catch {
        action = 'GET';
      }

      if (action === 'PUT' && auth.role !== 'edit') {
        return jsonResponse({ error: 'Read-only room link' }, 403, env, request);
      }

      if (
        env.CLOUDFLARE_ACCOUNT_ID &&
        env.R2_ACCESS_KEY_ID &&
        env.R2_SECRET_ACCESS_KEY
      ) {
        const aws = new AwsClient({
          accessKeyId: env.R2_ACCESS_KEY_ID,
          secretAccessKey: env.R2_SECRET_ACCESS_KEY,
          service: 's3',
          region: 'auto',
        });
        const bucketName = env.R2_BUCKET_NAME || 'flute-chain-media';
        const objectUrl = new URL(
          `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com/${bucketName}/rooms/${roomId}/blobs/${sha256}`
        );
        objectUrl.searchParams.set('X-Amz-Expires', '900');
        const signed = await aws.sign(
          new Request(objectUrl.toString(), { method: action }),
          { aws: { signQuery: true } }
        );
        return jsonResponse({ presignedUrl: signed.url, method: action }, 200, env, request);
      }

      return jsonResponse(
        {
          directWorkerUrl: `${url.origin}/api/rooms/${roomId}/blobs/${sha256}`,
          method: action,
        },
        200,
        env,
        request
      );
    }

    const blobMatch = url.pathname.match(
      /^\/api\/rooms\/([A-Za-z0-9_-]{6,64})\/blobs\/([a-f0-9]{64})$/
    );
    if (blobMatch) {
      const [, roomId, sha256] = blobMatch;
      const { token, mode } = parseBearerToken(request);
      const stub = env.ROOM_DO.getByName(roomId);
      const auth = await stub.verifyCapability(token, mode);
      if (!auth.ok || !auth.role) {
        return jsonResponse({ error: 'Unauthorized' }, 403, env, request);
      }

      const r2Key = `rooms/${roomId}/blobs/${sha256}`;

      if (request.method === 'HEAD') {
        const head = await env.MEDIA_BUCKET.head(r2Key);
        if (!head) {
          return new Response(null, { status: 404, headers: corsHeaders(env, request) });
        }
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Length': String(head.size),
            ETag: head.httpEtag,
            'Accept-Ranges': 'bytes',
            ...corsHeaders(env, request),
          },
        });
      }

      if (request.method === 'PUT') {
        if (auth.role !== 'edit') {
          return jsonResponse({ error: 'Read-only room link' }, 403, env, request);
        }
        const contentLength = Number(request.headers.get('Content-Length') ?? '0');
        if (contentLength > MAX_BLOB_BYTES) {
          return jsonResponse({ error: 'Blob exceeds 500 MB limit' }, 413, env, request);
        }
        if (!request.body) {
          return jsonResponse({ error: 'Empty body' }, 400, env, request);
        }
        const contentType =
          request.headers.get('Content-Type') || 'application/octet-stream';
        const putObj = await env.MEDIA_BUCKET.put(r2Key, request.body, {
          httpMetadata: { contentType },
          customMetadata: {
            roomId,
            sha256,
            pinned: 'false',
            uploadedAt: String(Date.now()),
          },
        });
        return jsonResponse(
          { ok: true, key: r2Key, size: putObj.size, etag: putObj.httpEtag },
          200,
          env,
          request
        );
      }

      if (request.method === 'GET') {
        const rangeHeader = request.headers.get('Range');
        const obj = await env.MEDIA_BUCKET.get(
          r2Key,
          rangeHeader ? { range: request.headers } : undefined
        );
        if (!obj) {
          return jsonResponse({ error: 'Blob not found' }, 404, env, request);
        }

        const headers = new Headers(corsHeaders(env, request));
        obj.writeHttpMetadata(headers);
        headers.set('ETag', obj.httpEtag);
        headers.set('Accept-Ranges', 'bytes');

        if (rangeHeader && obj.range) {
          const rangeObj = obj.range as { offset?: number; length?: number };
          const start = rangeObj.offset ?? 0;
          const len = rangeObj.length ?? obj.size - start;
          const end = Math.max(start, start + len - 1);
          headers.set('Content-Range', `bytes ${start}-${end}/${obj.size}`);
          headers.set('Content-Length', String(len));
          return new Response(obj.body, { status: 206, headers });
        }

        headers.set('Content-Length', String(obj.size));
        return new Response(obj.body, { status: 200, headers });
      }
    }

    return jsonResponse({ error: 'Not found' }, 404, env, request);
  },
};
