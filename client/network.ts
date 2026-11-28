import { GAME_SCHEMA_VERSION } from '../shared/constants';
import type { ClientMessage, GameEvent, GameState, ServerMessage } from '../shared/types';

const SESSION_STORAGE_KEY = 'shawarmoly_session';
const HEALTH_TIMEOUT_MS = 2500;
const HTTP_POLL_INTERVAL_MS = 850;
const HTTP_RESUME_TIMEOUT_MS = 10_000;

type ResumeRequest = Extract<ClientMessage, { type: 'joinRoom' }> & { reconnectToken: string };

export interface SavedSession {
  roomCode: string;
  playerName: string;
  reconnectToken: string;
  schemaVersion?: number;
}

export interface NetworkHandlers {
  onJoined: (payload: {
    roomCode: string;
    playerId: string;
    reconnectToken: string;
    state: GameState;
  }) => void;
  onState: (state: GameState, events: GameEvent[]) => void;
  onError: (message: string) => void;
  onRoomExpired?: (message: string) => void;
  onConnectionChange: (connected: boolean) => void;
}

interface VersionedGameEvent {
  version: number;
  event: GameEvent;
}

interface HttpActionResponse {
  ok: boolean;
  code?: string;
  error?: string;
  joined?: {
    roomCode: string;
    playerId: string;
    reconnectToken: string;
  };
  left?: boolean;
  version?: number;
  state?: GameState;
  events?: GameEvent[];
  versionedEvents?: VersionedGameEvent[];
}

interface HttpStateResponse {
  ok: boolean;
  code?: string;
  error?: string;
  unchanged?: boolean;
  version?: number;
  state?: GameState;
  events?: GameEvent[];
  versionedEvents?: VersionedGameEvent[];
}

export class GameNetwork {
  private handlers: NetworkHandlers;
  private mode: 'detecting' | 'ws' | 'http' = 'detecting';
  private ws: WebSocket | null = null;
  private queue: ClientMessage[] = [];
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private pollTimer: number | null = null;
  private pollInFlight = false;
  private flushingHttp = false;
  private detecting = false;
  private connectedOnce = false;
  private reconnectAttempts = 0;
  private manualDisconnect = false;
  private lastPlayerName = '';
  private activeInRoom = false;

  private httpRoomCode: string | null = null;
  private httpPlayerId: string | null = null;
  private httpReconnectToken: string | null = null;
  private httpVersion = 0;

  constructor(handlers: NetworkHandlers) {
    this.handlers = handlers;
  }

  connect(): void {
    if (this.mode === 'http' && this.connectedOnce) {
      return;
    }
    if (this.detecting) {
      return;
    }
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.manualDisconnect = false;
    this.clearReconnectTimer();

    if (this.mode === 'ws') {
      this.connectWebSocket();
      return;
    }

    void this.detectAndConnect();
  }

  private async detectAndConnect(): Promise<void> {
    this.detecting = true;
    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
      try {
        const res = await fetch('/api/health', {
          method: 'GET',
          signal: controller.signal,
          cache: 'no-store',
        });
        if (res.ok) {
          const health = (await res.json()) as { transport?: string };
          if (this.manualDisconnect) return;
          if (health.transport === 'http') {
            this.enterHttpMode();
            return;
          }
        }
      } finally {
        window.clearTimeout(timeoutId);
      }
    } catch {
      // Fall through to WebSocket attempt
    } finally {
      this.detecting = false;
    }

    if (!this.manualDisconnect) {
      this.connectWebSocket();
    }
  }

  private getResumeRequest(): ResumeRequest | null {
    if (this.queue.some((msg) => msg.type === 'createRoom' || msg.type === 'joinRoom')) {
      return null;
    }
    const saved = this.getSavedSession();
    if (!saved) return null;
    const invitedRoom = new URLSearchParams(window.location.search)
      .get('room')
      ?.trim()
      .toUpperCase();
    if (invitedRoom && invitedRoom !== saved.roomCode) return null;
    return {
      type: 'joinRoom',
      roomCode: saved.roomCode,
      playerName: saved.playerName,
      reconnectToken: saved.reconnectToken,
    };
  }

  private expireRoom(message: string): void {
    this.clearReconnectTimer();
    this.clearSession();
    this.stopHttpPolling();
    this.httpRoomCode = null;
    this.httpPlayerId = null;
    this.httpReconnectToken = null;
    this.httpVersion = 0;
    this.queue = [];
    (this.handlers.onRoomExpired ?? this.handlers.onError)(message);
  }

  private connectWebSocket(): void {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const socket = new WebSocket(wsUrl);
    this.ws = socket;
    let awaitingResume = false;

    socket.addEventListener('open', () => {
      if (this.ws !== socket) return;
      this.mode = 'ws';
      this.connectedOnce = true;
      this.reconnectAttempts = 0;
      this.startPing();
      const resume = this.getResumeRequest();
      if (resume) {
        awaitingResume = true;
        socket.send(JSON.stringify(resume));
      } else {
        this.handlers.onConnectionChange(true);
        this.flushWsQueue();
      }
    });

    socket.addEventListener('message', (event) => {
      if (this.ws !== socket) return;
      let parsed: ServerMessage;
      try {
        parsed = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        this.handlers.onError('Received invalid message from server.');
        return;
      }

      switch (parsed.type) {
        case 'joined': {
          awaitingResume = false;
          this.handlers.onConnectionChange(true);
          this.activeInRoom = true;
          const me = parsed.state.players.find((p) => p.id === parsed.playerId);
          const resolvedName =
            me?.name || this.lastPlayerName || this.getSavedSession()?.playerName || 'Chef';
          this.saveSession(parsed.roomCode, resolvedName, parsed.reconnectToken);
          this.handlers.onJoined({
            roomCode: parsed.roomCode,
            playerId: parsed.playerId,
            reconnectToken: parsed.reconnectToken,
            state: parsed.state,
          });
          this.flushWsQueue();
          break;
        }
        case 'state': {
          this.handlers.onState(parsed.state, parsed.events ?? []);
          break;
        }
        case 'error': {
          if (awaitingResume) {
            awaitingResume = false;
            if (parsed.code === 'ROOM_EXPIRED' || parsed.code === 'SESSION_EXPIRED') {
              this.expireRoom(parsed.message);
              break;
            }
          }
          this.handlers.onError(parsed.message);
          break;
        }
        case 'pong': {
          break;
        }
      }
    });

    socket.addEventListener('close', () => {
      if (this.ws !== socket) return;
      this.stopPing();
      this.ws = null;

      if (!this.manualDisconnect && !this.connectedOnce && this.mode !== 'ws') {
        // Serverless hosts without WebSocket support fall back automatically to HTTP polling
        this.enterHttpMode();
        return;
      }

      this.handlers.onConnectionChange(false);

      if (!this.manualDisconnect) {
        this.scheduleReconnect();
      }
    });

    socket.addEventListener('error', () => {
      // 'close' event handles state update and fallback/reconnect scheduling
    });
  }

  private enterHttpMode(): void {
    this.mode = 'http';
    this.connectedOnce = true;
    this.reconnectAttempts = 0;
    const resume = !this.activeInRoom && this.getResumeRequest();
    if (resume) {
      this.queue.unshift(resume);
    } else {
      this.handlers.onConnectionChange(true);
    }

    if (this.queue.length > 0) {
      void this.flushHttpQueue();
    }
  }

  send(msg: ClientMessage): void {
    if (msg.type === 'createRoom' || msg.type === 'joinRoom') {
      this.clearReconnectTimer();
      this.lastPlayerName = msg.playerName;
    }

    if (msg.type === 'leaveRoom') {
      const leavePayload =
        this.mode === 'http' && this.httpRoomCode && this.httpPlayerId && this.httpReconnectToken
          ? {
              roomCode: this.httpRoomCode,
              playerId: this.httpPlayerId,
              reconnectToken: this.httpReconnectToken,
            }
          : null;

      this.activeInRoom = false;
      this.clearSession();
      this.stopHttpPolling();
      this.httpRoomCode = null;
      this.httpPlayerId = null;
      this.httpReconnectToken = null;
      this.httpVersion = 0;

      if (this.mode === 'http') {
        if (leavePayload) {
          void fetch('/api/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...leavePayload, message: msg }),
          }).catch(() => {});
        }
        return;
      }
    }

    if (this.mode === 'http') {
      if (msg.type === 'ping') return;
      this.queue.push(msg);
      void this.flushHttpQueue();
      return;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return;
    }

    this.queue.push(msg);
    if (!this.detecting && (!this.ws || this.ws.readyState === WebSocket.CLOSED)) {
      this.connect();
    }
  }

  private async flushHttpQueue(): Promise<void> {
    if (this.flushingHttp || this.mode !== 'http') return;
    this.flushingHttp = true;

    try {
      while (this.queue.length > 0 && !this.manualDisconnect && this.mode === 'http') {
        const msg = this.queue.shift()!;
        if (msg.type === 'ping') continue;
        const resuming = msg.type === 'joinRoom' && Boolean(msg.reconnectToken);

        let res: Response;
        let data: HttpActionResponse | null;
        try {
          res = await fetch('/api/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: resuming ? AbortSignal.timeout(HTTP_RESUME_TIMEOUT_MS) : undefined,
            body: JSON.stringify({
              roomCode: this.httpRoomCode ?? undefined,
              playerId: this.httpPlayerId ?? undefined,
              reconnectToken: this.httpReconnectToken ?? undefined,
              message: msg,
            }),
          });
          data = (await res.json().catch(() => null)) as HttpActionResponse | null;
        } catch {
          if (resuming) {
            this.retryHttpResume(msg);
            return;
          }
          this.handlers.onError('Network error communicating with server.');
          continue;
        }

        if (!res.ok || !data || !data.ok) {
          const roomGone = res.status === 404 || data?.code === 'ROOM_EXPIRED';
          if (resuming && data?.code === 'SESSION_EXPIRED') {
            this.expireRoom(data.error || 'Your saved seat is no longer available.');
          } else if (roomGone && (resuming || this.activeInRoom)) {
            this.expireRoom(data?.error || 'This kitchen room is no longer available.');
          } else if (resuming && (!data || res.status >= 500 || res.status === 409)) {
            this.retryHttpResume(msg);
            return;
          } else {
            this.handlers.onError(data?.error || `Server error (${res.status})`);
          }
          continue;
        }

        if (data.joined && data.state) {
          this.reconnectAttempts = 0;
          this.handlers.onConnectionChange(true);
          this.activeInRoom = true;
          this.httpRoomCode = data.joined.roomCode;
          this.httpPlayerId = data.joined.playerId;
          this.httpReconnectToken = data.joined.reconnectToken;
          this.httpVersion = data.version ?? 0;

          const me = data.state.players.find((p) => p.id === data.joined!.playerId);
          const resolvedName =
            me?.name || this.lastPlayerName || this.getSavedSession()?.playerName || 'Chef';
          this.saveSession(data.joined.roomCode, resolvedName, data.joined.reconnectToken);
          this.startHttpPolling();

          this.handlers.onJoined({
            roomCode: data.joined.roomCode,
            playerId: data.joined.playerId,
            reconnectToken: data.joined.reconnectToken,
            state: data.state,
          });
        } else if (this.activeInRoom && data.state && !data.left) {
          this.deliverHttpState(data);
        }
      }
    } finally {
      this.flushingHttp = false;
    }
  }

  private retryHttpResume(msg: ClientMessage): void {
    this.handlers.onConnectionChange(false);
    this.scheduleReconnect(() => {
      this.queue.unshift(msg);
      void this.flushHttpQueue();
    });
  }

  private startHttpPolling(): void {
    this.stopHttpPolling();
    this.pollTimer = window.setInterval(() => {
      void this.pollHttpState();
    }, HTTP_POLL_INTERVAL_MS);
  }

  private stopHttpPolling(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.pollInFlight = false;
  }

  private deliverHttpState(data: {
    version?: number;
    state?: GameState;
    events?: GameEvent[];
    versionedEvents?: VersionedGameEvent[];
  }): void {
    if (!data.state) return;

    const incomingVersion = data.version ?? this.httpVersion;
    if (data.version !== undefined && incomingVersion <= this.httpVersion) {
      return;
    }

    const unseenEvents = Array.isArray(data.versionedEvents)
      ? data.versionedEvents
          .filter((entry) => entry.version > this.httpVersion)
          .map((entry) => entry.event)
      : (data.events ?? []);

    this.httpVersion = Math.max(this.httpVersion, incomingVersion);
    this.handlers.onState(data.state, unseenEvents);
  }

  private async pollHttpState(): Promise<void> {
    if (
      this.pollInFlight ||
      this.flushingHttp ||
      this.manualDisconnect ||
      this.mode !== 'http' ||
      !this.httpRoomCode ||
      !this.httpPlayerId
    ) {
      return;
    }

    const requestedRoomCode = this.httpRoomCode;
    this.pollInFlight = true;
    try {
      const qs = new URLSearchParams({
        roomCode: requestedRoomCode,
        since: String(this.httpVersion),
        playerId: this.httpPlayerId,
      });
      const res = await fetch(`/api/state?${qs.toString()}`, {
        method: 'GET',
        cache: 'no-store',
      });
      if (!this.activeInRoom || this.httpRoomCode !== requestedRoomCode) {
        return;
      }
      const data = (await res.json().catch(() => null)) as HttpStateResponse | null;
      if (!this.activeInRoom || this.httpRoomCode !== requestedRoomCode) {
        return;
      }

      if (!res.ok || !data || data.ok === false) {
        if (res.status === 404 || data?.code === 'ROOM_EXPIRED') {
          this.expireRoom(data?.error || 'This kitchen room is no longer available.');
        }
        return;
      }

      if (!data.unchanged && data.state) {
        this.deliverHttpState(data);
      }
    } catch {
      // Transient polling failures will retry on next tick
    } finally {
      this.pollInFlight = false;
    }
  }

  saveSession(roomCode: string, playerName: string, reconnectToken: string): void {
    try {
      const payload: SavedSession = {
        roomCode,
        playerName,
        reconnectToken,
        schemaVersion: GAME_SCHEMA_VERSION,
      };
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage errors
    }
  }

  getSavedSession(): SavedSession | null {
    try {
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<SavedSession>;
      if (parsed.schemaVersion !== GAME_SCHEMA_VERSION) {
        this.clearSession();
        return null;
      }
      if (parsed.roomCode && parsed.playerName && parsed.reconnectToken) {
        return {
          roomCode: parsed.roomCode,
          playerName: parsed.playerName,
          reconnectToken: parsed.reconnectToken,
          schemaVersion: parsed.schemaVersion,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  clearSession(): void {
    this.activeInRoom = false;
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.stopPing();
    this.stopHttpPolling();
    this.queue = [];
    this.mode = 'detecting';
    this.connectedOnce = false;
    this.httpRoomCode = null;
    this.httpPlayerId = null;
    this.httpReconnectToken = null;
    this.httpVersion = 0;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.handlers.onConnectionChange(false);
  }

  private flushWsQueue(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (next) {
        this.ws.send(JSON.stringify(next));
      }
    }
  }

  private scheduleReconnect(reconnect = () => this.connect()): void {
    this.clearReconnectTimer();
    const baseDelay = Math.min(1000 * 2 ** this.reconnectAttempts, 10000);
    const jitter = Math.floor(Math.random() * 250);
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      reconnect();
    }, baseDelay + jitter);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' } satisfies ClientMessage));
      }
    }, 25000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
