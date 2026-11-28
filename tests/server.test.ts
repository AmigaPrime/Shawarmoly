import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { WebSocket as ServerWebSocket } from 'ws';
import { handleApiRequest } from '../server/httpApi';
import { createShawarmolyServer } from '../server/index';
import { RoomManager } from '../server/roomManager';
import { PIECE_CATALOG } from '../shared/constants';
import type {
  ClientMessage,
  GameEvent,
  GameState,
  MinigameState,
  ServerMessage,
} from '../shared/types';

interface TestClient {
  ws: WebSocket;
  send: (msg: ClientMessage) => void;
  nextMessage: (timeoutMs?: number) => Promise<ServerMessage>;
  waitFor: (
    predicate: (msg: ServerMessage) => boolean,
    timeoutMs?: number,
  ) => Promise<ServerMessage>;
  close: () => Promise<void>;
}

const openClients: TestClient[] = [];
let activeServer: Awaited<ReturnType<typeof createShawarmolyServer>> | null = null;
let activeHttpServer: http.Server | null = null;

async function startApiTestServer(botDelayMs = 30): Promise<number> {
  const srv = http.createServer((req, res) => {
    void handleApiRequest(req, res, { mode: 'vercel', botDelayMs }).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end('Not Found');
      }
    });
  });
  activeHttpServer = srv;
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', reject);
      resolve();
    });
  });
  const addr = srv.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind API test server');
  }
  return addr.port;
}

async function connectTestClient(port: number): Promise<TestClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const queue: ServerMessage[] = [];
  const waiters: Array<(msg: ServerMessage) => void> = [];

  ws.addEventListener('message', (event) => {
    const parsed = JSON.parse(String(event.data)) as ServerMessage;
    const waiter = waiters.shift();
    if (waiter) {
      waiter(parsed);
    } else {
      queue.push(parsed);
    }
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 4000);
    ws.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    ws.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(new Error('WebSocket connect error'));
      },
      { once: true },
    );
  });

  const nextMessage = (timeoutMs = 4000): Promise<ServerMessage> => {
    if (queue.length > 0) {
      return Promise.resolve(queue.shift()!);
    }
    return new Promise<ServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(onMsg);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WebSocket message after ${timeoutMs}ms`));
      }, timeoutMs);
      const onMsg = (msg: ServerMessage) => {
        clearTimeout(timer);
        resolve(msg);
      };
      waiters.push(onMsg);
    });
  };

  const waitFor = async (
    predicate: (msg: ServerMessage) => boolean,
    timeoutMs = 5000,
  ): Promise<ServerMessage> => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('Timed out waiting for matching ServerMessage');
      }
      const msg = await nextMessage(remaining);
      if (predicate(msg)) {
        return msg;
      }
    }
  };

  const close = async (): Promise<void> => {
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1000);
      ws.addEventListener(
        'close',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.close();
    });
  };

  const client: TestClient = {
    ws,
    send: (msg) => ws.send(JSON.stringify(msg)),
    nextMessage,
    waitFor,
    close,
  };
  openClients.push(client);
  return client;
}

afterEach(async () => {
  while (openClients.length > 0) {
    const client = openClients.pop()!;
    await client.close();
  }
  if (activeServer) {
    await activeServer.close();
    activeServer = null;
  }
  if (activeHttpServer) {
    const srv = activeHttpServer;
    activeHttpServer = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe('Shawarmoly Server & Multiplayer WebSocket Integration', () => {
  it('serves GET /api/health with { ok: true }', async () => {
    activeServer = await createShawarmolyServer({ port: 0, botDelayMs: 50 });
    const res = await fetch(`http://127.0.0.1:${activeServer.port}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  it('supports 8 concurrent WebSocket players, rejects 9th, plays turns, and reconnects cleanly', async () => {
    activeServer = await createShawarmolyServer({ port: 0, botDelayMs: 50 });
    const port = activeServer.port;

    const clients: TestClient[] = [];
    const playerIds: string[] = [];
    const reconnectTokens: string[] = [];

    // 1. Host creates room
    const host = await connectTestClient(port);
    clients.push(host);
    host.send({ type: 'createRoom', playerName: 'Chef 1', piece: 'chef-hat' });
    const joinedHost = await host.waitFor((m) => m.type === 'joined');
    if (joinedHost.type !== 'joined') throw new Error('Expected joined');
    const roomCode = joinedHost.roomCode;
    playerIds.push(joinedHost.playerId);
    reconnectTokens.push(joinedHost.reconnectToken);

    // 2. Players 2..8 join concurrently
    for (let i = 1; i < 8; i++) {
      const c = await connectTestClient(port);
      clients.push(c);
      c.send({
        type: 'joinRoom',
        roomCode,
        playerName: `Chef ${i + 1}`,
        piece: PIECE_CATALOG[i]!.id,
      });
      const joined = await c.waitFor((m) => m.type === 'joined');
      if (joined.type !== 'joined') throw new Error('Expected joined');
      playerIds.push(joined.playerId);
      reconnectTokens.push(joined.reconnectToken);
    }

    // Wait for host to observe all 8 players
    const fullLobby = await host.waitFor((m) => m.type === 'state' && m.state.players.length === 8);
    expect(fullLobby.type).toBe('state');

    // 3. 9th client gets rejected with error
    const ninth = await connectTestClient(port);
    ninth.send({ type: 'joinRoom', roomCode, playerName: 'Late Chef', piece: 'chef-hat' });
    const ninthErr = await ninth.waitFor((m) => m.type === 'error');
    expect(ninthErr.type).toBe('error');

    // 4. Ready toggle
    clients[1]!.send({ type: 'setReady', ready: true });
    const readyUpdate = await host.waitFor(
      (m) =>
        m.type === 'state' &&
        m.state.players.some((p) => p.id === playerIds[1] && p.ready === true),
    );
    expect(readyUpdate.type).toBe('state');

    // 5. Host starts 8-player match
    host.send({ type: 'startGame' });
    const startedMsg = await host.waitFor(
      (m) => m.type === 'state' && m.state.status === 'playing',
    );
    if (startedMsg.type !== 'state') throw new Error('Expected state');
    let state: GameState = startedMsg.state;
    expect(state.turnOrder.length).toBe(8);
    ninth.send({ type: 'joinRoom', roomCode, playerName: 'Late Chef' });
    expect(await ninth.nextMessage()).toEqual({
      type: 'error',
      message: 'Room is full (maximum 8 players)',
    });
    await ninth.close();

    // 6. Active player chooses starting boon (or rerolls), rolls dice, buys or declines property
    const activeId = state.turnOrder[state.currentTurnIndex]!;
    const activeIdx = playerIds.indexOf(activeId);
    const activeClient = clients[activeIdx]!;

    if (state.phase === 'choosingBoon' && state.pendingBoon) {
      activeClient.send({ type: 'rerollBoons' });
      const afterReroll = await activeClient.waitFor(
        (m) => m.type === 'state' && m.state.pendingBoon?.rerollsLeft === 0,
      );
      if (afterReroll.type !== 'state') throw new Error('Expected state');
      activeClient.send({
        type: 'chooseBoon',
        boonId: afterReroll.state.pendingBoon!.choices[0]!.id,
      });
      const afterBoon = await activeClient.waitFor(
        (m) => m.type === 'state' && m.state.phase === 'preRoll',
      );
      if (afterBoon.type !== 'state') throw new Error('Expected state');
    }

    activeClient.send({ type: 'rollDice' });
    const afterRoll = await activeClient.waitFor(
      (m) => m.type === 'state' && m.state.lastDice !== null && m.state.phase !== 'preRoll',
    );
    if (afterRoll.type !== 'state') throw new Error('Expected state');
    state = afterRoll.state;

    if (state.phase === 'awaitingBuyDecision') {
      activeClient.send({ type: 'buyProperty' });
      const afterBuy = await activeClient.waitFor(
        (m) => m.type === 'state' && m.state.phase === 'postRoll',
      );
      expect(afterBuy.type).toBe('state');
      state = (afterBuy as Extract<ServerMessage, { type: 'state' }>).state;
    }

    // Exercise Fated Dash (rerollDice) over WebSocket
    if (
      (state.players.find((p) => p.id === activeId)?.rerollTokens ?? 0) > 0 &&
      state.phase === 'postRoll'
    ) {
      activeClient.send({ type: 'rerollDice' });
      const afterDash = await activeClient.waitFor(
        (m) => m.type === 'state' && (m.events?.some((e) => e.type === 'diceRerolled') ?? false),
      );
      expect(afterDash.type).toBe('state');
    }

    // 7. Reconnect player 2 using reconnectToken
    await clients[1]!.close();
    const reconnected = await connectTestClient(port);
    reconnected.send({
      type: 'joinRoom',
      roomCode,
      playerName: 'Chef 2',
      reconnectToken: reconnectTokens[1],
    });
    const rejoined = await reconnected.waitFor((m) => m.type === 'joined');
    if (rejoined.type !== 'joined') throw new Error('Expected joined on reconnect');
    expect(rejoined.playerId).toBe(playerIds[1]);
    expect(rejoined.reconnectToken).toBe(reconnectTokens[1]);
    expect(rejoined.state.turnOrder).toEqual(state.turnOrder);
    expect(rejoined.state.status).toBe('playing');
  });

  it('admits a late player without disturbing a live auction and resumes the active seat', async () => {
    activeServer = await createShawarmolyServer({ port: 0 });
    const { port, roomManager } = activeServer;
    const host = await connectTestClient(port);
    host.send({
      type: 'createRoom',
      playerName: 'Host',
      settings: { startingCash: 2350, roguelikeMode: false, minigamesEnabled: false },
    });
    const created = await host.nextMessage();
    if (created.type !== 'joined') throw new Error('Expected created room');
    const { roomCode } = created;
    const guest = await connectTestClient(port);
    guest.send({ type: 'joinRoom', roomCode, playerName: 'Guest' });
    const seatedGuest = await guest.nextMessage();
    if (seatedGuest.type !== 'joined') throw new Error('Expected seated guest');

    host.send({ type: 'startGame' });
    await host.waitFor((m) => m.type === 'state' && m.state.status === 'playing');
    const fixture = roomManager.getRoomState(roomCode)!;
    fixture.currentTurnIndex = 1;
    fixture.phase = 'awaitingBuyDecision';
    fixture.pendingTileIndex = 1;
    const [bidderId, activeId] = fixture.turnOrder;
    const [active, activeSeat, bidder] =
      activeId === created.playerId ? [host, created, guest] : [guest, seatedGuest, host];
    active.send({ type: 'declineProperty' });
    await bidder.waitFor((m) => m.type === 'state' && m.state.phase === 'auction');
    bidder.send({ type: 'placeBid', amount: 50 });
    const onBid = await bidder.waitFor(
      (m) => m.type === 'state' && m.state.auction?.highestBid === 50,
    );
    if (onBid.type !== 'state' || !onBid.state.auction) throw new Error('Expected active auction');
    const before = onBid.state;

    const late = await connectTestClient(port);
    late.send({ type: 'joinRoom', roomCode, playerName: 'Late', reconnectToken: '' });
    expect(await late.nextMessage()).toMatchObject({ type: 'error', code: 'SESSION_EXPIRED' });
    expect(roomManager.getRoomState(roomCode)?.players).toHaveLength(2);

    late.send({ type: 'joinRoom', roomCode, playerName: 'Late', piece: 'chef-hat' });
    const admitted = await late.nextMessage();
    if (admitted.type !== 'joined') throw new Error('Expected late seat');
    const newcomer = admitted.state.players.at(-1)!;
    expect(newcomer).toMatchObject({
      id: admitted.playerId,
      name: 'Late',
      position: 0,
      cash: 2350,
      rerollTokens: 0,
    });
    expect(new Set(admitted.state.players.map((player) => player.piece)).size).toBe(3);
    expect(admitted.state).toEqual({
      ...before,
      players: [...before.players, newcomer],
      turnOrder: [...before.turnOrder, newcomer.id],
      logs: [
        ...before.logs,
        expect.objectContaining({
          tone: 'money',
          text: 'Late received ₪2350 from the bank as a late-join allowance.',
        }),
      ],
      auction: {
        ...before.auction!,
        passedPlayerIds: [...before.auction!.passedPlayerIds, newcomer.id],
      },
    });
    late.send({ type: 'placeBid', amount: 60 });
    expect(await late.waitFor((m) => m.type === 'error')).toMatchObject({
      message: 'You have already passed in this auction',
    });

    await active.close();
    await bidder.waitFor(
      (m) => m.type === 'state' && m.state.players.some((p) => p.id === activeId && !p.connected),
    );
    const refreshed = await connectTestClient(port);
    refreshed.send({
      type: 'joinRoom',
      roomCode,
      playerName: 'Ignored name',
      reconnectToken: activeSeat.reconnectToken,
    });
    expect(await refreshed.nextMessage()).toEqual({
      ...activeSeat,
      state: admitted.state,
    });
    refreshed.send({ type: 'passAuction' });
    const settled = await bidder.waitFor((m) => m.type === 'state' && m.state.phase === 'postRoll');
    if (settled.type !== 'state') throw new Error('Expected resolved auction');
    expect(settled.state.properties[1]?.ownerId).toBe(bidderId);

    refreshed.send({ type: 'endTurn' });
    const lateTurn = await late.waitFor(
      (m) => m.type === 'state' && m.state.turnOrder[m.state.currentTurnIndex] === newcomer.id,
    );
    expect(lateTurn).toMatchObject({ state: { phase: 'preRoll' } });
    late.send({ type: 'rollDice' });
    const roll = await late.waitFor((m) => m.type === 'state' && m.state.lastDice !== null);
    expect(roll).toMatchObject({
      type: 'state',
      state: { lastDice: { total: expect.any(Number) } },
    });
  });

  it('adds an AI Chef Bot in lobby and bot automatically takes turns after start', async () => {
    activeServer = await createShawarmolyServer({ port: 0, botDelayMs: 50 });
    const host = await connectTestClient(activeServer.port);

    host.send({ type: 'createRoom', playerName: 'Human Host', piece: 'chef-hat' });
    const joined = await host.waitFor((m) => m.type === 'joined');
    expect(joined.type).toBe('joined');

    host.send({ type: 'addBot', name: 'Chef Bot' });
    const withBot = await host.waitFor(
      (m) => m.type === 'state' && m.state.players.some((p) => p.isBot),
    );
    if (withBot.type !== 'state') throw new Error('Expected state');
    const botId = withBot.state.players.find((p) => p.isBot)!.id;

    host.send({ type: 'startGame' });
    const started = await host.waitFor((m) => m.type === 'state' && m.state.status === 'playing');
    if (started.type !== 'state') throw new Error('Expected state');

    // If human goes first, choose boon, roll & finish human turn so bot runs automatically
    const firstTurnId = started.state.turnOrder[started.state.currentTurnIndex]!;
    if (firstTurnId !== botId) {
      if (started.state.phase === 'choosingBoon' && started.state.pendingBoon) {
        host.send({ type: 'chooseBoon', boonId: started.state.pendingBoon.choices[0]!.id });
        await host.waitFor((m) => m.type === 'state' && m.state.phase === 'preRoll');
      }
      host.send({ type: 'rollDice' });
      const rolled = await host.waitFor(
        (m) => m.type === 'state' && m.state.lastDice !== null && m.state.phase !== 'preRoll',
      );
      if (rolled.type === 'state' && rolled.state.phase === 'awaitingBuyDecision') {
        host.send({ type: 'buyProperty' });
        await host.waitFor((m) => m.type === 'state' && m.state.phase === 'postRoll');
      }
      let safety = 0;
      while (safety++ < 4) {
        host.send({ type: 'endTurn' });
        const next = await host.waitFor((m) => m.type === 'state');
        if (next.type === 'state' && next.state.turnOrder[next.state.currentTurnIndex] === botId) {
          break;
        }
        if (next.type === 'state' && next.state.phase === 'preRoll') {
          host.send({ type: 'rollDice' });
          const r2 = await host.waitFor((m) => m.type === 'state' && m.state.phase !== 'preRoll');
          if (r2.type === 'state' && r2.state.phase === 'awaitingBuyDecision') {
            host.send({ type: 'buyProperty' });
            await host.waitFor((m) => m.type === 'state' && m.state.phase === 'postRoll');
          }
        }
      }
    }

    const botActed = await host.waitFor(
      (m) =>
        m.type === 'state' &&
        (m.state.turnNumber > 1 ||
          (m.events?.some((e) => e.playerId === botId && e.type === 'diceRolled') ?? false)),
      6000,
    );
    expect(botActed.type).toBe('state');
  });

  it('serves static files (html, js, css, SPA fallback, 403 traversal, 500 bad URI, 404 missing dist) and handles WS errors & heartbeat', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shawarmoly-dist-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'index.html'), '<html><body>Shawarmoly</body></html>');
      fs.writeFileSync(path.join(tmpDir, 'app.js'), 'console.log("ok");');
      fs.writeFileSync(path.join(tmpDir, 'style.css'), 'body { color: red; }');

      activeServer = await createShawarmolyServer({
        port: 0,
        distDir: tmpDir,
        botDelayMs: 30,
        heartbeatMs: 25,
        emptyRoomGraceMs: 25,
      });
      const port = activeServer.port;
      const base = `http://127.0.0.1:${port}`;

      // Static files & SPA fallback
      const rootRes = await fetch(`${base}/`);
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get('content-type')).toContain('text/html');
      expect(await rootRes.text()).toContain('Shawarmoly');

      const jsRes = await fetch(`${base}/app.js`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get('content-type')).toContain('application/javascript');

      const cssRes = await fetch(`${base}/style.css`);
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get('content-type')).toContain('text/css');

      const spaRes = await fetch(`${base}/room/ABCD`);
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain('Shawarmoly');

      // Local /api/action & unknown /api/ endpoint
      const apiAct = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { type: 'createRoom', playerName: 'LocalApi' } }),
      });
      expect(apiAct.status).toBe(200);

      const apiUnknown = await fetch(`${base}/api/does-not-exist`);
      expect(apiUnknown.status).toBe(404);

      // Raw TCP path traversal -> 403 Forbidden & malformed URI -> 500 catch
      const sendRawHttp = (reqPath: string) =>
        new Promise<string>((resolve, reject) => {
          const sock = net.connect(port, '127.0.0.1', () => {
            sock.write(`GET ${reqPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
          });
          let out = '';
          sock.on('data', (chunk) => {
            out += chunk.toString('utf8');
          });
          sock.on('end', () => resolve(out));
          sock.on('error', reject);
        });

      const traversalResp = await sendRawHttp('/../secret.txt');
      expect(traversalResp).toContain('403');

      const badUriResp = await sendRawHttp('/%E0%A4%A');
      expect(badUriResp).toContain('500');

      // WS invalid JSON, malformed payload, ping/pong, and dead socket heartbeat termination
      const aliveClient = await connectTestClient(port);
      aliveClient.ws.send('{bad-json');
      const errJson = await aliveClient.waitFor((m) => m.type === 'error');
      expect(errJson.type === 'error' && errJson.message).toContain('Invalid JSON');

      aliveClient.ws.send(JSON.stringify({ nope: true }));
      const errMalformed = await aliveClient.waitFor((m) => m.type === 'error');
      expect(errMalformed.type === 'error' && errMalformed.message).toContain('Malformed');

      aliveClient.send({ type: 'ping' });
      const pong = await aliveClient.waitFor((m) => m.type === 'pong');
      expect(pong.type).toBe('pong');

      // Raw TCP WebSocket client that ignores ping frames -> terminated by heartbeat
      const openRawWs = () =>
        new Promise<net.Socket>((resolve, reject) => {
          const sock = net.connect(port, '127.0.0.1', () => {
            sock.write(
              `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
            );
          });
          sock.once('data', (buf) => {
            if (buf.toString('utf8').includes('101')) {
              resolve(sock);
            } else {
              reject(new Error('Expected 101 Switching Protocols'));
            }
          });
          sock.once('error', reject);
        });

      const deadRaw = await openRawWs();
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 1000);
        deadRaw.once('close', () => {
          clearTimeout(t);
          resolve();
        });
      });

      // Trigger ws 'error' listener on a connected server WebSocket
      const errClient = await connectTestClient(port);
      errClient.send({ type: 'ping' });
      await errClient.waitFor((m) => m.type === 'pong');
      for (const srvWs of activeServer.wss.clients) {
        if (srvWs.readyState === srvWs.OPEN) {
          srvWs.emit('error', new Error('Simulated socket error'));
          break;
        }
      }

      // Close server while aliveClient is still connected (exercises wss.clients termination loop)
      await activeServer.close();
      activeServer = null;

      // Missing index.html -> 404 Not Found
      fs.unlinkSync(path.join(tmpDir, 'index.html'));
      activeServer = await createShawarmolyServer({ port: 0, distDir: tmpDir });
      const missingFallback = await fetch(`http://127.0.0.1:${activeServer.port}/missing`);
      expect(missingFallback.status).toBe(404);
      await activeServer.close();
      activeServer = null;

      // Non-existent distDir -> 404 Not Found
      activeServer = await createShawarmolyServer({
        port: 0,
        distDir: path.join(tmpDir, 'does-not-exist'),
      });
      const noDist = await fetch(`http://127.0.0.1:${activeServer.port}/`);
      expect(noDist.status).toBe(404);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exercises ALL RoomManager branches: lobby actions, leave/host-migration, timers, bot debt/trade, and cleanup', async () => {
    const rm = new RoomManager({ botDelayMs: 20, emptyRoomGraceMs: 25, auctionDurationMs: 25 });

    const makeFakeWs = () => {
      const sent: ServerMessage[] = [];
      const ws = {
        readyState: 1,
        OPEN: 1,
        send: (data: string) => {
          sent.push(JSON.parse(data) as ServerMessage);
        },
      } as unknown as import('ws').WebSocket;
      return { ws, sent, lastErr: () => [...sent].reverse().find((m) => m.type === 'error') };
    };

    const c1 = makeFakeWs();
    const c2 = makeFakeWs();
    const c3 = makeFakeWs();

    // Not in room error
    rm.handleMessage(c1.ws, { type: 'setReady', ready: true });
    expect(c1.lastErr()).toBeDefined();

    // Create & join validations
    rm.handleMessage(c1.ws, { type: 'createRoom', playerName: '  ' });
    expect(c1.lastErr()).toBeDefined();
    rm.handleMessage(c1.ws, { type: 'joinRoom', roomCode: '', playerName: 'A' });
    expect(c1.lastErr()).toBeDefined();
    rm.handleMessage(c1.ws, { type: 'joinRoom', roomCode: 'NOPE', playerName: 'A' });
    expect(c1.lastErr()).toMatchObject({ code: 'ROOM_EXPIRED' });

    // Create room 1 & room 2 to test detachSocketFromCurrentRoom when creating/joining another room
    rm.handleMessage(c1.ws, { type: 'createRoom', playerName: 'Temp' });
    const tempCode = (
      c1.sent.find((m) => m.type === 'joined') as Extract<ServerMessage, { type: 'joined' }>
    ).roomCode;
    rm.handleMessage(c1.ws, { type: 'createRoom', playerName: 'Host', piece: 'chef-hat' });
    expect(rm.getRoomState(tempCode)).toBeUndefined();
    const joined1 = [...c1.sent].reverse().find((m) => m.type === 'joined') as Extract<
      ServerMessage,
      { type: 'joined' }
    >;
    const code = joined1.roomCode;
    expect(rm.getRoomState(code)?.hostId).toBe(joined1.playerId);

    // Join with empty name
    rm.handleMessage(c2.ws, { type: 'joinRoom', roomCode: code, playerName: '' });
    expect(c2.lastErr()).toBeDefined();

    // Join room 2, then join room 1 from room 2 + reconnect replacing old socket
    rm.handleMessage(c2.ws, { type: 'createRoom', playerName: 'P2Temp' });
    rm.handleMessage(c2.ws, {
      type: 'joinRoom',
      roomCode: code,
      playerName: 'Guest',
      piece: 'pita-wrap',
    });
    const joined2 = [...c2.sent].reverse().find((m) => m.type === 'joined') as Extract<
      ServerMessage,
      { type: 'joined' }
    >;

    // Reconnect from another room (c3 joins another room first, then reconnects with p2's token)
    rm.handleMessage(c3.ws, { type: 'createRoom', playerName: 'Other' });
    rm.handleMessage(c3.ws, {
      type: 'joinRoom',
      roomCode: code,
      playerName: 'Guest',
      reconnectToken: joined2.reconnectToken,
    });
    expect(rm.getRoomState(code)?.players.find((p) => p.id === joined2.playerId)?.connected).toBe(
      true,
    );

    // Lobby actions on c1 & c3
    rm.handleMessage(c3.ws, { type: 'selectPiece', piece: 'bad' as 'chef-hat' });
    rm.handleMessage(c3.ws, { type: 'selectPiece', piece: 'chef-hat' });
    rm.handleMessage(c3.ws, { type: 'selectPiece', piece: 'golden-tongs' });
    rm.handleMessage(c3.ws, { type: 'setReady', ready: true });

    rm.handleMessage(c3.ws, { type: 'updateSettings', settings: { startingCash: 1600 } });
    rm.handleMessage(c1.ws, {
      type: 'updateSettings',
      settings: {
        startingCash: 1600,
        freeParkingPot: false,
        doubleGoBonus: true,
        roguelikeMode: true,
        minigamesEnabled: true,
      },
    });

    rm.handleMessage(c3.ws, { type: 'addBot' });
    rm.handleMessage(c1.ws, { type: 'addBot', name: 'Bot 1' });
    const botId = rm.getRoomState(code)!.players.find((p) => p.isBot)!.id;
    rm.handleMessage(c3.ws, { type: 'removeBot', botId });
    rm.handleMessage(c1.ws, { type: 'removeBot', botId: 'missing' });
    rm.handleMessage(c1.ws, { type: 'removeBot', botId });

    // Host leaves lobby -> migrates host to p2; p2 re-joins via c1 and leaves
    rm.handleMessage(c1.ws, { type: 'leaveRoom' });
    expect(rm.getRoomState(code)?.hostId).toBe(joined2.playerId);

    // Re-add c1 as guest and fill with bots to test room full on joinRoom & addBot
    rm.handleMessage(c1.ws, { type: 'joinRoom', roomCode: code, playerName: 'Host2' });
    for (let i = 0; i < 6; i++) {
      rm.handleMessage(c3.ws, { type: 'addBot' });
    }
    rm.handleMessage(c3.ws, { type: 'addBot' }); // full
    const extra = makeFakeWs();
    rm.handleMessage(extra.ws, { type: 'joinRoom', roomCode: code, playerName: '9th' });
    expect(extra.lastErr()).toBeDefined();

    // Remove bots down to 1 bot + 2 humans, then start game
    for (const p of [...rm.getRoomState(code)!.players]) {
      if (p.isBot) rm.handleMessage(c3.ws, { type: 'removeBot', botId: p.id });
    }
    rm.handleMessage(c3.ws, { type: 'addBot', name: 'DebtBot' });
    rm.handleMessage(c3.ws, { type: 'startGame' });

    // Lobby-only messages during playing -> error; unsupported -> error
    rm.handleMessage(c3.ws, { type: 'selectPiece', piece: 'chef-hat' });
    rm.handleMessage(c3.ws, { type: 'setReady', ready: false });
    rm.handleMessage(c3.ws, { type: 'updateSettings', settings: {} });
    rm.handleMessage(c3.ws, { type: 'addBot' });
    rm.handleMessage(c3.ws, { type: 'removeBot', botId: 'x' });
    rm.handleMessage(c3.ws, { type: 'badAction' } as unknown as ClientMessage);

    // Exercise all engine actions through RoomManager
    for (const msg of [
      { type: 'rollDice' },
      { type: 'buyProperty' },
      { type: 'placeBid', amount: 10 },
      { type: 'passAuction' },
      { type: 'buildUpgrade', tileIndex: 1 },
      { type: 'sellUpgrade', tileIndex: 1 },
      { type: 'mortgageProperty', tileIndex: 1 },
      { type: 'unmortgageProperty', tileIndex: 1 },
      { type: 'payBail' },
      { type: 'useJailCard' },
      {
        type: 'proposeTrade',
        offer: {
          toPlayerId: joined2.playerId,
          offeredCash: 0,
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
      rm.handleMessage(c1.ws, msg);
      rm.handleMessage(c3.ws, msg);
    }

    // Test auctionTimer automatic expiry via declineProperty in a human-only room (no bot extending auction)
    const a1 = makeFakeWs();
    const a2 = makeFakeWs();
    rm.handleMessage(a1.ws, { type: 'createRoom', playerName: 'Auc1' });
    const aCode = (
      a1.sent.find((m) => m.type === 'joined') as Extract<ServerMessage, { type: 'joined' }>
    ).roomCode;
    rm.handleMessage(a2.ws, { type: 'joinRoom', roomCode: aCode, playerName: 'Auc2' });
    rm.handleMessage(a1.ws, { type: 'startGame' });
    const aState = rm.getRoomState(aCode)!;
    aState.phase = 'awaitingBuyDecision';
    aState.pendingTileIndex = 1;
    const aCur = aState.turnOrder[aState.currentTurnIndex]!;
    const aWs = aCur === aState.players[0]!.id ? a1.ws : a2.ws;
    rm.handleMessage(aWs, { type: 'declineProperty' });
    expect(rm.getRoomState(aCode)?.phase).toBe('auction');
    await new Promise((r) => setTimeout(r, 70));
    expect(rm.getRoomState(aCode)?.phase).toBe('postRoll');

    // Test bot activeTrade, debt & cleanupTimer in RoomManager
    const stTrade = rm.getRoomState(code)!;
    stTrade.activeTrade = null;
    const tradeBot = stTrade.players.find((p) => p.isBot)!;
    rm.handleMessage(c3.ws, {
      type: 'proposeTrade',
      offer: {
        toPlayerId: tradeBot.id,
        offeredCash: 500,
        requestedCash: 0,
        offeredProperties: [],
        requestedProperties: [],
        offeredJailCards: 0,
        requestedJailCards: 0,
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(rm.getRoomState(code)?.activeTrade).toBeNull();

    const st2 = rm.getRoomState(code)!;
    const activeBot = st2.players.find((p) => p.isBot)!;
    st2.phase = 'debt';
    st2.debt = {
      playerId: activeBot.id,
      amountOwed: 5000,
      creditorId: joined2.playerId,
      reason: 'Rent',
    };
    rm.handleMessage(c1.ws, {
      type: 'joinRoom',
      roomCode: code,
      playerName: 'Host2',
      reconnectToken: rm.getRoomState(code)
        ? (
            c1.sent.filter((m) => m.type === 'joined').pop() as Extract<
              ServerMessage,
              { type: 'joined' }
            >
          ).reconnectToken
        : '',
    }); // triggers scheduleTimers -> findNextActingBot debt branch -> bot declares bankruptcy
    await new Promise((r) => setTimeout(r, 50));
    expect(rm.getRoomState(code)?.players.find((p) => p.id === activeBot.id)?.bankrupt).toBe(true);

    rm.handleMessage(c3.ws, { type: 'leaveRoom' }); // sets p2 disconnected & schedules cleanup
    rm.handleDisconnect(c1.ws); // both humans disconnected -> cleanupTimer runs after 25ms
    await new Promise((r) => setTimeout(r, 60));
    expect(rm.getRoomState(code)).toBeUndefined();

    // Test finished room immediate cleanup when last human disconnects
    const f1 = makeFakeWs();
    const f2 = makeFakeWs();
    rm.handleMessage(f1.ws, { type: 'createRoom', playerName: 'F1' });
    const fCode = (
      f1.sent.find((m) => m.type === 'joined') as Extract<ServerMessage, { type: 'joined' }>
    ).roomCode;
    rm.handleMessage(f2.ws, { type: 'joinRoom', roomCode: fCode, playerName: 'F2' });
    rm.handleMessage(f1.ws, { type: 'startGame' });
    const fState = rm.getRoomState(fCode)!;
    const curId = fState.turnOrder[fState.currentTurnIndex]!;
    const curWs = curId === fState.players[0]!.id ? f1.ws : f2.ws;
    rm.handleMessage(curWs, { type: 'declareBankruptcy' });
    expect(rm.getRoomState(fCode)?.status).toBe('finished');
    const finishedGuest = f2.sent.find((m) => m.type === 'joined');
    if (!finishedGuest) throw new Error('Expected finished room guest');
    rm.handleMessage(extra.ws, { type: 'joinRoom', roomCode: fCode, playerName: 'Too late' });
    expect(extra.lastErr()).toMatchObject({ message: 'Game has already finished' });
    rm.handleMessage(extra.ws, {
      type: 'joinRoom',
      roomCode: fCode,
      playerName: 'F2',
      reconnectToken: finishedGuest.reconnectToken,
    });
    expect(extra.sent.at(-2)).toMatchObject({
      type: 'joined',
      playerId: finishedGuest.playerId,
      reconnectToken: finishedGuest.reconnectToken,
      state: { status: 'finished', winnerId: rm.getRoomState(fCode)?.winnerId },
    });
    expect(rm.getRoomState(fCode)?.players).toHaveLength(2);
    rm.handleDisconnect(f1.ws);
    rm.handleDisconnect(extra.ws);
    expect(rm.getRoomState(fCode)).toBeUndefined();

    // Dispose ignores subsequent messages
    rm.dispose();
    rm.handleMessage(f1.ws, { type: 'ping' });
  });
});

describe('Shawarmoly Serverless HTTP API (Vercel Mode)', () => {
  it('supports health, 8-player create/join/reject-9th, game actions, unchanged state polling, and lazy bot turns', async () => {
    const port = await startApiTestServer(25);
    const baseUrl = `http://127.0.0.1:${port}`;

    const postAction = async (payload: {
      roomCode?: string;
      playerId?: string;
      reconnectToken?: string;
      message: ClientMessage;
    }) => {
      const res = await fetch(`${baseUrl}/api/action`, {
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
          version?: number;
          state?: GameState;
          events?: GameEvent[];
        },
      };
    };

    // 1. Health check reports mode=vercel and transport=http
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; mode: string; transport: string };
    expect(health.ok).toBe(true);
    expect(health.mode).toBe('vercel');
    expect(health.transport).toBe('http');

    // 2. Host creates room
    const created = await postAction({
      message: { type: 'createRoom', playerName: 'Host Chef', piece: 'chef-hat' },
    });
    expect(created.status).toBe(200);
    expect(created.data.ok).toBe(true);
    const roomCode = created.data.joined!.roomCode;

    const creds: Array<{ playerId: string; reconnectToken: string }> = [
      {
        playerId: created.data.joined!.playerId,
        reconnectToken: created.data.joined!.reconnectToken,
      },
    ];

    // 3. Join 7 more players (total 8)
    for (let i = 1; i < 8; i++) {
      const joined = await postAction({
        message: {
          type: 'joinRoom',
          roomCode,
          playerName: `Chef ${i + 1}`,
          piece: PIECE_CATALOG[i]!.id,
        },
      });
      expect(joined.status).toBe(200);
      expect(joined.data.ok).toBe(true);
      creds.push({
        playerId: joined.data.joined!.playerId,
        reconnectToken: joined.data.joined!.reconnectToken,
      });
    }

    // 4. 9th player rejected
    const ninth = await postAction({
      message: { type: 'joinRoom', roomCode, playerName: 'Extra Chef' },
    });
    expect(ninth.status).toBe(400);
    expect(ninth.data.ok).toBe(false);

    // 5. Start game & poll unchanged
    const started = await postAction({
      roomCode,
      ...creds[0]!,
      message: { type: 'startGame' },
    });
    expect(started.status).toBe(200);
    const startVersion = started.data.version!;
    let state = started.data.state!;
    expect(state.status).toBe('playing');

    const pollUnchanged = await fetch(
      `${baseUrl}/api/state?roomCode=${roomCode}&since=${startVersion}&playerId=${creds[0]!.playerId}`,
    );
    const unchangedBody = (await pollUnchanged.json()) as {
      ok: boolean;
      unchanged: boolean;
      version: number;
    };
    expect(unchangedBody.ok).toBe(true);
    expect(unchangedBody.unchanged).toBe(true);
    expect(unchangedBody.version).toBe(startVersion);

    const fullResume = await postAction({
      message: {
        type: 'joinRoom',
        roomCode,
        playerName: 'Host Chef',
        reconnectToken: creds[0]!.reconnectToken,
      },
    });
    expect(fullResume.status).toBe(200);
    expect(fullResume.data.joined).toEqual({ roomCode, ...creds[0] });
    expect(fullResume.data.state).toEqual(state);

    // 6. Active player chooses boon (with rerollBoons), rolls dice, buys/declines, and uses Fated Dash
    const activeId = state.turnOrder[state.currentTurnIndex]!;
    const activeCred = creds.find((c) => c.playerId === activeId)!;
    if (state.phase === 'choosingBoon' && state.pendingBoon) {
      const rerolled = await postAction({
        roomCode,
        ...activeCred,
        message: { type: 'rerollBoons' },
      });
      expect(rerolled.status).toBe(200);
      const chosen = await postAction({
        roomCode,
        ...activeCred,
        message: { type: 'chooseBoon', boonId: rerolled.data.state!.pendingBoon!.choices[0]!.id },
      });
      expect(chosen.status).toBe(200);
      expect(chosen.data.state!.phase).toBe('preRoll');
    }

    const rolled = await postAction({
      roomCode,
      ...activeCred,
      message: { type: 'rollDice' },
    });
    expect(rolled.status).toBe(200);
    state = rolled.data.state!;
    if (state.phase === 'awaitingBuyDecision') {
      const bought = await postAction({
        roomCode,
        ...activeCred,
        message: { type: 'buyProperty' },
      });
      expect(bought.status).toBe(200);
      expect(bought.data.state!.phase).toBe('postRoll');
      state = bought.data.state!;
    }
    if (
      (state.players.find((p) => p.id === activeId)?.rerollTokens ?? 0) > 0 &&
      state.phase === 'postRoll'
    ) {
      const dashed = await postAction({
        roomCode,
        ...activeCred,
        message: { type: 'rerollDice' },
      });
      expect(dashed.status).toBe(200);
    }

    // 7. Lazy bot ticker via GET /api/state
    const botRoomCreated = await postAction({
      message: { type: 'createRoom', playerName: 'Solo Human', piece: 'chef-hat' },
    });
    const botRoomCode = botRoomCreated.data.joined!.roomCode;
    const humanCred = {
      playerId: botRoomCreated.data.joined!.playerId,
      reconnectToken: botRoomCreated.data.joined!.reconnectToken,
    };

    const botAdded = await postAction({
      roomCode: botRoomCode,
      ...humanCred,
      message: { type: 'addBot', name: 'Lazy Bot' },
    });
    const botId = botAdded.data.state!.players.find((p) => p.isBot)!.id;

    const botStarted = await postAction({
      roomCode: botRoomCode,
      ...humanCred,
      message: { type: 'startGame' },
    });
    let botState = botStarted.data.state!;
    let botVersion = botStarted.data.version!;

    // Advance human turns if human goes first
    let guard = 0;
    while (botState.turnOrder[botState.currentTurnIndex] !== botId && guard++ < 5) {
      if (botState.phase === 'choosingBoon' && botState.pendingBoon) {
        const c = await postAction({
          roomCode: botRoomCode,
          ...humanCred,
          message: { type: 'chooseBoon', boonId: botState.pendingBoon.choices[0]!.id },
        });
        botState = c.data.state!;
        botVersion = c.data.version!;
      }
      if (botState.phase === 'preRoll') {
        const r = await postAction({
          roomCode: botRoomCode,
          ...humanCred,
          message: { type: 'rollDice' },
        });
        botState = r.data.state!;
        botVersion = r.data.version!;
      }
      if (botState.phase === 'awaitingBuyDecision') {
        const b = await postAction({
          roomCode: botRoomCode,
          ...humanCred,
          message: { type: 'buyProperty' },
        });
        botState = b.data.state!;
        botVersion = b.data.version!;
      }
      if (botState.phase === 'postRoll') {
        const e = await postAction({
          roomCode: botRoomCode,
          ...humanCred,
          message: { type: 'endTurn' },
        });
        botState = e.data.state!;
        botVersion = e.data.version!;
      }
    }

    expect(botState.turnOrder[botState.currentTurnIndex]).toBe(botId);

    // Wait past botDelayMs (25ms) then poll GET /api/state to trigger lazy bot action
    await new Promise((r) => setTimeout(r, 40));
    const pollBot = await fetch(
      `${baseUrl}/api/state?roomCode=${botRoomCode}&since=${botVersion}&playerId=${humanCred.playerId}`,
    );
    const pollBotBody = (await pollBot.json()) as {
      ok: boolean;
      unchanged: boolean;
      version: number;
      state?: GameState;
      events?: GameEvent[];
    };
    expect(pollBotBody.ok).toBe(true);
    expect(pollBotBody.unchanged).toBe(false);
    expect(pollBotBody.version).toBeGreaterThan(botVersion);
    expect(pollBotBody.state).toBeDefined();
  });
});

function makeFakeWs() {
  const sent: ServerMessage[] = [];
  const ws = {
    readyState: 1,
    OPEN: 1,
    send: (data: string) => {
      sent.push(JSON.parse(data) as ServerMessage);
    },
  } as unknown as ServerWebSocket;
  return {
    ws,
    sent,
    lastErr: () => [...sent].reverse().find((m) => m.type === 'error'),
    joined: () =>
      [...sent].reverse().find((m) => m.type === 'joined') as Extract<
        ServerMessage,
        { type: 'joined' }
      >,
  };
}

function makeMinigame(challengerId: string, opponentId: string, endsAt: number): MinigameState {
  return {
    id: 'mg-test-1',
    gameId: 'spit-carve',
    tileIndex: 3,
    challengerId,
    opponentId,
    stake: 100,
    seed: 7,
    startedAt: Date.now(),
    endsAt,
    scores: {},
    movement: { steps: 0, diceTotal: 3, lapsBefore: 0, collectGo: true, stealOnPass: true },
  };
}

describe('WebSocket match closing deadline', () => {
  const matchLengthMs = 60 * 60 * 1000;
  const startRoom = (rm: RoomManager, addBot = false) => {
    const host = makeFakeWs();
    const guest = makeFakeWs();
    rm.handleMessage(host.ws, {
      type: 'createRoom',
      playerName: 'Host',
      settings: { roguelikeMode: false },
    });
    const { roomCode } = host.joined();
    rm.handleMessage(guest.ws, { type: 'joinRoom', roomCode, playerName: 'Guest' });
    if (addBot) rm.handleMessage(host.ws, { type: 'addBot' });
    rm.handleMessage(host.ws, { type: 'startGame' });
    const state = rm.getRoomState(roomCode)!;
    return { host, guest, roomCode, state, deadline: state.matchEndsAt! };
  };
  const winEvents = (messages: ServerMessage[]) =>
    messages.flatMap((msg) =>
      msg.type === 'state' ? (msg.events?.filter((e) => e.type === 'gameWon') ?? []) : [],
    );

  it('closes a stalled room on its original timer, only once', () => {
    const rm = new RoomManager();
    let now = Date.now();
    const clock = spyOn(Date, 'now').mockImplementation(() => now);
    const timers = spyOn(globalThis, 'setTimeout');
    try {
      const { host, guest, roomCode, deadline } = startRoom(rm);
      expect(deadline).toBe(now + matchLengthMs);
      const resume = {
        type: 'joinRoom',
        roomCode,
        playerName: 'Guest',
        reconnectToken: guest.joined().reconnectToken,
      } as const;
      now = deadline - 100;
      rm.handleMessage(guest.ws, resume);
      expect(timers.mock.calls.map(([, delay]) => delay)).toEqual([matchLengthMs]);

      // Run the elapsed timer with the wall clock still just before closing.
      now = deadline - 1;
      clearTimeout(timers.mock.results[0]!.value as ReturnType<typeof setTimeout>);
      timers.mock.calls[0]![0]();
      expect(rm.getRoomState(roomCode)?.status).toBe('playing');
      expect(timers.mock.calls.map(([, delay]) => delay)).toEqual([matchLengthMs, 1]);

      // No player messages arrive before the timer closes the match.
      now = deadline;
      clearTimeout(timers.mock.results[1]!.value as ReturnType<typeof setTimeout>);
      timers.mock.calls[1]![0]();
      const finished = rm.getRoomState(roomCode)!;
      expect(finished.status).toBe('finished');
      expect(finished.finishReason).toBe('deadline');
      expect(winEvents(host.sent)).toHaveLength(1);
      rm.handleMessage(guest.ws, resume);
      expect(guest.joined().state).toEqual(finished);
      expect(winEvents(host.sent)).toHaveLength(1);
      expect(timers.mock.calls).toHaveLength(2);
    } finally {
      rm.dispose();
      timers.mockRestore();
      clock.mockRestore();
    }
  });

  it.each(['move', 'fresh join', 'saved join', 'auction', 'minigame', 'bot'] as const)(
    'closes before a pending %s can continue gameplay',
    (entry) => {
      const rm = new RoomManager();
      let now = Date.now();
      const clock = spyOn(Date, 'now').mockImplementation(() => now);
      const timers = spyOn(globalThis, 'setTimeout');
      try {
        const { host, guest, roomCode, state, deadline } = startRoom(rm, entry === 'bot');
        const visitor = makeFakeWs();
        const guestSeat = guest.joined();
        const join = { type: 'joinRoom', roomCode, playerName: 'Guest' } as const;
        const activeSocket =
          state.turnOrder[state.currentTurnIndex] === host.joined().playerId ? host.ws : guest.ws;

        if (entry === 'auction' || entry === 'minigame' || entry === 'bot') {
          if (entry === 'auction') {
            state.phase = 'auction';
            state.pendingTileIndex = 1;
            state.auction = {
              tileIndex: 1,
              highestBid: 50,
              highestBidderId: guestSeat.playerId,
              passedPlayerIds: [],
              endsAt: deadline - 1,
            };
          } else if (entry === 'minigame') {
            state.phase = 'minigame';
            state.minigame = makeMinigame(host.joined().playerId, guestSeat.playerId, now - 60_000);
          } else {
            const bot = state.players.find((player) => player.isBot)!;
            state.currentTurnIndex = state.turnOrder.indexOf(bot.id);
          }
          rm.handleMessage(guest.ws, { ...join, reconnectToken: guestSeat.reconnectToken });
          const index = timers.mock.calls.length - 1;
          expect(timers.mock.calls[index]![1]).not.toBe(matchLengthMs);
          now = deadline;
          clearTimeout(timers.mock.results[index]!.value as ReturnType<typeof setTimeout>);
          timers.mock.calls[index]![0]();
        } else {
          now = deadline;
          if (entry === 'move') {
            rm.handleMessage(activeSocket, { type: 'rollDice' });
          } else if (entry === 'fresh join') {
            rm.handleMessage(visitor.ws, join);
            expect(visitor.lastErr()).toMatchObject({ message: 'Game has already finished' });
          } else {
            rm.handleMessage(visitor.ws, { ...join, reconnectToken: 'invalid' });
            expect(visitor.lastErr()).toMatchObject({ code: 'SESSION_EXPIRED' });
            expect(rm.getRoomState(roomCode)?.status).toBe('playing');
            rm.handleMessage(visitor.ws, { ...join, reconnectToken: guestSeat.reconnectToken });
            expect(visitor.joined()).toMatchObject({
              playerId: guestSeat.playerId,
              state: { status: 'finished' },
            });
          }
        }
        const finished = rm.getRoomState(roomCode)!;
        expect(finished.finishReason).toBe('deadline');
        expect(finished.players).toHaveLength(state.players.length);
        expect(finished.properties[1]?.ownerId).toBeNull();
        expect(finished.lastMinigameResult).toBeNull();
        expect(finished.lastDice).toBeNull();
        expect(winEvents(host.sent)).toHaveLength(1);
      } finally {
        rm.dispose();
        timers.mockRestore();
        clock.mockRestore();
      }
    },
  );

  it.each(['early bankruptcy', 'empty-room cleanup', 'manager disposal'] as const)(
    'cancels the deadline timer on %s',
    (entry) => {
      const rm = new RoomManager({ emptyRoomGraceMs: 50 });
      const clock = spyOn(Date, 'now').mockReturnValue(Date.now());
      const timers = spyOn(globalThis, 'setTimeout');
      const cancel = spyOn(globalThis, 'clearTimeout');
      try {
        const { host, guest, roomCode, state } = startRoom(rm);
        const deadlineTimer = timers.mock.results[0]!.value;
        expect(timers.mock.calls[0]![1]).toBe(matchLengthMs);
        if (entry === 'early bankruptcy') {
          const activeSocket =
            state.turnOrder[state.currentTurnIndex] === host.joined().playerId ? host.ws : guest.ws;
          rm.handleMessage(activeSocket, { type: 'declareBankruptcy' });
          expect(rm.getRoomState(roomCode)?.status).toBe('finished');
          expect(winEvents(host.sent)).toHaveLength(1);
        } else if (entry === 'empty-room cleanup') {
          rm.handleDisconnect(host.ws);
          rm.handleDisconnect(guest.ws);
          expect(timers.mock.calls[1]![1]).toBe(50);
          clearTimeout(timers.mock.results[1]!.value as ReturnType<typeof setTimeout>);
          timers.mock.calls[1]![0]();
          expect(rm.getRoomState(roomCode)).toBeUndefined();
        } else {
          rm.dispose();
          expect(rm.getRoomState(roomCode)).toBeUndefined();
        }
        expect(cancel).toHaveBeenCalledWith(deadlineTimer);
        clock.mockReturnValue(state.matchEndsAt!);
        timers.mock.calls[0]![0]();
        expect(winEvents(host.sent)).toHaveLength(entry === 'early bankruptcy' ? 1 : 0);
      } finally {
        rm.dispose();
        cancel.mockRestore();
        timers.mockRestore();
        clock.mockRestore();
      }
    },
  );
});

describe('Shawarmoly Mini-Game Showdowns over WebSocket RoomManager', () => {
  it('toggles minigamesEnabled, accepts score submissions, and resolves timed-out human duels via timer', async () => {
    const rm = new RoomManager({ botDelayMs: 20, emptyRoomGraceMs: 500, auctionDurationMs: 25 });
    const c1 = makeFakeWs();
    const c2 = makeFakeWs();
    rm.handleMessage(c1.ws, {
      type: 'createRoom',
      playerName: 'Host',
      settings: { roguelikeMode: false },
    });
    const code = c1.joined().roomCode;
    const hostId = c1.joined().playerId;
    const hostToken = c1.joined().reconnectToken;
    expect(rm.getRoomState(code)!.settings.minigamesEnabled).toBe(true);
    rm.handleMessage(c2.ws, { type: 'joinRoom', roomCode: code, playerName: 'Guest' });
    const guestId = c2.joined().playerId;

    rm.handleMessage(c1.ws, { type: 'updateSettings', settings: { minigamesEnabled: false } });
    expect(rm.getRoomState(code)!.settings.minigamesEnabled).toBe(false);
    rm.handleMessage(c1.ws, { type: 'updateSettings', settings: { minigamesEnabled: true } });
    expect(rm.getRoomState(code)!.settings.minigamesEnabled).toBe(true);

    rm.handleMessage(c1.ws, { type: 'startGame' });
    let state = rm.getRoomState(code)!;
    expect(state.status).toBe('playing');

    // Score submission with no active mini-game -> error
    rm.handleMessage(c1.ws, { type: 'submitMinigameScore', minigameId: 'mg-test-1', score: 10 });
    expect(c1.lastErr()).toBeDefined();

    // Both human duelists submit -> finalizes immediately
    state.phase = 'minigame';
    state.minigame = makeMinigame(hostId, guestId, Date.now() + 60_000);
    rm.handleMessage(c1.ws, { type: 'submitMinigameScore', minigameId: 'wrong', score: 10 });
    expect(rm.getRoomState(code)!.phase).toBe('minigame');
    rm.handleMessage(c1.ws, { type: 'submitMinigameScore', minigameId: 'mg-test-1', score: 90 });
    expect(rm.getRoomState(code)!.minigame!.scores[hostId]).toBe(90);
    rm.handleMessage(c2.ws, { type: 'submitMinigameScore', minigameId: 'mg-test-1', score: 10 });
    state = rm.getRoomState(code)!;
    expect(state.phase).toBe('postRoll');
    expect(state.minigame).toBeNull();
    expect(state.lastMinigameResult?.winnerId).toBe(hostId);
    const lastState = [...c2.sent].reverse().find((m) => m.type === 'state') as Extract<
      ServerMessage,
      { type: 'state' }
    >;
    expect(lastState.events?.some((e) => e.type === 'minigameFinished')).toBe(true);

    // Timed-out duel: reconnect schedules the minigame timer, which resolves after the grace period
    state.phase = 'minigame';
    state.minigame = makeMinigame(hostId, guestId, Date.now() - 7000);
    rm.handleMessage(c1.ws, {
      type: 'joinRoom',
      roomCode: code,
      playerName: 'Host',
      reconnectToken: hostToken,
    });
    await new Promise((r) => setTimeout(r, 90));
    state = rm.getRoomState(code)!;
    expect(state.phase).toBe('postRoll');
    expect(state.minigame).toBeNull();
    expect(state.lastMinigameResult?.scores).toEqual({ [hostId]: 0, [guestId]: 0 });
    expect(state.lastMinigameResult?.winnerId).toBeNull();

    rm.dispose();
  });

  it('lets bots submit scores and resolves bot-vs-bot duels automatically', async () => {
    const rm = new RoomManager({ botDelayMs: 20, emptyRoomGraceMs: 500, auctionDurationMs: 25 });
    const c1 = makeFakeWs();
    rm.handleMessage(c1.ws, {
      type: 'createRoom',
      playerName: 'Host',
      settings: { roguelikeMode: false },
    });
    const code = c1.joined().roomCode;
    const hostId = c1.joined().playerId;
    const hostToken = c1.joined().reconnectToken;
    rm.handleMessage(c1.ws, { type: 'addBot', name: 'Bot One' });
    rm.handleMessage(c1.ws, { type: 'addBot', name: 'Bot Two' });
    rm.handleMessage(c1.ws, { type: 'startGame' });

    let state = rm.getRoomState(code)!;
    const [bot1, bot2] = state.players.filter((p) => p.isBot).map((p) => p.id) as [string, string];

    // Bot vs bot: bot timers resolve the duel on their own
    state.phase = 'minigame';
    state.minigame = makeMinigame(bot1, bot2, Date.now() + 60_000);
    rm.handleMessage(c1.ws, {
      type: 'joinRoom',
      roomCode: code,
      playerName: 'Host',
      reconnectToken: hostToken,
    });
    await new Promise((r) => setTimeout(r, 120));
    state = rm.getRoomState(code)!;
    expect(state.minigame).toBeNull();
    expect(state.lastMinigameResult).not.toBeNull();
    expect(state.lastMinigameResult?.challengerId).toBe(bot1);

    // Human vs bot: bot submits its score on its own, duel waits for the human
    state.phase = 'minigame';
    state.minigame = makeMinigame(hostId, bot1, Date.now() + 60_000);
    rm.handleMessage(c1.ws, {
      type: 'joinRoom',
      roomCode: code,
      playerName: 'Host',
      reconnectToken: hostToken,
    });
    await new Promise((r) => setTimeout(r, 120));
    state = rm.getRoomState(code)!;
    expect(state.phase).toBe('minigame');
    expect(state.minigame!.scores[bot1]).toBeDefined();
    expect(state.minigame!.scores[hostId]).toBeUndefined();

    // Spectator bot (not dueling) gets no action while a duel is running
    state.minigame = makeMinigame(hostId, bot1, Date.now() + 60_000);
    state.minigame.scores[bot1] = 5;
    rm.handleMessage(c1.ws, {
      type: 'joinRoom',
      roomCode: code,
      playerName: 'Host',
      reconnectToken: hostToken,
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(rm.getRoomState(code)!.phase).toBe('minigame');

    rm.handleMessage(c1.ws, { type: 'submitMinigameScore', minigameId: 'mg-test-1', score: 100 });
    state = rm.getRoomState(code)!;
    expect(state.phase).toBe('postRoll');
    expect(state.lastMinigameResult?.winnerId).toBe(hostId);

    rm.dispose();
  });
});
