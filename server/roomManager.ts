import type { WebSocket } from 'ws';
import {
  AUCTION_DURATION_MS,
  BOT_ACTION_DELAY_MS,
  BOT_NAMES,
  DEFAULT_STARTING_CASH,
  MAX_PLAYERS,
  MINIGAME_SERVER_GRACE_MS,
  PIECE_CATALOG,
} from '../shared/constants.js';
import type {
  ClientMessage,
  GameEvent,
  GameState,
  PieceId,
  ServerMessage,
} from '../shared/types.js';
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

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

interface Room {
  code: string;
  state: GameState;
  sockets: Map<string, WebSocket>;
  reconnectTokens: Map<string, string>;
  playerTokens: Map<string, string>;
  matchTimer: ReturnType<typeof setTimeout> | null;
  auctionTimer: ReturnType<typeof setTimeout> | null;
  minigameTimer: ReturnType<typeof setTimeout> | null;
  botTimer: ReturnType<typeof setTimeout> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

export interface RoomManagerOptions {
  botDelayMs?: number;
  emptyRoomGraceMs?: number;
  auctionDurationMs?: number;
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private socketMeta = new WeakMap<WebSocket, { roomCode: string; playerId: string }>();
  private readonly botDelayMs: number;
  private readonly emptyRoomGraceMs: number;
  private readonly auctionDurationMs: number;
  private disposed = false;

  constructor(options?: RoomManagerOptions) {
    this.botDelayMs = options?.botDelayMs ?? BOT_ACTION_DELAY_MS;
    this.emptyRoomGraceMs = options?.emptyRoomGraceMs ?? 30_000;
    this.auctionDurationMs = options?.auctionDurationMs ?? AUCTION_DURATION_MS;
  }

  getStats(): { rooms: number; players: number } {
    let players = 0;
    for (const room of this.rooms.values()) {
      players += room.state.players.length;
    }
    return { rooms: this.rooms.size, players };
  }

  getRoomState(roomCode: string): GameState | undefined {
    return this.rooms.get(roomCode.toUpperCase())?.state;
  }

  handleMessage(ws: WebSocket, msg: ClientMessage): void {
    if (this.disposed) return;

    switch (msg.type) {
      case 'ping': {
        this.send(ws, { type: 'pong', serverTime: Date.now() });
        return;
      }
      case 'createRoom': {
        this.handleCreateRoom(ws, msg);
        return;
      }
      case 'joinRoom': {
        this.handleJoinRoom(ws, msg);
        return;
      }
      case 'leaveRoom': {
        this.handleLeaveRoom(ws);
        return;
      }
      default: {
        const meta = this.socketMeta.get(ws);
        if (!meta) {
          this.sendError(ws, 'You are not in a room');
          return;
        }
        const room = this.rooms.get(meta.roomCode);
        if (!room) {
          this.sendError(ws, 'Room no longer exists', 'ROOM_EXPIRED');
          return;
        }
        this.handleRoomMessage(room, meta.playerId, msg, ws);
      }
    }
  }

  handleDisconnect(ws: WebSocket): void {
    const meta = this.socketMeta.get(ws);
    if (!meta) return;
    this.socketMeta.delete(ws);

    const room = this.rooms.get(meta.roomCode);
    if (!room) return;

    if (room.sockets.get(meta.playerId) !== ws) {
      return;
    }
    room.sockets.delete(meta.playerId);

    const player = room.state.players.find((p) => p.id === meta.playerId);
    if (player) {
      player.connected = false;
      this.broadcastState(room, [
        {
          type: 'toast',
          playerId: player.id,
          message: `${player.name} disconnected`,
        },
      ]);
    }

    this.maybeScheduleRoomCleanup(room);
  }

  dispose(): void {
    this.disposed = true;
    for (const room of this.rooms.values()) {
      this.clearRoomTimers(room);
    }
    this.rooms.clear();
  }

  private handleCreateRoom(
    ws: WebSocket,
    msg: Extract<ClientMessage, { type: 'createRoom' }>,
  ): void {
    const cleanName = msg.playerName?.trim().slice(0, 24);
    if (!cleanName) {
      this.sendError(ws, 'Player name is required');
      return;
    }

    this.detachSocketFromCurrentRoom(ws);

    const roomCode = this.generateRoomCode();
    const playerId = crypto.randomUUID();
    const reconnectToken = crypto.randomUUID();
    const piece = this.isValidPiece(msg.piece) ? msg.piece : PIECE_CATALOG[0].id;

    const state = createInitialGameState(roomCode, playerId, msg.settings);
    const hostPlayer = createPlayer(playerId, cleanName, piece, false);
    hostPlayer.cash = state.settings.startingCash;
    state.players.push(hostPlayer);

    const room: Room = {
      code: roomCode,
      state,
      sockets: new Map([[playerId, ws]]),
      reconnectTokens: new Map([[reconnectToken, playerId]]),
      playerTokens: new Map([[playerId, reconnectToken]]),
      matchTimer: null,
      auctionTimer: null,
      minigameTimer: null,
      botTimer: null,
      cleanupTimer: null,
    };

    this.rooms.set(roomCode, room);
    this.socketMeta.set(ws, { roomCode, playerId });

    this.send(ws, {
      type: 'joined',
      roomCode,
      playerId,
      reconnectToken,
      state: room.state,
    });
  }

  private handleJoinRoom(ws: WebSocket, msg: Extract<ClientMessage, { type: 'joinRoom' }>): void {
    const code = msg.roomCode?.trim().toUpperCase();
    if (!code) {
      this.sendError(ws, 'Room code is required');
      return;
    }
    const room = this.rooms.get(code);
    if (!room) {
      this.sendError(ws, `Room ${code} not found`, 'ROOM_EXPIRED');
      return;
    }

    if (msg.reconnectToken !== undefined) {
      const playerId = room.reconnectTokens.get(msg.reconnectToken);
      const existingPlayer = room.state.players.find((p) => p.id === playerId);
      if (!existingPlayer) {
        this.sendError(ws, 'Invalid player session token', 'SESSION_EXPIRED');
        return;
      }

      const existingId = existingPlayer.id;
      const previousMeta = this.socketMeta.get(ws);
      if (
        previousMeta &&
        (previousMeta.roomCode !== code || previousMeta.playerId !== existingId)
      ) {
        this.detachSocketFromCurrentRoom(ws);
      }

      const oldSocket = room.sockets.get(existingId);
      if (oldSocket && oldSocket !== ws) {
        this.socketMeta.delete(oldSocket);
      }

      existingPlayer.connected = true;
      this.finishExpiredMatch(room, Date.now());
      room.sockets.set(existingId, ws);
      this.socketMeta.set(ws, { roomCode: code, playerId: existingId });
      this.cancelCleanupTimer(room);

      this.send(ws, {
        type: 'joined',
        roomCode: code,
        playerId: existingId,
        reconnectToken: msg.reconnectToken,
        state: room.state,
      });
      this.broadcastState(room, [
        {
          type: 'toast',
          playerId: existingId,
          message: `${existingPlayer.name} reconnected!`,
        },
      ]);
      this.scheduleTimers(room);
      return;
    }

    this.finishExpiredMatch(room, Date.now());
    if (room.state.status === 'finished') {
      this.sendError(ws, 'Game has already finished');
      return;
    }
    if (room.state.players.length >= MAX_PLAYERS) {
      this.sendError(ws, `Room is full (maximum ${MAX_PLAYERS} players)`);
      return;
    }

    const cleanName = msg.playerName?.trim().slice(0, 24);
    if (!cleanName) {
      this.sendError(ws, 'Player name is required');
      return;
    }

    this.detachSocketFromCurrentRoom(ws);

    const piece = this.pickAvailablePiece(room.state, msg.piece);
    if (!piece) {
      this.sendError(ws, 'No pieces available');
      return;
    }

    const playerId = crypto.randomUUID();
    const reconnectToken = crypto.randomUUID();
    seatHumanPlayer(room.state, playerId, cleanName, piece);

    room.sockets.set(playerId, ws);
    room.reconnectTokens.set(reconnectToken, playerId);
    room.playerTokens.set(playerId, reconnectToken);
    this.socketMeta.set(ws, { roomCode: code, playerId });
    this.cancelCleanupTimer(room);

    this.send(ws, {
      type: 'joined',
      roomCode: code,
      playerId,
      reconnectToken,
      state: room.state,
    });
    this.broadcastState(room, [
      {
        type: 'toast',
        playerId,
        message: `${cleanName} joined the kitchen!`,
      },
    ]);
  }

  private handleLeaveRoom(ws: WebSocket): void {
    this.detachSocketFromCurrentRoom(ws);
  }

  private detachSocketFromCurrentRoom(ws: WebSocket): void {
    const meta = this.socketMeta.get(ws);
    if (!meta) return;
    this.socketMeta.delete(ws);

    const room = this.rooms.get(meta.roomCode);
    if (!room) return;

    if (room.sockets.get(meta.playerId) === ws) {
      room.sockets.delete(meta.playerId);
    }

    const playerIdx = room.state.players.findIndex((p) => p.id === meta.playerId);
    if (playerIdx === -1) return;

    if (room.state.status === 'lobby') {
      const removed = room.state.players.splice(playerIdx, 1)[0];
      const token = room.playerTokens.get(meta.playerId);
      if (token) {
        room.reconnectTokens.delete(token);
        room.playerTokens.delete(meta.playerId);
      }

      if (room.state.hostId === meta.playerId) {
        const nextHuman = room.state.players.find((p) => !p.isBot);
        const nextAny = room.state.players[0];
        if (nextHuman) {
          room.state.hostId = nextHuman.id;
        } else if (nextAny) {
          room.state.hostId = nextAny.id;
        }
      }

      const hasHumans = room.state.players.some((p) => !p.isBot);
      if (!hasHumans) {
        this.clearRoomTimers(room);
        this.rooms.delete(room.code);
        return;
      }

      this.broadcastState(room, [
        {
          type: 'toast',
          playerId: removed.id,
          message: `${removed.name} left the lobby`,
        },
      ]);
      return;
    }

    const player = room.state.players[playerIdx];
    player.connected = false;
    this.broadcastState(room, [
      {
        type: 'toast',
        playerId: player.id,
        message: `${player.name} left the room`,
      },
    ]);
    this.maybeScheduleRoomCleanup(room);
  }

  private handleRoomMessage(room: Room, playerId: string, msg: ClientMessage, ws: WebSocket): void {
    const now = Date.now();
    if (this.finishExpiredMatch(room, now)) return;

    switch (msg.type) {
      case 'selectPiece': {
        if (room.state.status !== 'lobby') {
          this.sendError(ws, 'Can only change piece in the lobby');
          return;
        }
        if (!this.isValidPiece(msg.piece)) {
          this.sendError(ws, 'Invalid piece');
          return;
        }
        const taken = room.state.players.some((p) => p.id !== playerId && p.piece === msg.piece);
        if (taken) {
          this.sendError(ws, 'That mascot is already taken');
          return;
        }
        const player = room.state.players.find((p) => p.id === playerId)!;
        const entry = PIECE_CATALOG.find((p) => p.id === msg.piece)!;
        player.piece = msg.piece;
        player.color = entry.color;
        this.broadcastState(room);
        return;
      }

      case 'setReady': {
        if (room.state.status !== 'lobby') {
          this.sendError(ws, 'Can only toggle ready in the lobby');
          return;
        }
        const player = room.state.players.find((p) => p.id === playerId)!;
        player.ready = Boolean(msg.ready);
        this.broadcastState(room);
        return;
      }

      case 'updateSettings': {
        if (room.state.status !== 'lobby') {
          this.sendError(ws, 'Can only change settings in the lobby');
          return;
        }
        if (room.state.hostId !== playerId) {
          this.sendError(ws, 'Only the host can update settings');
          return;
        }
        if (typeof msg.settings.startingCash === 'number') {
          const clamped = Math.max(200, Math.min(10_000, Math.floor(msg.settings.startingCash)));
          room.state.settings.startingCash = clamped || DEFAULT_STARTING_CASH;
          for (const p of room.state.players) {
            p.cash = room.state.settings.startingCash;
          }
        }
        if (typeof msg.settings.freeParkingPot === 'boolean') {
          room.state.settings.freeParkingPot = msg.settings.freeParkingPot;
        }
        if (typeof msg.settings.doubleGoBonus === 'boolean') {
          room.state.settings.doubleGoBonus = msg.settings.doubleGoBonus;
        }
        if (typeof msg.settings.roguelikeMode === 'boolean') {
          room.state.settings.roguelikeMode = msg.settings.roguelikeMode;
        }
        if (typeof msg.settings.minigamesEnabled === 'boolean') {
          room.state.settings.minigamesEnabled = msg.settings.minigamesEnabled;
        }
        this.broadcastState(room);
        return;
      }

      case 'addBot': {
        if (room.state.status !== 'lobby') {
          this.sendError(ws, 'Can only add bots in the lobby');
          return;
        }
        if (room.state.hostId !== playerId) {
          this.sendError(ws, 'Only the host can add bots');
          return;
        }
        if (room.state.players.length >= MAX_PLAYERS) {
          this.sendError(ws, `Maximum ${MAX_PLAYERS} players reached`);
          return;
        }
        const piece = this.pickAvailablePiece(room.state);
        if (!piece) {
          this.sendError(ws, 'No pieces available');
          return;
        }
        const usedNames = new Set(room.state.players.map((p) => p.name));
        const requested = msg.name?.trim().slice(0, 24);
        const botName =
          requested ||
          BOT_NAMES.find((n) => !usedNames.has(n)) ||
          `Chef Bot ${room.state.players.length + 1}`;
        const bot = createPlayer(crypto.randomUUID(), botName, piece, true);
        bot.cash = room.state.settings.startingCash;
        room.state.players.push(bot);
        this.broadcastState(room, [
          {
            type: 'toast',
            playerId: bot.id,
            message: `${bot.name} (AI) joined the kitchen!`,
          },
        ]);
        return;
      }

      case 'removeBot': {
        if (room.state.status !== 'lobby') {
          this.sendError(ws, 'Can only remove bots in the lobby');
          return;
        }
        if (room.state.hostId !== playerId) {
          this.sendError(ws, 'Only the host can remove bots');
          return;
        }
        const idx = room.state.players.findIndex((p) => p.id === msg.botId && p.isBot);
        if (idx === -1) {
          this.sendError(ws, 'Bot not found');
          return;
        }
        const [removed] = room.state.players.splice(idx, 1);
        this.broadcastState(room, [
          {
            type: 'toast',
            playerId: removed.id,
            message: `${removed.name} removed`,
          },
        ]);
        return;
      }

      default: {
        const result = this.applyEngineAction(room.state, playerId, msg, now);
        if (!result) {
          this.sendError(ws, `Unsupported message type: ${msg.type}`);
          return;
        }
        if (result.error) {
          this.sendError(ws, result.error);
          return;
        }
        room.state = result.state;
        this.broadcastState(room, result.events);
        this.scheduleTimers(room);
      }
    }
  }

  private applyEngineAction(
    state: GameState,
    playerId: string,
    msg: ClientMessage,
    now: number,
  ): EngineResult | null {
    switch (msg.type) {
      case 'startGame':
        return startGame(state, playerId, undefined, now);
      case 'rollDice':
        return rollDice(state, playerId, undefined, undefined, undefined, now);
      case 'buyProperty':
        return buyProperty(state, playerId);
      case 'declineProperty':
        return declineProperty(
          state,
          playerId,
          now - (AUCTION_DURATION_MS - this.auctionDurationMs),
        );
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
        return null;
    }
  }

  private finishExpiredMatch(room: Room, now: number): boolean {
    const result = resolveExpiredMatch(room.state, now);
    if (!result) return false;
    room.state = result.state;
    this.scheduleTimers(room);
    this.broadcastState(room, result.events);
    return true;
  }

  private scheduleTimers(room: Room): void {
    this.scheduleMatchTimer(room);
    this.scheduleAuctionTimer(room);
    this.scheduleMinigameTimer(room);
    this.scheduleBotTimer(room);
  }

  private scheduleMatchTimer(room: Room): void {
    const deadline = room.state.matchEndsAt;
    if (room.state.status !== 'playing' || deadline === null) {
      this.cancelMatchTimer(room);
      return;
    }
    if (room.matchTimer !== null) return;

    room.matchTimer = setTimeout(
      () => {
        room.matchTimer = null;
        if (this.disposed || this.rooms.get(room.code) !== room) return;
        const now = Date.now();
        // If the wall clock moved backward, wait out the remaining time on the same deadline.
        if (!this.finishExpiredMatch(room, now)) this.scheduleMatchTimer(room);
      },
      Math.max(0, deadline - Date.now()),
    );
  }

  private scheduleMinigameTimer(room: Room): void {
    if (room.minigameTimer) {
      clearTimeout(room.minigameTimer);
      room.minigameTimer = null;
    }
    if (
      this.disposed ||
      room.state.status !== 'playing' ||
      room.state.phase !== 'minigame' ||
      !room.state.minigame
    ) {
      return;
    }

    const mg = room.state.minigame;
    const challenger = room.state.players.find((p) => p.id === mg.challengerId);
    const opponent = room.state.players.find((p) => p.id === mg.opponentId);
    const bothBots = Boolean(challenger?.isBot && opponent?.isBot);
    const delay = bothBots
      ? 25
      : Math.max(0, mg.endsAt + MINIGAME_SERVER_GRACE_MS - Date.now()) + 25;

    room.minigameTimer = setTimeout(() => {
      room.minigameTimer = null;
      if (this.disposed || this.rooms.get(room.code) !== room) return;
      const now = Date.now();
      if (this.finishExpiredMatch(room, now)) return;
      const result = resolveExpiredMinigame(room.state, now);
      if (!result.error) {
        room.state = result.state;
        this.broadcastState(room, result.events);
        this.scheduleTimers(room);
      }
    }, delay);
  }

  private scheduleAuctionTimer(room: Room): void {
    if (room.auctionTimer) {
      clearTimeout(room.auctionTimer);
      room.auctionTimer = null;
    }
    if (
      this.disposed ||
      room.state.status !== 'playing' ||
      room.state.phase !== 'auction' ||
      !room.state.auction
    ) {
      return;
    }

    const delay = Math.max(0, room.state.auction.endsAt - Date.now()) + 25;
    room.auctionTimer = setTimeout(() => {
      room.auctionTimer = null;
      if (this.disposed || this.rooms.get(room.code) !== room) return;
      const now = Date.now();
      if (this.finishExpiredMatch(room, now)) return;
      const result = resolveExpiredAuction(room.state, now);
      if (!result.error) {
        room.state = result.state;
        this.broadcastState(room, result.events);
        this.scheduleTimers(room);
      }
    }, delay);
  }

  private findNextActingBot(state: GameState): { botId: string; action: ClientMessage } | null {
    if (state.status !== 'playing') return null;

    if (state.activeTrade) {
      const target = state.players.find(
        (p) => p.id === state.activeTrade!.toPlayerId && p.isBot && !p.bankrupt,
      );
      if (target) {
        const action = chooseBotAction(state, target.id);
        if (action) return { botId: target.id, action };
      }
    }

    if (state.phase === 'auction' && state.auction) {
      for (const p of state.players) {
        if (!p.isBot || p.bankrupt) continue;
        const action = chooseBotAction(state, p.id);
        if (action) return { botId: p.id, action };
      }
      return null;
    }

    if (state.phase === 'debt' && state.debt) {
      const debtor = state.players.find(
        (p) => p.id === state.debt!.playerId && p.isBot && !p.bankrupt,
      );
      if (debtor) {
        const action = chooseBotAction(state, debtor.id);
        if (action) return { botId: debtor.id, action };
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

  private scheduleBotTimer(room: Room): void {
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
    if (this.disposed || room.state.status !== 'playing') return;

    const candidate = this.findNextActingBot(room.state);
    if (!candidate) return;

    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (this.disposed || this.rooms.get(room.code) !== room) return;
      const now = Date.now();
      if (this.finishExpiredMatch(room, now)) return;

      const freshCandidate = this.findNextActingBot(room.state);
      if (!freshCandidate) return;

      const result = this.applyEngineAction(
        room.state,
        freshCandidate.botId,
        freshCandidate.action,
        now,
      );
      if (result && !result.error) {
        room.state = result.state;
        this.broadcastState(room, result.events);
        this.scheduleTimers(room);
      }
    }, this.botDelayMs);
  }

  private maybeScheduleRoomCleanup(room: Room): void {
    const anyConnectedHuman = room.state.players.some((p) => !p.isBot && p.connected);
    if (anyConnectedHuman) return;

    this.cancelCleanupTimer(room);
    if (room.state.status === 'finished' || room.state.players.every((p) => p.isBot)) {
      this.clearRoomTimers(room);
      this.rooms.delete(room.code);
      return;
    }

    room.cleanupTimer = setTimeout(() => {
      room.cleanupTimer = null;
      const stillEmpty = !room.state.players.some((p) => !p.isBot && p.connected);
      if (stillEmpty) {
        this.clearRoomTimers(room);
        this.rooms.delete(room.code);
      }
    }, this.emptyRoomGraceMs);
  }

  private cancelCleanupTimer(room: Room): void {
    if (room.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
    }
  }

  private cancelMatchTimer(room: Room): void {
    if (room.matchTimer !== null) {
      clearTimeout(room.matchTimer);
      room.matchTimer = null;
    }
  }

  private clearRoomTimers(room: Room): void {
    this.cancelMatchTimer(room);
    if (room.auctionTimer) {
      clearTimeout(room.auctionTimer);
      room.auctionTimer = null;
    }
    if (room.minigameTimer) {
      clearTimeout(room.minigameTimer);
      room.minigameTimer = null;
    }
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
    this.cancelCleanupTimer(room);
  }

  private broadcastState(room: Room, events?: GameEvent[]): void {
    const payload: ServerMessage = {
      type: 'state',
      state: room.state,
      events: events && events.length > 0 ? events : undefined,
    };
    const encoded = JSON.stringify(payload);
    for (const socket of room.sockets.values()) {
      if (socket.readyState === socket.OPEN) {
        socket.send(encoded);
      }
    }
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private sendError(
    ws: WebSocket,
    message: string,
    code?: Extract<ServerMessage, { type: 'error' }>['code'],
  ): void {
    this.send(ws, { type: 'error', message, code });
  }

  private isValidPiece(piece?: PieceId): piece is PieceId {
    return Boolean(piece && PIECE_CATALOG.some((p) => p.id === piece));
  }

  private pickAvailablePiece(state: GameState, preferred?: PieceId): PieceId | null {
    const taken = new Set(state.players.map((p) => p.piece));
    if (this.isValidPiece(preferred) && !taken.has(preferred)) {
      return preferred;
    }
    const firstFree = PIECE_CATALOG.find((p) => !taken.has(p.id));
    return firstFree?.id ?? null;
  }

  private generateRoomCode(): string {
    for (let attempt = 0; attempt < 100; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) {
        code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    return crypto.randomUUID().slice(0, 4).toUpperCase();
  }
}
