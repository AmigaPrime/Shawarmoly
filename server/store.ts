import { GAME_SCHEMA_VERSION } from '../shared/constants.js';
import type { GameEvent, GameState } from '../shared/types.js';

export interface VersionedEvent {
  version: number;
  event: GameEvent;
}

export interface StoredRoomRecord {
  schemaVersion?: number;
  revision?: string;
  state: GameState;
  version: number;
  events: VersionedEvent[]; // capped to last 80
  reconnectTokens: Record<string, string>; // token -> playerId
  lastSeen: Record<string, number>; // playerId -> epoch ms
  nextBotActionAt: number;
  updatedAt: number;
}

export interface RoomStore {
  readonly kind: 'redis' | 'memory';
  get(roomCode: string): Promise<StoredRoomRecord | null>;
  set(roomCode: string, record: StoredRoomRecord, onlyIfUnchanged?: boolean): Promise<boolean>;
  delete(roomCode: string): Promise<void>;
  count(): Promise<number>;
}

const ROOM_PREFIX = `shawarmoly:v${GAME_SCHEMA_VERSION}:room:`;
const MEMORY_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const REDIS_TTL_SECONDS = 6 * 60 * 60; // 6 hours
const GLOBAL_STORE_KEY = '__shawarmolyMemoryRoomStore__';

// Polls, bot actions, and simultaneous submissions can land on different Vercel instances.
const WRITE_IF_UNCHANGED = `
local raw = redis.call('GET', KEYS[1])
if not raw or cjson.decode(raw).revision ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1
`;

function normalizeCode(roomCode: string): string {
  return roomCode.trim().toUpperCase();
}

function getGlobalRoomMap(): Map<string, StoredRoomRecord> {
  const g = globalThis as Record<string, unknown>;
  if (!(g[GLOBAL_STORE_KEY] instanceof Map)) {
    g[GLOBAL_STORE_KEY] = new Map<string, StoredRoomRecord>();
  }
  return g[GLOBAL_STORE_KEY] as Map<string, StoredRoomRecord>;
}

export class MemoryRoomStore implements RoomStore {
  readonly kind = 'memory' as const;
  private readonly rooms: Map<string, StoredRoomRecord>;

  constructor() {
    this.rooms = getGlobalRoomMap();
  }

  private prune(now = Date.now()): void {
    for (const [code, record] of this.rooms.entries()) {
      if (now - record.updatedAt > MEMORY_TTL_MS) {
        this.rooms.delete(code);
      }
    }
  }

  async get(roomCode: string): Promise<StoredRoomRecord | null> {
    this.prune();
    const key = normalizeCode(roomCode);
    const record = this.rooms.get(key);
    if (!record) return null;
    if (record.schemaVersion !== GAME_SCHEMA_VERSION) {
      this.rooms.delete(key);
      return null;
    }
    return structuredClone(record);
  }

  async set(roomCode: string, record: StoredRoomRecord, onlyIfUnchanged = false): Promise<boolean> {
    this.prune();
    const key = normalizeCode(roomCode);
    const current = this.rooms.get(key);
    if (onlyIfUnchanged && (!current || current.revision !== record.revision)) return false;
    this.rooms.set(
      key,
      structuredClone({
        ...record,
        schemaVersion: GAME_SCHEMA_VERSION,
        revision: crypto.randomUUID(),
      }),
    );
    return true;
  }

  async delete(roomCode: string): Promise<void> {
    this.prune();
    this.rooms.delete(normalizeCode(roomCode));
  }

  async count(): Promise<number> {
    this.prune();
    return this.rooms.size;
  }
}

export class UpstashRestRoomStore implements RoomStore {
  readonly kind = 'redis' as const;
  private readonly url: string;
  private readonly token: string;

  constructor(url: string, token: string) {
    this.url = url.replace(/\/+$/, '');
    this.token = token;
  }

  private async command<T = unknown>(args: (string | number)[]): Promise<T> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Upstash REST request failed (${res.status}): ${text}`);
    }

    const payload = (await res.json()) as { result?: T; error?: string };
    if (payload.error) {
      throw new Error(`Upstash Redis error: ${payload.error}`);
    }
    return payload.result as T;
  }

  async get(roomCode: string): Promise<StoredRoomRecord | null> {
    const key = `${ROOM_PREFIX}${normalizeCode(roomCode)}`;
    const raw = await this.command<string | null>(['GET', key]);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as StoredRoomRecord;
      if (parsed.schemaVersion !== GAME_SCHEMA_VERSION) {
        await this.delete(roomCode);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async set(roomCode: string, record: StoredRoomRecord, onlyIfUnchanged = false): Promise<boolean> {
    const key = `${ROOM_PREFIX}${normalizeCode(roomCode)}`;
    const versioned: StoredRoomRecord = {
      ...record,
      schemaVersion: GAME_SCHEMA_VERSION,
      revision: crypto.randomUUID(),
    };
    if (onlyIfUnchanged) {
      const updated = await this.command<number>([
        'EVAL',
        WRITE_IF_UNCHANGED,
        1,
        key,
        record.revision ?? '',
        JSON.stringify(versioned),
        REDIS_TTL_SECONDS,
      ]);
      return updated === 1;
    }
    await this.command(['SET', key, JSON.stringify(versioned), 'EX', REDIS_TTL_SECONDS]);
    return true;
  }

  async delete(roomCode: string): Promise<void> {
    const key = `${ROOM_PREFIX}${normalizeCode(roomCode)}`;
    await this.command(['DEL', key]);
  }

  async count(): Promise<number> {
    const keys = await this.command<string[] | null>(['KEYS', `${ROOM_PREFIX}*`]);
    return Array.isArray(keys) ? keys.length : 0;
  }
}

export function getRoomStore(): RoomStore {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (url && token) {
    return new UpstashRestRoomStore(url, token);
  }
  return new MemoryRoomStore();
}
