import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BOT_ACTION_DELAY_MS,
  BOT_NAMES,
  DEFAULT_STARTING_CASH,
  GAME_SCHEMA_VERSION,
  MAX_PLAYERS,
  PIECE_CATALOG,
} from '../shared/constants.js';
import type { ClientMessage, GameEvent, GameState, PieceId, PlayerState } from '../shared/types.js';
import {
  type EngineResult,
  buildUpgrade,
  buyProperty,
  cancelTrade,
  chooseBoon,
  chooseBotAction,
  createInitialGameState,
  createPlayer,
  declareBankruptcy,
  declineProperty,
  endTurn,
  getCurrentPlayer,
  mortgageProperty,
  passAuction,
  payBail,
  placeBid,
  proposeTrade,
  rerollBoons,
  rerollDice,
  resolveExpiredAuction,
  resolveExpiredMatch,
  resolveExpiredMinigame,
  respondTrade,
  rollDice,
  seatHumanPlayer,
  sellUpgrade,
  startGame,
  submitMinigameScore,
  unmortgageProperty,
  useJailCard,
} from './gameEngine.js';
import {
  type RoomStore,
  type StoredRoomRecord,
  type VersionedEvent,
  getRoomStore,
} from './store.js';

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_STORED_EVENTS = 80;
const PLAYER_INACTIVE_MS = 35_000;
const MAX_BODY_BYTES = 1024 * 1024;
const ROOM_EXPIRED_RESPONSE = {
  ok: false,
  code: 'ROOM_EXPIRED',
  error: 'This game room expired or ended after a server update. Please start a new kitchen!',
} as const;
const SESSION_EXPIRED_RESPONSE = {
  ok: false,
  code: 'SESSION_EXPIRED',
  error: 'Invalid player session token',
} as const;

export interface ApiHandlerOptions {
  mode?: 'vercel' | 'local';
  botDelayMs?: number;
}

interface ActionRequestBody {
  roomCode?: string;
  playerId?: string;
  reconnectToken?: string;
  message?: ClientMessage;
}

const ROOM_WRITE_CONFLICT = new Error('Room changed during write');

async function saveRoom(
  store: RoomStore,
  roomCode: string,
  record: StoredRoomRecord,
): Promise<void> {
  if (!(await store.set(roomCode, record, true))) throw ROOM_WRITE_CONFLICT;
}

async function retryRoomWrites(res: ServerResponse, action: () => Promise<void>): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await action();
      return;
    } catch (err) {
      if (err !== ROOM_WRITE_CONFLICT) throw err;
    }
  }
  sendJson(res, 409, { ok: false, error: 'Room changed; try again' });
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const reqWithBody = req as IncomingMessage & { body?: unknown };
  if (reqWithBody.body !== undefined && reqWithBody.body !== null) {
    if (typeof reqWithBody.body === 'string') {
      return JSON.parse(reqWithBody.body) as T;
    }
    if (Buffer.isBuffer(reqWithBody.body)) {
      return JSON.parse(reqWithBody.body.toString('utf8')) as T;
    }
    return reqWithBody.body as T;
  }

  return new Promise<T>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve({} as T);
          return;
        }
        resolve(JSON.parse(raw) as T);
      } catch {
        reject(new Error('Invalid JSON request body'));
      }
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function tagEvents(version: number, events: GameEvent[]): VersionedEvent[] {
  return events.map((event) => ({ version, event }));
}

function appendEvents(
  existing: VersionedEvent[],
  version: number,
  events: GameEvent[],
): VersionedEvent[] {
  if (events.length === 0) return existing;
  const next = existing.concat(tagEvents(version, events));
  return next.length > MAX_STORED_EVENTS ? next.slice(-MAX_STORED_EVENTS) : next;
}

function findAvailablePiece(players: PlayerState[], requested?: PieceId): PieceId {
  const taken = new Set(players.map((p) => p.piece));
  if (requested && PIECE_CATALOG.some((p) => p.id === requested) && !taken.has(requested)) {
    return requested;
  }
  const free = PIECE_CATALOG.find((p) => !taken.has(p.id));
  return free ? free.id : PIECE_CATALOG[0].id;
}

function sanitizeName(name: string | undefined, fallback: string): string {
  const trimmed = (name ?? '').trim().slice(0, 24);
  return trimmed.length > 0 ? trimmed : fallback;
}

async function generateUniqueRoomCode(): Promise<string> {
  const store = getRoomStore();
  for (let attempt = 0; attempt < 24; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      const idx = Math.floor(Math.random() * ROOM_CODE_CHARS.length);
      code += ROOM_CODE_CHARS[idx];
    }
    const existing = await store.get(code);
    if (!existing) return code;
  }
  throw new Error('Failed to generate unique room code');
}

function applyLobbyOrEngineAction(
  state: GameState,
  playerId: string,
  msg: ClientMessage,
  now: number,
): EngineResult {
  switch (msg.type) {
    case 'selectPiece': {
      if (state.status !== 'lobby') {
        return { state, events: [], error: 'Can only change piece in lobby' };
      }
      const catalogEntry = PIECE_CATALOG.find((p) => p.id === msg.piece);
      if (!catalogEntry) {
        return { state, events: [], error: 'Invalid piece' };
      }
      const takenByOther = state.players.some((p) => p.id !== playerId && p.piece === msg.piece);
      if (takenByOther) {
        return { state, events: [], error: 'Piece is already taken' };
      }
      const player = state.players.find((p) => p.id === playerId)!;
      player.piece = catalogEntry.id;
      player.color = catalogEntry.color;
      return { state, events: [] };
    }

    case 'setReady': {
      if (state.status !== 'lobby') {
        return { state, events: [], error: 'Can only toggle ready in lobby' };
      }
      const player = state.players.find((p) => p.id === playerId)!;
      player.ready = Boolean(msg.ready);
      return { state, events: [] };
    }

    case 'updateSettings': {
      if (state.status !== 'lobby') {
        return { state, events: [], error: 'Can only update settings in lobby' };
      }
      if (state.hostId !== playerId) {
        return { state, events: [], error: 'Only the host can update settings' };
      }
      const incoming = msg.settings ?? {};
      if (typeof incoming.startingCash === 'number' && Number.isFinite(incoming.startingCash)) {
        const clamped = Math.max(500, Math.min(10000, Math.round(incoming.startingCash)));
        state.settings.startingCash = clamped;
        for (const p of state.players) {
          p.cash = clamped;
        }
      }
      if (typeof incoming.freeParkingPot === 'boolean') {
        state.settings.freeParkingPot = incoming.freeParkingPot;
      }
      if (typeof incoming.doubleGoBonus === 'boolean') {
        state.settings.doubleGoBonus = incoming.doubleGoBonus;
      }
      if (typeof incoming.roguelikeMode === 'boolean') {
        state.settings.roguelikeMode = incoming.roguelikeMode;
      }
      if (typeof incoming.minigamesEnabled === 'boolean') {
        state.settings.minigamesEnabled = incoming.minigamesEnabled;
      }
      return { state, events: [] };
    }

    case 'addBot': {
      if (state.status !== 'lobby') {
        return { state, events: [], error: 'Can only add bots in lobby' };
      }
      if (state.hostId !== playerId) {
        return { state, events: [], error: 'Only the host can add bots' };
      }
      if (state.players.length >= MAX_PLAYERS) {
        return { state, events: [], error: `Room is full (max ${MAX_PLAYERS} players)` };
      }
      const usedNames = new Set(state.players.map((p) => p.name));
      const defaultBotName =
        BOT_NAMES.find((n) => !usedNames.has(n)) ?? `Chef Bot ${state.players.length + 1}`;
      const botName = sanitizeName(msg.name, defaultBotName);
      const botPiece = findAvailablePiece(state.players);
      const bot = createPlayer(`bot-${crypto.randomUUID().slice(0, 8)}`, botName, botPiece, true);
      bot.cash = state.settings.startingCash || DEFAULT_STARTING_CASH;
      state.players.push(bot);
      return { state, events: [] };
    }

    case 'removeBot': {
      if (state.status !== 'lobby') {
        return { state, events: [], error: 'Can only remove bots in lobby' };
      }
      if (state.hostId !== playerId) {
        return { state, events: [], error: 'Only the host can remove bots' };
      }
      const idx = state.players.findIndex((p) => p.id === msg.botId && p.isBot);
      if (idx === -1) {
        return { state, events: [], error: 'Bot not found' };
      }
      state.players.splice(idx, 1);
      return { state, events: [] };
    }

    case 'startGame':
      return startGame(state, playerId, undefined, now);
    case 'rollDice':
      return rollDice(state, playerId, undefined, undefined, undefined, now);
    case 'buyProperty':
      return buyProperty(state, playerId);
    case 'declineProperty':
      return declineProperty(state, playerId, now);
    case 'placeBid':
      return placeBid(state, playerId, msg.amount, now);
    case 'passAuction':
      return passAuction(state, playerId, now);
    case 'endTurn':
      return endTurn(state, playerId);
    case 'buildUpgrade':
      return buildUpgrade(state, playerId, msg.tileIndex);
    case 'sellUpgrade':
      return sellUpgrade(state, playerId, msg.tileIndex);
    case 'mortgageProperty':
      return mortgageProperty(state, playerId, msg.tileIndex);
    case 'unmortgageProperty':
      return unmortgageProperty(state, playerId, msg.tileIndex);
    case 'payBail':
      return payBail(state, playerId);
    case 'useJailCard':
      return useJailCard(state, playerId);
    case 'proposeTrade':
      return proposeTrade(state, playerId, msg.offer);
    case 'respondTrade':
      return respondTrade(state, playerId, msg.tradeId, msg.accept);
    case 'cancelTrade':
      return cancelTrade(state, playerId, msg.tradeId);
    case 'declareBankruptcy':
      return declareBankruptcy(state, playerId);
    case 'chooseBoon':
      return chooseBoon(state, playerId, msg.boonId);
    case 'rerollBoons':
      return rerollBoons(state, playerId);
    case 'rerollDice':
      return rerollDice(state, playerId);
    case 'submitMinigameScore':
      return submitMinigameScore(state, playerId, msg.minigameId, msg.score, now);
    default:
      return { state, events: [], error: `Unsupported action: ${(msg as { type?: string }).type}` };
  }
}

function findPendingBotAction(state: GameState): { botId: string; action: ClientMessage } | null {
  if (state.status !== 'playing') return null;

  if (state.activeTrade) {
    const recipient = state.players.find((p) => p.id === state.activeTrade?.toPlayerId);
    if (recipient?.isBot && !recipient.bankrupt) {
      const action = chooseBotAction(state, recipient.id);
      if (action) return { botId: recipient.id, action };
    }
  }

  if (state.phase === 'auction' && state.auction) {
    for (const p of state.players) {
      if (!p.isBot || p.bankrupt) continue;
      if (state.auction.passedPlayerIds.includes(p.id)) continue;
      const action = chooseBotAction(state, p.id);
      if (action) return { botId: p.id, action };
    }
    return null;
  }

  if (state.phase === 'choosingBoon' && state.pendingBoon) {
    const chooser = state.players.find(
      (p) => p.id === state.pendingBoon!.playerId && p.isBot && !p.bankrupt,
    );
    if (chooser) {
      const action = chooseBotAction(state, chooser.id);
      if (action) return { botId: chooser.id, action };
    }
    return null;
  }

  if (state.phase === 'minigame' && state.minigame) {
    const mg = state.minigame;
    for (const duelistId of [mg.challengerId, mg.opponentId]) {
      const p = state.players.find((pl) => pl.id === duelistId && pl.isBot && !pl.bankrupt);
      if (p) {
        const action = chooseBotAction(state, p.id);
        if (action) return { botId: p.id, action };
      }
    }
    return null;
  }

  const current = getCurrentPlayer(state);
  if (current?.isBot && !current.bankrupt) {
    const action = chooseBotAction(state, current.id);
    if (action) return { botId: current.id, action };
  }

  return null;
}

function recordTimerResult(record: StoredRoomRecord, result: EngineResult, now: number) {
  record.state = result.state;
  record.version += 1;
  record.events = appendEvents(record.events, record.version, result.events);
  record.updatedAt = now;
  return {
    events: result.events,
    versionedEvents: tagEvents(record.version, result.events),
  };
}

function closeExpiredMatch(record: StoredRoomRecord, now: number) {
  const result = resolveExpiredMatch(record.state, now);
  return result && recordTimerResult(record, result, now);
}

function resolveExpiredTimersIfNeeded(record: StoredRoomRecord, now: number) {
  const closedMatch = closeExpiredMatch(record, now);
  if (closedMatch) return closedMatch;

  const { state } = record;
  if (
    state.status === 'playing' &&
    state.phase === 'auction' &&
    state.auction &&
    now >= state.auction.endsAt
  ) {
    return recordTimerResult(record, resolveExpiredAuction(state, now), now);
  }
  if (state.status === 'playing' && state.phase === 'minigame' && state.minigame) {
    const result = resolveExpiredMinigame(state, now);
    if (!result.error) return recordTimerResult(record, result, now);
  }
  return null;
}

async function handleAction(
  req: IncomingMessage,
  res: ServerResponse,
  botDelayMs: number,
): Promise<void> {
  let body: ActionRequestBody;
  try {
    body = await readJsonBody<ActionRequestBody>(req);
  } catch (err) {
    sendJson(res, 400, {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid request body',
    });
    return;
  }

  const msg = body?.message;
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
    sendJson(res, 400, { ok: false, error: 'Missing message.type in request body' });
    return;
  }

  await retryRoomWrites(res, () => applyActionRequest(res, body, msg, botDelayMs));
}

async function applyActionRequest(
  res: ServerResponse,
  body: ActionRequestBody,
  msg: ClientMessage,
  botDelayMs: number,
): Promise<void> {
  const store = getRoomStore();

  if (msg.type === 'createRoom') {
    const roomCode = await generateUniqueRoomCode();
    const now = Date.now();
    const playerId = crypto.randomUUID();
    const reconnectToken = crypto.randomUUID();
    const piece = findAvailablePiece([], msg.piece);
    const playerName = sanitizeName(msg.playerName, 'Chef Host');

    const state = createInitialGameState(roomCode, playerId, msg.settings);
    const host = createPlayer(playerId, playerName, piece, false);
    host.cash = state.settings.startingCash;
    state.players.push(host);

    const record: StoredRoomRecord = {
      schemaVersion: GAME_SCHEMA_VERSION,
      state,
      version: 1,
      events: [],
      reconnectTokens: { [reconnectToken]: playerId },
      lastSeen: { [playerId]: now },
      nextBotActionAt: now + botDelayMs,
      updatedAt: now,
    };

    await store.set(roomCode, record);
    sendJson(res, 200, {
      ok: true,
      joined: { roomCode, playerId, reconnectToken },
      version: record.version,
      state: record.state,
      events: [],
      versionedEvents: [],
    });
    return;
  }

  if (msg.type === 'joinRoom') {
    const roomCode = (msg.roomCode || body.roomCode || '').trim().toUpperCase();
    if (!roomCode) {
      sendJson(res, 400, { ok: false, error: 'Room code is required' });
      return;
    }

    const record = await store.get(roomCode);
    if (!record) {
      sendJson(res, 404, ROOM_EXPIRED_RESPONSE);
      return;
    }

    const now = Date.now();
    const token = msg.reconnectToken !== undefined ? msg.reconnectToken : body.reconnectToken;
    if (token !== undefined) {
      const existingPlayerId =
        typeof token === 'string' ? record.reconnectTokens[token] : undefined;
      const existingPlayer = record.state.players.find((p) => p.id === existingPlayerId);
      if (!existingPlayer) {
        sendJson(res, 400, SESSION_EXPIRED_RESPONSE);
        return;
      }

      existingPlayer.connected = true;
      record.lastSeen[existingPlayer.id] = now;
      const closedMatch = closeExpiredMatch(record, now);
      record.version += 1;
      record.updatedAt = now;
      await saveRoom(store, roomCode, record);
      sendJson(res, 200, {
        ok: true,
        joined: { roomCode, playerId: existingPlayer.id, reconnectToken: token },
        version: record.version,
        state: record.state,
        events: closedMatch?.events ?? [],
        versionedEvents: closedMatch?.versionedEvents ?? [],
      });
      return;
    }

    const closedMatch = closeExpiredMatch(record, now);
    if (record.state.status === 'finished') {
      if (closedMatch) await saveRoom(store, roomCode, record);
      sendJson(res, 400, { ok: false, error: 'Game has already finished' });
      return;
    }

    if (record.state.players.length >= MAX_PLAYERS) {
      sendJson(res, 400, { ok: false, error: `Room is full (max ${MAX_PLAYERS} players)` });
      return;
    }

    const playerId = crypto.randomUUID();
    const reconnectToken = crypto.randomUUID();
    const piece = findAvailablePiece(record.state.players, msg.piece);
    const playerName = sanitizeName(msg.playerName, `Chef ${record.state.players.length + 1}`);

    seatHumanPlayer(record.state, playerId, playerName, piece);
    record.reconnectTokens[reconnectToken] = playerId;
    record.lastSeen[playerId] = now;
    record.version += 1;
    record.updatedAt = now;

    await saveRoom(store, roomCode, record);
    sendJson(res, 200, {
      ok: true,
      joined: { roomCode, playerId, reconnectToken },
      version: record.version,
      state: record.state,
      events: [],
      versionedEvents: [],
    });
    return;
  }

  const roomCode = (body.roomCode ?? '').trim().toUpperCase();
  const playerId = body.playerId ?? '';
  const reconnectToken = body.reconnectToken ?? '';

  if (!roomCode || !playerId || !reconnectToken) {
    sendJson(res, 400, {
      ok: false,
      error: 'Missing roomCode, playerId, or reconnectToken',
    });
    return;
  }

  const record = await store.get(roomCode);
  if (!record) {
    sendJson(res, 404, ROOM_EXPIRED_RESPONSE);
    return;
  }

  if (record.reconnectTokens[reconnectToken] !== playerId) {
    sendJson(res, 400, SESSION_EXPIRED_RESPONSE);
    return;
  }

  const player = record.state.players.find((p) => p.id === playerId);
  if (!player) {
    sendJson(res, 400, {
      ok: false,
      code: 'SESSION_EXPIRED',
      error: 'Player not found in room',
    });
    return;
  }

  const now = Date.now();
  record.lastSeen[playerId] = now;
  if (!player.connected) {
    player.connected = true;
  }

  const expired =
    msg.type === 'ping'
      ? closeExpiredMatch(record, now)
      : resolveExpiredTimersIfNeeded(record, now);

  // Return the closing state instead of applying a gameplay action after the deadline.
  if (
    msg.type === 'ping' ||
    (expired && record.state.status === 'finished' && msg.type !== 'leaveRoom')
  ) {
    record.updatedAt = now;
    await saveRoom(store, roomCode, record);
    sendJson(res, 200, {
      ok: true,
      version: record.version,
      state: record.state,
      events: expired?.events ?? [],
      versionedEvents: expired?.versionedEvents ?? [],
      serverTime: msg.type === 'ping' ? now : undefined,
    });
    return;
  }

  if (msg.type === 'leaveRoom') {
    delete record.reconnectTokens[reconnectToken];
    delete record.lastSeen[playerId];

    if (record.state.status === 'lobby') {
      record.state.players = record.state.players.filter((p) => p.id !== playerId);
      const hasHumans = record.state.players.some((p) => !p.isBot);
      if (!hasHumans) {
        await store.delete(roomCode);
        sendJson(res, 200, {
          ok: true,
          left: true,
          version: record.version + 1,
          state: record.state,
          events: expired?.events ?? [],
          versionedEvents: expired?.versionedEvents ?? [],
        });
        return;
      }
      if (record.state.hostId === playerId) {
        const nextHost = record.state.players.find((p) => !p.isBot) ?? record.state.players[0];
        if (nextHost) {
          record.state.hostId = nextHost.id;
        }
      }
    } else {
      record.state.players.find((p) => p.id === playerId)!.connected = false;
      const anyConnectedHuman = record.state.players.some((p) => !p.isBot && p.connected);
      if (!anyConnectedHuman && record.state.status === 'finished') {
        await store.delete(roomCode);
        sendJson(res, 200, {
          ok: true,
          left: true,
          version: record.version + 1,
          state: record.state,
          events: expired?.events ?? [],
          versionedEvents: expired?.versionedEvents ?? [],
        });
        return;
      }
    }

    record.version += 1;
    record.updatedAt = now;
    await saveRoom(store, roomCode, record);
    sendJson(res, 200, {
      ok: true,
      left: true,
      version: record.version,
      state: record.state,
      events: expired?.events ?? [],
      versionedEvents: expired?.versionedEvents ?? [],
    });
    return;
  }

  const result = applyLobbyOrEngineAction(record.state, playerId, msg, now);
  if (result.error) {
    if (expired) await saveRoom(store, roomCode, record);
    sendJson(res, 400, { ok: false, error: result.error });
    return;
  }

  record.state = result.state;
  record.version += 1;
  record.events = appendEvents(record.events, record.version, result.events);
  record.nextBotActionAt = now + botDelayMs;
  record.updatedAt = now;

  await saveRoom(store, roomCode, record);
  const actionVersioned = tagEvents(record.version, result.events);
  sendJson(res, 200, {
    ok: true,
    version: record.version,
    state: record.state,
    events: expired ? expired.events.concat(result.events) : result.events,
    versionedEvents: expired ? expired.versionedEvents.concat(actionVersioned) : actionVersioned,
  });
}

async function handleGetState(url: URL, res: ServerResponse, botDelayMs: number): Promise<void> {
  const roomCode = (url.searchParams.get('roomCode') ?? '').trim().toUpperCase();
  if (!roomCode) {
    sendJson(res, 400, { ok: false, error: 'Missing roomCode query parameter' });
    return;
  }

  const store = getRoomStore();
  const record = await store.get(roomCode);
  if (!record) {
    sendJson(res, 404, ROOM_EXPIRED_RESPONSE);
    return;
  }

  const sinceRaw = Number(url.searchParams.get('since') ?? '0');
  const since = Number.isFinite(sinceRaw) ? sinceRaw : 0;
  const playerId = url.searchParams.get('playerId') ?? undefined;
  const now = Date.now();

  let stateMutated = false;
  let lastSeenTouched = false;

  if (playerId) {
    const caller = record.state.players.find((p) => p.id === playerId);
    if (caller) {
      const prevSeen = record.lastSeen[playerId] ?? 0;
      if (now - prevSeen >= 4000) {
        record.lastSeen[playerId] = now;
        lastSeenTouched = true;
      }
      if (!caller.connected) {
        caller.connected = true;
        stateMutated = true;
      }
    }
  }

  for (const p of record.state.players) {
    if (p.isBot || !p.connected) continue;
    const seen = record.lastSeen[p.id];
    if (typeof seen === 'number' && now - seen > PLAYER_INACTIVE_MS) {
      p.connected = false;
      stateMutated = true;
    }
  }

  if (stateMutated) {
    record.version += 1;
  }

  const expired = resolveExpiredTimersIfNeeded(record, now);
  if (expired) {
    record.nextBotActionAt = now + botDelayMs;
  }

  if (record.state.status === 'playing' && now >= record.nextBotActionAt) {
    const pendingBot = findPendingBotAction(record.state);
    if (pendingBot) {
      const botResult = applyLobbyOrEngineAction(
        record.state,
        pendingBot.botId,
        pendingBot.action,
        now,
      );
      if (!botResult.error) {
        record.state = botResult.state;
        record.version += 1;
        record.events = appendEvents(record.events, record.version, botResult.events);
        record.nextBotActionAt = now + botDelayMs;
        stateMutated = true;
      } else {
        record.nextBotActionAt = now + botDelayMs;
        lastSeenTouched = true;
      }
    }
  }

  if (stateMutated || expired || lastSeenTouched) {
    record.updatedAt = now;
    await saveRoom(store, roomCode, record);
  }

  if (record.version <= since) {
    sendJson(res, 200, {
      ok: true,
      unchanged: true,
      version: record.version,
    });
    return;
  }

  const versionedEvents = record.events.filter((entry) => entry.version > since);
  const events = versionedEvents.map((entry) => entry.event);

  sendJson(res, 200, {
    ok: true,
    unchanged: false,
    version: record.version,
    state: record.state,
    events,
    versionedEvents,
  });
}

function resolveApiPath(url: URL): string {
  const rawPath = url.pathname;
  const routeParam = url.searchParams.get('route');
  if (
    routeParam !== null &&
    (rawPath === '/api/index' ||
      rawPath === '/api/index/' ||
      rawPath === '/api' ||
      rawPath === '/api/')
  ) {
    return `/api/${routeParam.replace(/^\/+/, '')}`;
  }
  return rawPath;
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options?: ApiHandlerOptions,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const pathname = resolveApiPath(url);

  if (!pathname.startsWith('/api/') && pathname !== '/api') {
    return false;
  }

  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }

  const mode = options?.mode ?? 'local';
  const botDelayMs = options?.botDelayMs ?? BOT_ACTION_DELAY_MS;

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      const store = getRoomStore();
      const rooms = await store.count();
      sendJson(res, 200, {
        ok: true,
        mode,
        transport: mode === 'vercel' ? 'http' : 'ws',
        storage: store.kind,
        rooms,
        schemaVersion: GAME_SCHEMA_VERSION,
      });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/action') {
      await handleAction(req, res, botDelayMs);
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      await retryRoomWrites(res, () => handleGetState(url, res, botDelayMs));
      return true;
    }

    sendJson(res, 404, { ok: false, error: 'Unknown API endpoint' });
    return true;
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
    return true;
  }
}
