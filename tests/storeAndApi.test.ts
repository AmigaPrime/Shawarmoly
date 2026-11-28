import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import handler from '../api/index';
import { createInitialGameState } from '../server/gameEngine';
import { handleApiRequest } from '../server/httpApi';
import {
  MemoryRoomStore,
  type StoredRoomRecord,
  type UpstashRestRoomStore,
  getRoomStore,
} from '../server/store';
import {
  AUCTION_DURATION_MS,
  GAME_SCHEMA_VERSION,
  MAX_PLAYERS,
  STARTING_REROLL_TOKENS,
} from '../shared/constants';
import type { ClientMessage, GameEvent, GameState } from '../shared/types';

let activeServer: http.Server | null = null;

async function startVercelHandlerServer(botDelayMs = 20): Promise<number> {
  const srv = http.createServer((req, res) => {
    void handler(req, res);
  });
  activeServer = srv;
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', reject);
      resolve();
    });
  });
  const addr = srv.address();
  if (!addr || typeof addr === 'string') throw new Error('Invalid address');
  void botDelayMs;
  return addr.port;
}

async function startCustomApiServer(botDelayMs = 20): Promise<number> {
  const srv = http.createServer((req, res) => {
    void handleApiRequest(req, res, { mode: 'vercel', botDelayMs }).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end('Not Found');
      }
    });
  });
  activeServer = srv;
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', reject);
      resolve();
    });
  });
  const addr = srv.address();
  if (!addr || typeof addr === 'string') throw new Error('Invalid address');
  return addr.port;
}

function makeMockReqRes(options: {
  method: string;
  url: string;
  body?: unknown;
  emitError?: boolean;
}) {
  const emitter = new EventEmitter() as http.IncomingMessage & { body?: unknown };
  emitter.method = options.method;
  emitter.url = options.url;
  if (options.body !== undefined) {
    emitter.body = options.body;
  }

  let statusCode = 200;
  const headers: Record<string, string> = {};
  let bodyText = '';
  let ended = false;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    setHeader(name: string, val: string) {
      headers[name.toLowerCase()] = val;
    },
    end(chunk?: string) {
      if (chunk) bodyText += chunk;
      ended = true;
    },
  } as unknown as http.ServerResponse;

  if (options.emitError) {
    queueMicrotask(() => emitter.emit('error', new Error('Stream broken')));
  }

  return {
    req: emitter,
    res,
    result: () => ({ statusCode, headers, bodyText, ended }),
  };
}

function makeRecord(roomCode: string, updatedAt = Date.now()): StoredRoomRecord {
  return {
    state: createInitialGameState(roomCode, 'p1'),
    version: 1,
    events: [],
    reconnectTokens: {},
    lastSeen: {},
    nextBotActionAt: updatedAt,
    updatedAt,
  };
}

afterEach(async () => {
  if (activeServer) {
    const srv = activeServer;
    activeServer = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe('RoomStore (MemoryRoomStore & UpstashRestRoomStore)', () => {
  it('supports MemoryRoomStore CRUD, cloning, and TTL expiry pruning', async () => {
    const store = new MemoryRoomStore();
    expect(store.kind).toBe('memory');

    const fresh = makeRecord('MEM1');
    await store.set('mem1', fresh);
    expect(await store.count()).toBeGreaterThanOrEqual(1);

    const loaded = await store.get('MEM1');
    expect(loaded).not.toBeNull();
    expect(loaded?.state.roomCode).toBe('MEM1');
    expect(loaded?.schemaVersion).toBe(GAME_SCHEMA_VERSION);
    // Verify structuredClone isolation
    loaded!.version = 999;
    expect((await store.get('MEM1'))?.version).toBe(1);

    // Stale schemaVersion record -> deleted and returns null on get()
    const globalMap = (globalThis as Record<string, unknown>).__shawarmolyMemoryRoomStore__ as Map<
      string,
      StoredRoomRecord
    >;
    globalMap.set('STALE1', { ...makeRecord('STALE1'), schemaVersion: GAME_SCHEMA_VERSION - 1 });
    expect(await store.get('STALE1')).toBeNull();
    expect(globalMap.has('STALE1')).toBe(false);

    // Insert expired record (>4h old) -> next read/count prunes it
    const oldTs = Date.now() - 5 * 60 * 60 * 1000;
    await store.set('OLD1', makeRecord('OLD1', oldTs));
    expect(await store.get('OLD1')).toBeNull();

    await store.delete('MEM1');
    expect(await store.get('MEM1')).toBeNull();
  });

  it('supports UpstashRestRoomStore & getRoomStore() env selection with mocked fetch', async () => {
    const origUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
    const origUpstashTok = process.env.UPSTASH_REDIS_REST_TOKEN;
    const origKvUrl = process.env.KV_REST_API_URL;
    const origKvTok = process.env.KV_REST_API_TOKEN;
    const origFetch = globalThis.fetch;

    try {
      Reflect.deleteProperty(process.env, 'UPSTASH_REDIS_REST_URL');
      Reflect.deleteProperty(process.env, 'UPSTASH_REDIS_REST_TOKEN');
      Reflect.deleteProperty(process.env, 'KV_REST_API_URL');
      Reflect.deleteProperty(process.env, 'KV_REST_API_TOKEN');
      expect(getRoomStore().kind).toBe('memory');

      process.env.KV_REST_API_URL = 'https://kv.example.test///';
      process.env.KV_REST_API_TOKEN = 'kv-tok';
      expect(getRoomStore().kind).toBe('redis');

      process.env.UPSTASH_REDIS_REST_URL = 'https://upstash.example.test/';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'up-tok';
      const redisStore = getRoomStore() as UpstashRestRoomStore;
      expect(redisStore.kind).toBe('redis');

      const kv = new Map<string, string>();
      globalThis.fetch = (async (_input, init) => {
        const args = JSON.parse(String(init?.body)) as (string | number)[];
        const cmd = args[0];
        if (cmd === 'SET') {
          kv.set(String(args[1]), String(args[2]));
          return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
        }
        if (cmd === 'GET') {
          return new Response(JSON.stringify({ result: kv.get(String(args[1])) ?? null }), {
            status: 200,
          });
        }
        if (cmd === 'EVAL') {
          const key = String(args[3]);
          const stored = JSON.parse(kv.get(key) ?? 'null') as StoredRoomRecord | null;
          const matches = stored?.revision === args[4];
          if (matches) kv.set(key, String(args[5]));
          return Response.json({ result: matches ? 1 : 0 });
        }
        if (cmd === 'DEL') {
          kv.delete(String(args[1]));
          return new Response(JSON.stringify({ result: 1 }), { status: 200 });
        }
        if (cmd === 'KEYS') {
          return new Response(JSON.stringify({ result: Array.from(kv.keys()) }), { status: 200 });
        }
        return new Response(JSON.stringify({ result: null }), { status: 200 });
      }) as typeof fetch;

      const rec = makeRecord('RED1');
      await redisStore.set('red1', rec);
      expect(kv.has(`shawarmoly:v${GAME_SCHEMA_VERSION}:room:RED1`)).toBe(true);
      expect(await redisStore.count()).toBe(1);
      const loadedRed = await redisStore.get('RED1');
      expect(loadedRed?.state.roomCode).toBe('RED1');
      expect(loadedRed?.schemaVersion).toBe(GAME_SCHEMA_VERSION);
      const competing = (await redisStore.get('RED1'))!;
      competing.state.settings.minigamesEnabled = false;
      expect(await redisStore.set('RED1', competing, true)).toBe(true);
      expect(await redisStore.set('RED1', loadedRed!, true)).toBe(false);
      expect((await redisStore.get('RED1'))!.state.settings.minigamesEnabled).toBe(false);
      expect(await redisStore.get('MISSING')).toBeNull();

      // Stale schemaVersion stored in Redis -> deleted and returns null
      const staleKey = `shawarmoly:v${GAME_SCHEMA_VERSION}:room:STALE2`;
      kv.set(staleKey, JSON.stringify({ ...makeRecord('STALE2'), schemaVersion: 1 }));
      expect(await redisStore.get('STALE2')).toBeNull();
      expect(kv.has(staleKey)).toBe(false);

      // Invalid JSON stored in Redis -> returns null gracefully
      const badJsonKey = `shawarmoly:v${GAME_SCHEMA_VERSION}:room:BADJSON`;
      kv.set(badJsonKey, '{not-json');
      expect(await redisStore.get('BADJSON')).toBeNull();

      await redisStore.delete('RED1');
      await redisStore.delete('BADJSON');
      expect(await redisStore.count()).toBe(0);

      // Non-array KEYS result -> 0
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ result: null }), { status: 200 })) as unknown as typeof fetch;
      expect(await redisStore.count()).toBe(0);

      // Payload error
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: 'ERR quota' }), {
          status: 200,
        })) as unknown as typeof fetch;
      await expect(redisStore.get('X')).rejects.toThrow('Upstash Redis error: ERR quota');

      // HTTP non-ok with readable text
      globalThis.fetch = (async () =>
        new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch;
      await expect(redisStore.get('X')).rejects.toThrow('Upstash REST request failed (401)');

      // HTTP non-ok where text() rejects
      globalThis.fetch = (async () => ({
        ok: false,
        status: 503,
        text: () => Promise.reject(new Error('read fail')),
      })) as unknown as typeof fetch;
      await expect(redisStore.get('X')).rejects.toThrow('Upstash REST request failed (503): ');
    } finally {
      globalThis.fetch = origFetch;
      if (origUpstashUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = origUpstashUrl;
      else Reflect.deleteProperty(process.env, 'UPSTASH_REDIS_REST_URL');
      if (origUpstashTok !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = origUpstashTok;
      else Reflect.deleteProperty(process.env, 'UPSTASH_REDIS_REST_TOKEN');
      if (origKvUrl !== undefined) process.env.KV_REST_API_URL = origKvUrl;
      else Reflect.deleteProperty(process.env, 'KV_REST_API_URL');
      if (origKvTok !== undefined) process.env.KV_REST_API_TOKEN = origKvTok;
      else Reflect.deleteProperty(process.env, 'KV_REST_API_TOKEN');
    }
  });
});

describe('api/index.ts & server/httpApi.ts Comprehensive Coverage', () => {
  it('handles api/index.ts valid /api/health, OPTIONS, unknown 404, non-/api/ 404, and route rewrite', async () => {
    const port = await startVercelHandlerServer();
    const base = `http://127.0.0.1:${port}`;

    const opt = await fetch(`${base}/api/health`, { method: 'OPTIONS' });
    expect(opt.status).toBe(204);

    const health = await fetch(`${base}/api/health`);
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as { mode: string; schemaVersion: number };
    expect(healthBody.mode).toBe('vercel');
    expect(healthBody.schemaVersion).toBe(GAME_SCHEMA_VERSION);

    const rewritten = await fetch(`${base}/api/index?route=health`);
    expect(rewritten.status).toBe(200);

    const unknownApi = await fetch(`${base}/api/nope`);
    expect(unknownApi.status).toBe(404);

    const nonApi = await fetch(`${base}/not-an-api-path`);
    expect(nonApi.status).toBe(404);
    expect(((await nonApi.json()) as { error: string }).error).toBe('Not found');
  });

  it('supports pre-parsed req.body (string, Buffer, object), empty body, malformed JSON, >1MB body, stream error, and room code collision', async () => {
    // 1. Pre-parsed string, Buffer, object
    const strReq = makeMockReqRes({
      method: 'POST',
      url: '/api/action',
      body: JSON.stringify({ message: { type: 'createRoom', playerName: 'Str Chef' } }),
    });
    expect(await handleApiRequest(strReq.req, strReq.res)).toBe(true);
    expect(strReq.result().statusCode).toBe(200);

    const bufReq = makeMockReqRes({
      method: 'POST',
      url: '/api/action',
      body: Buffer.from(
        JSON.stringify({ message: { type: 'createRoom', playerName: 'Buf Chef' } }),
      ),
    });
    expect(await handleApiRequest(bufReq.req, bufReq.res)).toBe(true);
    expect(bufReq.result().statusCode).toBe(200);

    const objReq = makeMockReqRes({
      method: 'POST',
      url: '/api/action',
      body: { message: { type: 'createRoom', playerName: 'Obj Chef' } },
    });
    expect(await handleApiRequest(objReq.req, objReq.res)).toBe(true);
    expect(objReq.result().statusCode).toBe(200);

    // Stream error
    const errReq = makeMockReqRes({ method: 'POST', url: '/api/action', emitError: true });
    expect(await handleApiRequest(errReq.req, errReq.res)).toBe(true);
    expect(errReq.result().statusCode).toBe(400);

    // 2. HTTP tests: empty body, malformed JSON, >1MB body
    const port = await startCustomApiServer(20);
    const base = `http://127.0.0.1:${port}`;

    const emptyRes = await fetch(`${base}/api/action`, { method: 'POST', body: '' });
    expect(emptyRes.status).toBe(400);

    const badJsonRes = await fetch(`${base}/api/action`, { method: 'POST', body: '{bad' });
    expect(badJsonRes.status).toBe(400);

    const hugeBody = JSON.stringify({ pad: 'a'.repeat(1024 * 1024 + 32) });
    const hugeRes = await fetch(`${base}/api/action`, { method: 'POST', body: hugeBody });
    expect(hugeRes.status).toBe(400);

    // 3. Room code generation exhaustion -> 500 error catch path
    const store = new MemoryRoomStore();
    await store.set('AAAA', makeRecord('AAAA'));
    const origRandom = Math.random;
    try {
      Math.random = () => 0;
      const failCreate = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { type: 'createRoom', playerName: 'Unlucky' } }),
      });
      expect(failCreate.status).toBe(500);
    } finally {
      Math.random = origRandom;
      await store.delete('AAAA');
    }
  });

  it('exercises ALL lobby, gameplay, reconnect, leaveRoom, auction expiry, and GET /api/state branches', async () => {
    const port = await startCustomApiServer(15);
    const base = `http://127.0.0.1:${port}`;

    const postAction = async (payload: {
      roomCode?: string;
      playerId?: string;
      reconnectToken?: string;
      message: ClientMessage;
    }) => {
      const res = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return {
        status: res.status,
        data: (await res.json()) as {
          ok: boolean;
          code?: string;
          error?: string;
          left?: boolean;
          joined?: { roomCode: string; playerId: string; reconnectToken: string };
          version?: number;
          state?: GameState;
          events?: GameEvent[];
          versionedEvents?: Array<{ version: number; event: GameEvent }>;
          serverTime?: number;
        },
      };
    };

    // Auth / Join validation errors
    expect(
      (await postAction({ message: { type: 'joinRoom', roomCode: '', playerName: 'A' } })).status,
    ).toBe(400);
    const missingJoin = await postAction({
      message: { type: 'joinRoom', roomCode: 'NOPE', playerName: 'A' },
    });
    expect(missingJoin.status).toBe(404);
    expect(missingJoin.data.code).toBe('ROOM_EXPIRED');
    expect((await postAction({ message: { type: 'ping' } })).status).toBe(400);
    const missingAuth = await postAction({
      roomCode: 'NOPE',
      playerId: 'p1',
      reconnectToken: 't1',
      message: { type: 'ping' },
    });
    expect(missingAuth.status).toBe(404);
    expect(missingAuth.data.code).toBe('ROOM_EXPIRED');

    // Create room + join second player
    const c1 = await postAction({ message: { type: 'createRoom', playerName: 'Host' } });
    expect(c1.data.versionedEvents).toEqual([]);
    const roomCode = c1.data.joined!.roomCode;
    const p1 = {
      playerId: c1.data.joined!.playerId,
      reconnectToken: c1.data.joined!.reconnectToken,
    };

    const wrongToken = await postAction({
      roomCode,
      playerId: p1.playerId,
      reconnectToken: 'wrong-token',
      message: { type: 'ping' },
    });
    expect(wrongToken.status).toBe(400);
    expect(wrongToken.data.code).toBe('SESSION_EXPIRED');

    // Token pointing to missing player (via ping AND via joinRoom reconnectToken)
    const store = new MemoryRoomStore();
    const recMut = (await store.get(roomCode))!;
    recMut.reconnectTokens['ghost-tok'] = 'ghost-id';
    await store.set(roomCode, recMut);
    const ghostAction = await postAction({
      roomCode,
      playerId: 'ghost-id',
      reconnectToken: 'ghost-tok',
      message: { type: 'ping' },
    });
    expect(ghostAction.status).toBe(400);
    expect(ghostAction.data.code).toBe('SESSION_EXPIRED');
    const ghostJoin = await postAction({
      message: { type: 'joinRoom', roomCode, playerName: 'RealNew', reconnectToken: 'ghost-tok' },
    });
    expect(ghostJoin.status).toBe(400);
    expect(ghostJoin.data.code).toBe('SESSION_EXPIRED');
    expect(await store.get(roomCode)).toMatchObject({
      version: recMut.version,
      state: { players: recMut.state.players },
    });

    const c2 = await postAction({
      message: { type: 'joinRoom', roomCode, playerName: 'Guest', piece: 'pita-wrap' },
    });
    const p2 = {
      playerId: c2.data.joined!.playerId,
      reconnectToken: c2.data.joined!.reconnectToken,
    };

    // Reconnect via joinRoom
    const reconnected = await postAction({
      message: {
        type: 'joinRoom',
        roomCode,
        playerName: 'Guest',
        reconnectToken: p2.reconnectToken,
      },
    });
    expect(reconnected.status).toBe(200);
    expect(reconnected.data.joined!.playerId).toBe(p2.playerId);

    // Lobby actions: selectPiece, setReady, updateSettings, addBot, removeBot, ping
    expect(
      (
        await postAction({
          roomCode,
          ...p2,
          message: { type: 'selectPiece', piece: 'invalid' as 'chef-hat' },
        })
      ).status,
    ).toBe(400);
    expect(
      (await postAction({ roomCode, ...p2, message: { type: 'selectPiece', piece: 'chef-hat' } }))
        .status,
    ).toBe(400);
    expect(
      (
        await postAction({
          roomCode,
          ...p2,
          message: { type: 'selectPiece', piece: 'golden-tongs' },
        })
      ).status,
    ).toBe(200);
    expect(
      (await postAction({ roomCode, ...p2, message: { type: 'setReady', ready: true } })).status,
    ).toBe(200);

    expect(
      (
        await postAction({
          roomCode,
          ...p2,
          message: { type: 'updateSettings', settings: { startingCash: 1600 } },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await postAction({
          roomCode,
          ...p1,
          message: {
            type: 'updateSettings',
            settings: {
              startingCash: 1600,
              freeParkingPot: true,
              doubleGoBonus: false,
              roguelikeMode: true,
            },
          },
        })
      ).status,
    ).toBe(200);

    expect((await postAction({ roomCode, ...p2, message: { type: 'addBot' } })).status).toBe(400);
    const botRes = await postAction({
      roomCode,
      ...p1,
      message: { type: 'addBot', name: 'Bot A' },
    });
    const botId = botRes.data.state!.players.find((p) => p.isBot)!.id;

    expect(
      (await postAction({ roomCode, ...p2, message: { type: 'removeBot', botId } })).status,
    ).toBe(400);
    expect(
      (await postAction({ roomCode, ...p1, message: { type: 'removeBot', botId: 'missing' } }))
        .status,
    ).toBe(400);
    expect(
      (await postAction({ roomCode, ...p1, message: { type: 'removeBot', botId } })).status,
    ).toBe(200);

    // Fill room to MAX_PLAYERS to test addBot room full
    for (let i = 0; i < MAX_PLAYERS - 2; i++) {
      expect((await postAction({ roomCode, ...p1, message: { type: 'addBot' } })).status).toBe(200);
    }
    expect((await postAction({ roomCode, ...p1, message: { type: 'addBot' } })).status).toBe(400);
    // Remove all bots back down
    const afterFull = (await postAction({ roomCode, ...p1, message: { type: 'ping' } })).data;
    expect(afterFull.serverTime).toBeGreaterThan(0);
    for (const p of afterFull.state!.players) {
      if (p.isBot) {
        await postAction({ roomCode, ...p1, message: { type: 'removeBot', botId: p.id } });
      }
    }

    // Host leaves lobby -> migrates host to p2; p2 leaves -> deletes room
    const hostLeft = await postAction({ roomCode, ...p1, message: { type: 'leaveRoom' } });
    expect(hostLeft.data.left).toBe(true);
    expect(hostLeft.data.state!.hostId).toBe(p2.playerId);
    const lastLeft = await postAction({ roomCode, ...p2, message: { type: 'leaveRoom' } });
    expect(lastLeft.data.left).toBe(true);
    expect(await store.get(roomCode)).toBeNull();

    // Create new room for gameplay + all action switch cases + expired auction + GET /api/state
    const g1 = await postAction({
      message: { type: 'createRoom', playerName: 'P1', piece: 'chef-hat' },
    });
    const gCode = g1.data.joined!.roomCode;
    const gp1 = {
      playerId: g1.data.joined!.playerId,
      reconnectToken: g1.data.joined!.reconnectToken,
    };
    const g2 = await postAction({
      message: { type: 'joinRoom', roomCode: gCode, playerName: 'P2', piece: 'pita-wrap' },
    });
    const gp2 = {
      playerId: g2.data.joined!.playerId,
      reconnectToken: g2.data.joined!.reconnectToken,
    };
    const startRes = await postAction({ roomCode: gCode, ...gp1, message: { type: 'startGame' } });
    expect(startRes.status).toBe(200);
    expect(startRes.data.versionedEvents?.length).toBe(startRes.data.events?.length);
    for (const entry of startRes.data.versionedEvents ?? []) {
      expect(entry.version).toBe(startRes.data.version!);
    }

    // Lobby-only actions during playing -> 400
    expect(
      (
        await postAction({
          roomCode: gCode,
          ...gp1,
          message: { type: 'selectPiece', piece: 'golden-tongs' },
        })
      ).status,
    ).toBe(400);
    expect(
      (await postAction({ roomCode: gCode, ...gp1, message: { type: 'setReady', ready: false } }))
        .status,
    ).toBe(400);
    expect(
      (
        await postAction({
          roomCode: gCode,
          ...gp1,
          message: { type: 'updateSettings', settings: {} },
        })
      ).status,
    ).toBe(400);
    expect(
      (await postAction({ roomCode: gCode, ...gp1, message: { type: 'addBot' } })).status,
    ).toBe(400);
    expect(
      (await postAction({ roomCode: gCode, ...gp1, message: { type: 'removeBot', botId: 'x' } }))
        .status,
    ).toBe(400);
    expect(
      (
        await postAction({
          roomCode: gCode,
          ...gp1,
          message: { type: 'unknownType' } as unknown as ClientMessage,
        })
      ).status,
    ).toBe(400);

    // Exercise gameplay switch cases (even error responses hit every case)
    for (const msg of [
      { type: 'rollDice' },
      { type: 'declineProperty' },
      { type: 'placeBid', amount: 10 },
      { type: 'passAuction' },
      { type: 'buyProperty' },
      { type: 'buildUpgrade', tileIndex: 1 },
      { type: 'sellUpgrade', tileIndex: 1 },
      { type: 'mortgageProperty', tileIndex: 1 },
      { type: 'unmortgageProperty', tileIndex: 1 },
      { type: 'payBail' },
      { type: 'useJailCard' },
      {
        type: 'proposeTrade',
        offer: {
          toPlayerId: gp2.playerId,
          offeredCash: 10,
          requestedCash: 0,
          offeredProperties: [],
          requestedProperties: [],
          offeredJailCards: 0,
          requestedJailCards: 0,
        },
      },
      { type: 'respondTrade', tradeId: 'x', accept: false },
      { type: 'cancelTrade', tradeId: 'x' },
      { type: 'chooseBoon', boonId: 'x' },
      { type: 'rerollBoons' },
      { type: 'rerollDice' },
      { type: 'endTurn' },
    ] as ClientMessage[]) {
      await postAction({ roomCode: gCode, ...gp1, message: msg });
      await postAction({ roomCode: gCode, ...gp2, message: msg });
    }

    // Expired auction resolution during POST /api/action (both error & success) and GET /api/state
    const aucRec = (await store.get(gCode))!;
    aucRec.state.phase = 'auction';
    aucRec.state.pendingTileIndex = 1;
    aucRec.state.auction = {
      tileIndex: 1,
      highestBid: 0,
      highestBidderId: null,
      passedPlayerIds: [],
      endsAt: Date.now() - 1000,
    };
    await store.set(gCode, aucRec);
    // An invalid action still persists resolved expired auction
    expect(
      (await postAction({ roomCode: gCode, ...gp1, message: { type: 'payBail' } })).status,
    ).toBe(400);
    expect((await store.get(gCode))!.state.phase).toBe('postRoll');

    // Expire again and resolve via GET /api/state
    const aucRec2 = (await store.get(gCode))!;
    aucRec2.state.phase = 'auction';
    aucRec2.state.auction = {
      tileIndex: 3,
      highestBid: 0,
      highestBidderId: null,
      passedPlayerIds: [],
      endsAt: Date.now() - 1000,
    };
    aucRec2.lastSeen[gp1.playerId] = Date.now() - 10_000; // trigger >= 4000ms lastSeen touch
    aucRec2.lastSeen[gp2.playerId] = Date.now() - 50_000; // trigger inactivity disconnect too!
    const callerRec = aucRec2.state.players.find((p) => p.id === gp1.playerId)!;
    callerRec.connected = false; // trigger caller reconnect in GET /api/state!
    await store.set(gCode, aucRec2);

    const stateRes = await fetch(
      `${base}/api/state?roomCode=${gCode}&since=0&playerId=${gp1.playerId}`,
    );
    expect(stateRes.status).toBe(200);
    const stateBody = (await stateRes.json()) as {
      ok: boolean;
      unchanged: boolean;
      version: number;
      state: GameState;
      events: GameEvent[];
      versionedEvents: Array<{ version: number; event: GameEvent }>;
    };
    expect(stateBody.unchanged).toBe(false);
    expect(stateBody.versionedEvents.length).toBe(stateBody.events.length);
    expect(stateBody.versionedEvents.length).toBeGreaterThan(0);
    expect(stateBody.versionedEvents.map((e) => e.event)).toEqual(stateBody.events);
    let prevEvVersion = 0;
    for (const entry of stateBody.versionedEvents) {
      expect(entry.version).toBeGreaterThanOrEqual(prevEvVersion);
      expect(entry.version).toBeLessThanOrEqual(stateBody.version);
      prevEvVersion = entry.version;
    }
    expect(stateBody.state.phase).toBe('postRoll');
    expect(stateBody.state.players.find((p) => p.id === gp1.playerId)!.connected).toBe(true);
    expect(stateBody.state.players.find((p) => p.id === gp2.playerId)!.connected).toBe(false);

    // Offline player sends action -> auto-reconnects
    await postAction({ roomCode: gCode, ...gp2, message: { type: 'ping' } });

    // GET /api/state validation errors
    expect((await fetch(`${base}/api/state`)).status).toBe(400);
    const missingState = await fetch(`${base}/api/state?roomCode=NOPE`);
    expect(missingState.status).toBe(404);
    expect(((await missingState.json()) as { code?: string }).code).toBe('ROOM_EXPIRED');

    // Leave during playing & finished room deletion
    const finRec = (await store.get(gCode))!;
    finRec.state.currentTurnIndex = finRec.state.turnOrder.indexOf(gp1.playerId);
    finRec.state.phase = 'postRoll';
    await store.set(gCode, finRec);
    await postAction({ roomCode: gCode, ...gp2, message: { type: 'leaveRoom' } });
    await postAction({ roomCode: gCode, ...gp1, message: { type: 'declareBankruptcy' } });
    expect((await store.get(gCode))!.state.status).toBe('finished');
    const finished = (await store.get(gCode))!;
    const rejectedLate = await postAction({
      message: { type: 'joinRoom', roomCode: gCode, playerName: 'Too late' },
    });
    expect(rejectedLate.status).toBe(400);
    expect(rejectedLate.data.error).toBe('Game has already finished');
    const rejectedResume = await postAction({
      message: {
        type: 'joinRoom',
        roomCode: gCode,
        playerName: 'Guest',
        reconnectToken: gp2.reconnectToken,
      },
    });
    expect(rejectedResume.status).toBe(400);
    expect(rejectedResume.data.code).toBe('SESSION_EXPIRED');
    expect(await store.get(gCode)).toEqual(finished);
    const finishedResume = await postAction({
      message: {
        type: 'joinRoom',
        roomCode: gCode,
        playerName: 'Host',
        reconnectToken: gp1.reconnectToken,
      },
    });
    expect(finishedResume.status).toBe(200);
    expect(finishedResume.data.joined).toEqual({ roomCode: gCode, ...gp1 });
    expect(finishedResume.data.state).toEqual(finished.state);
    await postAction({ roomCode: gCode, ...gp1, message: { type: 'leaveRoom' } });
    expect(await store.get(gCode)).toBeNull();

    // Bot activeTrade, auction, and bot error fallback in GET /api/state
    const bRoom = await postAction({ message: { type: 'createRoom', playerName: 'H' } });
    const bCode = bRoom.data.joined!.roomCode;
    const hb = {
      playerId: bRoom.data.joined!.playerId,
      reconnectToken: bRoom.data.joined!.reconnectToken,
    };
    const bAdd = await postAction({
      roomCode: bCode,
      ...hb,
      message: { type: 'addBot', name: 'BotX' },
    });
    const botXId = bAdd.data.state!.players.find((p) => p.isBot)!.id;
    await postAction({ roomCode: bCode, ...hb, message: { type: 'startGame' } });

    // 1) Bot responds to activeTrade via GET /api/state
    await postAction({
      roomCode: bCode,
      ...hb,
      message: {
        type: 'proposeTrade',
        offer: {
          toPlayerId: botXId,
          offeredCash: 500,
          requestedCash: 0,
          offeredProperties: [],
          requestedProperties: [],
          offeredJailCards: 0,
          requestedJailCards: 0,
        },
      },
    });
    // Force bot error first (proposer cash dropped below offeredCash -> botResult.error branch!)
    const bRec = (await store.get(bCode))!;
    bRec.state.players.find((p) => p.id === hb.playerId)!.cash = 10;
    bRec.nextBotActionAt = 0;
    await store.set(bCode, bRec);
    await fetch(`${base}/api/state?roomCode=${bCode}&since=0`);

    // Now restore cash so bot accepts trade
    const bRec2 = (await store.get(bCode))!;
    bRec2.state.players.find((p) => p.id === hb.playerId)!.cash = 1500;
    bRec2.nextBotActionAt = 0;
    await store.set(bCode, bRec2);
    await fetch(`${base}/api/state?roomCode=${bCode}&since=0`);
    expect((await store.get(bCode))!.state.activeTrade).toBeNull();

    // 2) Bot bids in auction via GET /api/state, then poll when bot is highestBidder (returns null)
    const bRec3 = (await store.get(bCode))!;
    bRec3.state.phase = 'auction';
    bRec3.state.auction = {
      tileIndex: 1,
      highestBid: 0,
      highestBidderId: null,
      passedPlayerIds: [],
      endsAt: Date.now() + AUCTION_DURATION_MS,
    };
    bRec3.nextBotActionAt = 0;
    await store.set(bCode, bRec3);
    await fetch(`${base}/api/state?roomCode=${bCode}&since=0`);
    expect((await store.get(bCode))!.state.auction?.highestBidderId).toBe(botXId);

    const bRec4 = (await store.get(bCode))!;
    bRec4.nextBotActionAt = 0;
    await store.set(bCode, bRec4);
    await fetch(`${base}/api/state?roomCode=${bCode}&since=0`); // auction with no actionable bot -> returns null

    // 3) Poll when current player is human (and trade aimed at human) -> findPendingBotAction returns null
    const bRec5 = (await store.get(bCode))!;
    bRec5.state.phase = 'postRoll';
    bRec5.state.auction = null;
    bRec5.state.currentTurnIndex = bRec5.state.turnOrder.indexOf(hb.playerId);
    bRec5.state.activeTrade = {
      id: 't-human',
      fromPlayerId: botXId,
      toPlayerId: hb.playerId,
      offeredCash: 10,
      requestedCash: 0,
      offeredProperties: [],
      requestedProperties: [],
      offeredJailCards: 0,
      requestedJailCards: 0,
      createdAt: Date.now(),
    };
    bRec5.nextBotActionAt = 0;
    await store.set(bCode, bRec5);
    await fetch(`${base}/api/state?roomCode=${bCode}&since=0`);

    // 4) Lazy bot choosingBoon via GET /api/state (bot chooses -> preRoll; human choosing -> returns null)
    const bRec6 = (await store.get(bCode))!;
    bRec6.state.activeTrade = null;
    bRec6.state.phase = 'choosingBoon';
    bRec6.state.pendingBoon = {
      playerId: botXId,
      reason: 'Bot Blessing',
      choices: [
        {
          id: 'rentBoost:rare:1',
          effectId: 'rentBoost',
          godId: 'zohar',
          rarity: 'rare',
          name: 'Golden Cassette',
          description: 'Collect +35% rent on all your properties.',
          value: 35,
        },
      ],
      rerollsLeft: 1,
      resumePhase: 'preRoll',
    };
    bRec6.nextBotActionAt = 0;
    await store.set(bCode, bRec6);
    await fetch(`${base}/api/state?roomCode=${bCode}&since=0`);
    expect((await store.get(bCode))!.state.phase).toBe('preRoll');

    // Now bot is in preRoll -> next poll executes bot rollDice via getCurrentPlayer branch
    const bRec6Roll = (await store.get(bCode))!;
    const sinceBeforeBotRoll = bRec6Roll.version;
    bRec6Roll.state.currentTurnIndex = bRec6Roll.state.turnOrder.indexOf(botXId);
    bRec6Roll.nextBotActionAt = 0;
    await store.set(bCode, bRec6Roll);
    const botRollStateRes = await fetch(
      `${base}/api/state?roomCode=${bCode}&since=${sinceBeforeBotRoll}`,
    );
    const botRollStateBody = (await botRollStateRes.json()) as {
      ok: boolean;
      unchanged: boolean;
      version: number;
      events: GameEvent[];
      versionedEvents: Array<{ version: number; event: GameEvent }>;
    };
    expect(botRollStateBody.unchanged).toBe(false);
    expect(botRollStateBody.version).toBeGreaterThan(sinceBeforeBotRoll);
    expect(botRollStateBody.versionedEvents.length).toBeGreaterThan(0);
    expect(botRollStateBody.versionedEvents.length).toBe(botRollStateBody.events.length);
    for (const entry of botRollStateBody.versionedEvents) {
      expect(entry.version).toBeGreaterThan(sinceBeforeBotRoll);
      expect(entry.version).toBe(botRollStateBody.version);
    }
    expect((await store.get(bCode))!.state.lastDice).not.toBeNull();

    const bRec7 = (await store.get(bCode))!;
    bRec7.state.phase = 'choosingBoon';
    bRec7.state.pendingBoon = {
      playerId: hb.playerId,
      reason: 'Human Blessing',
      choices: [],
      rerollsLeft: 1,
      resumePhase: 'preRoll',
    };
    bRec7.nextBotActionAt = 0;
    await store.set(bCode, bRec7);
    await fetch(`${base}/api/state?roomCode=${bCode}&since=0`);
    expect((await store.get(bCode))!.state.phase).toBe('choosingBoon');
  });
});

describe('httpApi active room admission', () => {
  it('saves late seats without resetting timers or disrupting an auction and resumes the active seat', async () => {
    const port = await startCustomApiServer();
    const store = new MemoryRoomStore();
    type Session = { roomCode: string; playerId: string; reconnectToken: string };
    const post = async (message: ClientMessage, session?: Session) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...session, message }),
      });
      return {
        status: res.status,
        data: (await res.json()) as {
          code?: string;
          joined?: Session;
          state?: GameState;
          version?: number;
        },
      };
    };

    const host = (
      await post({
        type: 'createRoom',
        playerName: 'Host',
        settings: { startingCash: 2350, roguelikeMode: true },
      })
    ).data.joined!;
    const { roomCode } = host;
    const guest = (await post({ type: 'joinRoom', roomCode, playerName: 'Guest' })).data.joined!;
    expect((await post({ type: 'startGame' }, host)).status).toBe(200);
    const fixture = (await store.get(roomCode))!;
    fixture.state.currentTurnIndex = 1;
    fixture.state.phase = 'awaitingBuyDecision';
    fixture.state.pendingTileIndex = 1;
    fixture.state.pendingBoon = null;
    await store.set(roomCode, fixture);
    const [active, bidder] =
      fixture.state.turnOrder[1] === host.playerId ? [host, guest] : [guest, host];
    expect((await post({ type: 'declineProperty' }, active)).status).toBe(200);
    expect((await post({ type: 'placeBid', amount: 50 }, bidder)).status).toBe(200);

    const before = (await store.get(roomCode))!;
    before.nextBotActionAt = Date.now() + 60_000;
    await store.set(roomCode, before);
    const invalid = await post({
      type: 'joinRoom',
      roomCode,
      playerName: 'Invalid',
      reconnectToken: 'invalid',
    });
    expect(invalid.status).toBe(400);
    expect(invalid.data.code).toBe('SESSION_EXPIRED');

    const admissions = await Promise.all(
      ['Late One', 'Late Two'].map((name) =>
        post({ type: 'joinRoom', roomCode, playerName: name, piece: 'chef-hat' }),
      ),
    );
    for (const admission of admissions) expect(admission.status).toBe(200);
    const [first, second] = admissions.sort((a, b) => a.data.version! - b.data.version!);
    const firstSeat = first!.data.joined!;
    const secondSeat = second!.data.joined!;
    const admitted = (await store.get(roomCode))!;
    expect(admitted.version).toBe(before.version + 2);
    expect(admitted.nextBotActionAt).toBe(before.nextBotActionAt);
    expect(admitted.events).toEqual(before.events);
    const newcomers = admitted.state.players.slice(2);
    for (const newcomer of newcomers) {
      expect(newcomer).toMatchObject({
        position: 0,
        cash: 2350,
        rerollTokens: STARTING_REROLL_TOKENS,
      });
    }
    expect(newcomers.map((p) => p.id)).toEqual([firstSeat.playerId, secondSeat.playerId]);
    expect(new Set(admitted.state.players.map((p) => p.piece)).size).toBe(4);
    expect(admitted.state).toEqual({
      ...before.state,
      players: [...before.state.players, ...newcomers],
      turnOrder: [...before.state.turnOrder, firstSeat.playerId, secondSeat.playerId],
      logs: [
        ...before.state.logs,
        ...newcomers.map(({ name }) =>
          expect.objectContaining({
            tone: 'money',
            text: `${name} received ₪2350 from the bank as a late-join allowance.`,
          }),
        ),
      ],
      auction: {
        ...before.state.auction!,
        passedPlayerIds: [
          ...before.state.auction!.passedPlayerIds,
          firstSeat.playerId,
          secondSeat.playerId,
        ],
      },
    });

    admitted.state.players.find((p) => p.id === active.playerId)!.connected = false;
    admitted.lastSeen[active.playerId] = 0;
    await store.set(roomCode, admitted);
    const resume = await post({ type: 'joinRoom', roomCode, playerName: 'Ignored name' }, active);
    expect(resume.status).toBe(200);
    expect(resume.data.joined).toEqual(active);
    expect(resume.data.state).toEqual(second!.data.state);
    expect((await store.get(roomCode))!.lastSeen[active.playerId]).toBeGreaterThan(0);

    const settled = await post({ type: 'passAuction' }, active);
    expect(settled.status).toBe(200);
    expect(settled.data.state?.properties[1]?.ownerId).toBe(bidder.playerId);
    const advanced = await post({ type: 'endTurn' }, active);
    expect(advanced.status).toBe(200);
    expect(advanced.data.state?.pendingBoon?.playerId).toBe(firstSeat.playerId);
    const chosen = await post(
      { type: 'chooseBoon', boonId: advanced.data.state!.pendingBoon!.choices[0]!.id },
      firstSeat,
    );
    expect(chosen.status).toBe(200);
    expect(chosen.data.state?.phase).toBe('preRoll');
  });
});

describe('httpApi match closing deadline', () => {
  it.each([
    'poll',
    'auction action',
    'minigame action',
    'ping',
    'fresh join',
    'saved join',
    'leave',
  ] as const)('closes a stalled room on its first %s after the deadline', async (entry) => {
    type Session = { roomCode: string; playerId: string; reconnectToken: string };
    type Reply = {
      status: number;
      data: {
        code?: string;
        error?: string;
        joined?: Session;
        left?: boolean;
        state?: GameState;
        version?: number;
        events?: GameEvent[];
        versionedEvents?: Array<{ version: number; event: GameEvent }>;
        serverTime?: number;
        unchanged?: boolean;
      };
    };
    const request = async (options: Parameters<typeof makeMockReqRes>[0]): Promise<Reply> => {
      const { req, res, result } = makeMockReqRes(options);
      await handleApiRequest(req, res, { mode: 'vercel' });
      const { statusCode, bodyText } = result();
      return { status: statusCode, data: JSON.parse(bodyText) as Reply['data'] };
    };
    const post = (message: ClientMessage, session?: Session) =>
      request({ method: 'POST', url: '/api/action', body: { ...session, message } });
    const store = new MemoryRoomStore();
    let now = Date.now();
    const clock = spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const host = (
        await post({
          type: 'createRoom',
          playerName: 'Host',
          settings: { roguelikeMode: false },
        })
      ).data.joined!;
      const { roomCode } = host;
      const join = { type: 'joinRoom', roomCode, playerName: 'Guest' } as const;
      const guest = (await post(join)).data.joined!;
      if (entry === 'poll') await post({ type: 'addBot' }, host);
      const started = await post({ type: 'startGame' }, host);
      const deadline = now + 60 * 60 * 1000;
      expect(started.data.state?.matchEndsAt).toBe(deadline);
      const before = (await store.get(roomCode))!;
      before.lastSeen[host.playerId] = deadline - 1;
      before.lastSeen[guest.playerId] = deadline - 1;
      if (entry === 'poll') {
        const bot = before.state.players.find((p) => p.isBot)!;
        before.state.currentTurnIndex = before.state.turnOrder.indexOf(bot.id);
      } else if (entry === 'auction action') {
        before.state.phase = 'auction';
        before.state.pendingTileIndex = 1;
        before.state.auction = {
          tileIndex: 1,
          highestBid: 50,
          highestBidderId: guest.playerId,
          passedPlayerIds: [],
          endsAt: deadline - 1,
        };
      } else if (entry === 'minigame action') {
        before.state.phase = 'minigame';
        before.state.minigame = {
          id: 'mg-closing',
          gameId: 'spit-carve',
          tileIndex: 3,
          challengerId: host.playerId,
          opponentId: guest.playerId,
          stake: 100,
          seed: 7,
          startedAt: now,
          endsAt: deadline - 60_000,
          scores: { [guest.playerId]: 50 },
          movement: { steps: 0, diceTotal: 3, lapsBefore: 0, collectGo: true, stealOnPass: true },
        };
      } else if (entry === 'saved join') {
        before.state.players.find((p) => p.id === guest.playerId)!.connected = false;
      }
      await store.set(roomCode, before);
      now = deadline;

      const poll = (since: number) =>
        request({ method: 'GET', url: `/api/state?roomCode=${roomCode}&since=${since}` });
      let first: Reply;
      if (entry === 'poll') {
        const [a, b] = await Promise.all([poll(before.version), poll(before.version)]);
        expect(a).toEqual(b);
        first = a;
      } else if (entry === 'auction action') {
        const invalid = await post({ type: 'rollDice' }, { ...host, reconnectToken: 'invalid' });
        expect(invalid.data.code).toBe('SESSION_EXPIRED');
        expect((await store.get(roomCode))?.state.status).toBe('playing');
        first = await post({ type: 'passAuction' }, host);
      } else if (entry === 'minigame action') {
        first = await post(
          { type: 'submitMinigameScore', minigameId: 'mg-closing', score: 90 },
          host,
        );
      } else if (entry === 'ping') {
        first = await post({ type: 'ping' }, host);
        expect(first.data.serverTime).toBe(deadline);
      } else if (entry === 'fresh join') {
        const rejected = await post({ ...join, playerName: 'Late arrival' });
        expect(rejected.status).toBe(400);
        expect(rejected.data.error).toBe('Game has already finished');
        expect((await store.get(roomCode))?.state.status).toBe('finished');
        first = await poll(before.version);
      } else if (entry === 'leave') {
        first = await post({ type: 'leaveRoom' }, guest);
        expect(first.data.left).toBe(true);
        expect(first.data.state?.players.find((p) => p.id === guest.playerId)?.connected).toBe(
          false,
        );
      } else {
        const invalid = await post({ ...join, reconnectToken: 'invalid' });
        expect(invalid.data.code).toBe('SESSION_EXPIRED');
        expect((await store.get(roomCode))?.state.status).toBe('playing');
        first = await post({ ...join, reconnectToken: guest.reconnectToken });
        expect(first.data.joined).toEqual(guest);
        expect(first.data.state?.players.find((p) => p.id === guest.playerId)?.connected).toBe(
          true,
        );
      }
      expect(first.status).toBe(200);
      expect(first.data.state).toMatchObject({
        status: 'finished',
        finishReason: 'deadline',
        lastDice: null,
        lastMinigameResult: null,
      });
      expect(first.data.state?.players).toHaveLength(before.state.players.length);
      expect(first.data.state?.properties[1]?.ownerId).toBeNull();
      const closingVersion = before.version + 1;
      const finalVersion = closingVersion + (entry === 'saved join' || entry === 'leave' ? 1 : 0);
      expect(first.data.version).toBe(finalVersion);
      expect(first.data.events?.map((e) => e.type)).toEqual(['gameWon']);
      expect(first.data.versionedEvents).toEqual([
        { version: closingVersion, event: first.data.events![0] },
      ]);
      expect((await poll(finalVersion)).data).toMatchObject({
        unchanged: true,
        version: finalVersion,
      });
      const saved = (await store.get(roomCode))!;
      expect(saved.events.filter((event) => event.event.type === 'gameWon')).toEqual(
        first.data.versionedEvents!,
      );
    } finally {
      clock.mockRestore();
    }
  });
});

describe('httpApi mini-game showdowns (serverless)', () => {
  it('toggles minigamesEnabled, lets bots submit lazily, accepts human scores, and expires stale duels', async () => {
    const port = await startCustomApiServer(15);
    const base = `http://127.0.0.1:${port}`;
    const store = new MemoryRoomStore();

    const postAction = async (payload: {
      roomCode?: string;
      playerId?: string;
      reconnectToken?: string;
      message: ClientMessage;
    }) => {
      const res = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return {
        status: res.status,
        data: (await res.json()) as {
          ok: boolean;
          error?: string;
          joined?: { roomCode: string; playerId: string; reconnectToken: string };
          state?: GameState;
        },
      };
    };

    const created = await postAction({
      message: { type: 'createRoom', playerName: 'Duelist', settings: { roguelikeMode: false } },
    });
    const code = created.data.joined!.roomCode;
    const human = {
      playerId: created.data.joined!.playerId,
      reconnectToken: created.data.joined!.reconnectToken,
    };
    expect(created.data.state!.settings.minigamesEnabled).toBe(true);

    const off = await postAction({
      roomCode: code,
      ...human,
      message: { type: 'updateSettings', settings: { minigamesEnabled: false } },
    });
    expect(off.data.state!.settings.minigamesEnabled).toBe(false);
    const on = await postAction({
      roomCode: code,
      ...human,
      message: { type: 'updateSettings', settings: { minigamesEnabled: true } },
    });
    expect(on.data.state!.settings.minigamesEnabled).toBe(true);

    const botAdded = await postAction({
      roomCode: code,
      ...human,
      message: { type: 'addBot', name: 'Duel Bot' },
    });
    const botId = botAdded.data.state!.players.find((p) => p.isBot)!.id;
    const joined = await postAction({
      message: { type: 'joinRoom', roomCode: code, playerName: 'Rival' },
    });
    const rival = joined.data.joined!;
    await postAction({ roomCode: code, ...human, message: { type: 'startGame' } });

    const makeMinigame = (endsAt: number) => ({
      id: 'mg-http-1',
      gameId: 'spit-carve' as const,
      tileIndex: 3,
      challengerId: human.playerId,
      opponentId: botId,
      stake: 100,
      seed: 3,
      startedAt: Date.now(),
      endsAt,
      scores: {} as Record<string, number>,
      movement: { steps: 0, diceTotal: 3, lapsBefore: 0, collectGo: true, stealOnPass: true },
    });

    // 1) Lazy bot submits its mini-game score via GET /api/state
    let rec = (await store.get(code))!;
    rec.state.phase = 'minigame';
    rec.state.minigame = makeMinigame(Date.now() + 60_000);
    rec.nextBotActionAt = 0;
    await store.set(code, rec);
    await fetch(`${base}/api/state?roomCode=${code}&since=0`);
    rec = (await store.get(code))!;
    expect(rec.state.phase).toBe('minigame');
    expect(rec.state.minigame!.scores[botId]).toBeDefined();

    // 2) Bot already submitted -> nothing pending for it; poll is a no-op
    rec.nextBotActionAt = 0;
    await store.set(code, rec);
    await fetch(`${base}/api/state?roomCode=${code}&since=0`);
    expect((await store.get(code))!.state.phase).toBe('minigame');

    // 3) Human submits via POST /api/action -> duel resolves, phase restored
    const submitted = await postAction({
      roomCode: code,
      ...human,
      message: { type: 'submitMinigameScore', minigameId: 'mg-http-1', score: 120 },
    });
    expect(submitted.status).toBe(200);
    expect(submitted.data.state!.phase).toBe('postRoll');
    expect(submitted.data.state!.minigame).toBeNull();
    expect(submitted.data.state!.lastMinigameResult?.id).toBe('mg-http-1');

    // 4) Expired duel (past grace) is resolved lazily by GET /api/state
    rec = (await store.get(code))!;
    rec.state.phase = 'minigame';
    rec.state.minigame = makeMinigame(Date.now() - 20_000);
    await store.set(code, rec);
    await fetch(`${base}/api/state?roomCode=${code}&since=0`);
    rec = (await store.get(code))!;
    expect(rec.state.phase).toBe('postRoll');
    expect(rec.state.minigame).toBeNull();
    expect(rec.state.lastMinigameResult?.scores[human.playerId]).toBe(0);

    // 5) Unexpired duel is untouched by an unrelated (invalid) POST; expired one resolves on POST
    rec.state.phase = 'minigame';
    rec.state.minigame = makeMinigame(Date.now() + 60_000);
    await store.set(code, rec);
    expect(
      (await postAction({ roomCode: code, ...human, message: { type: 'payBail' } })).status,
    ).toBe(400);
    expect((await store.get(code))!.state.phase).toBe('minigame');

    rec = (await store.get(code))!;
    rec.state.minigame = makeMinigame(Date.now() - 20_000);
    await store.set(code, rec);
    expect(
      (await postAction({ roomCode: code, ...human, message: { type: 'payBail' } })).status,
    ).toBe(400);
    expect((await store.get(code))!.state.phase).toBe('postRoll');
    expect((await store.get(code))!.state.minigame).toBeNull();

    // Force the two requests to read the same snapshot before either can write.
    rec = (await store.get(code))!;
    rec.state.phase = 'minigame';
    rec.state.minigame = { ...makeMinigame(Date.now() + 60_000), opponentId: rival.playerId };
    await store.set(code, rec);
    const get = MemoryRoomStore.prototype.get;
    let pendingReads = 2;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getSpy = spyOn(MemoryRoomStore.prototype, 'get').mockImplementation(async function (
      this: MemoryRoomStore,
      roomCode: string,
    ) {
      const snapshot = await get.call(this, roomCode);
      if (roomCode === code && pendingReads > 0) {
        if (--pendingReads === 0) release();
        await barrier;
      }
      return snapshot;
    });
    try {
      const [a, b] = await Promise.all([
        postAction({
          ...rival,
          message: { type: 'submitMinigameScore', minigameId: 'mg-http-1', score: 25 },
        }),
        postAction({
          roomCode: code,
          ...human,
          message: { type: 'submitMinigameScore', minigameId: 'mg-http-1', score: 35 },
        }),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
    } finally {
      getSpy.mockRestore();
    }
    const result = (await store.get(code))!.state.lastMinigameResult;
    expect(result?.scores).toEqual({ [rival.playerId]: 25, [human.playerId]: 35 });
    expect(result?.winnerId).toBe(human.playerId);

    const set = spyOn(MemoryRoomStore.prototype, 'set').mockResolvedValue(false);
    try {
      const ping = { roomCode: code, ...human, message: { type: 'ping' } as const };
      expect((await postAction(ping)).status).toBe(409);

      set.mockRejectedValue(new Error('Room storage unavailable'));
      const failure = await postAction(ping);
      expect(failure.status).toBe(500);
      expect(failure.data.error).toBe('Room storage unavailable');
    } finally {
      set.mockRestore();
    }
  });
});
