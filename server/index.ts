import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type WebSocket, WebSocketServer } from 'ws';
import type { ClientMessage } from '../shared/types.js';
import { handleApiRequest } from './httpApi.js';
import { RoomManager } from './roomManager.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export interface ShawarmolyServerOptions {
  port?: number;
  distDir?: string;
  botDelayMs?: number;
  heartbeatMs?: number;
  emptyRoomGraceMs?: number;
}

export interface ShawarmolyServerHandle {
  server: http.Server;
  wss: WebSocketServer;
  port: number;
  roomManager: RoomManager;
  close: () => Promise<void>;
}

interface HeartbeatWebSocket extends WebSocket {
  isAlive?: boolean;
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function tryServeStatic(distDir: string, urlPath: string, res: http.ServerResponse): boolean {
  if (!fs.existsSync(distDir)) return false;

  const cleanPath = decodeURIComponent(urlPath.split('?')[0]);
  const relative = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  const resolvedDist = path.resolve(distDir);
  let targetPath = path.resolve(resolvedDist, relative);

  if (!targetPath.startsWith(resolvedDist)) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }

  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
    const fallback = path.join(resolvedDist, 'index.html');
    if (!fs.existsSync(fallback)) return false;
    targetPath = fallback;
  }

  const ext = path.extname(targetPath).toLowerCase();
  const mimeType = MIME_TYPES[ext] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mimeType });
  fs.createReadStream(targetPath).pipe(res);
  return true;
}

export async function createShawarmolyServer(
  options?: ShawarmolyServerOptions,
): Promise<ShawarmolyServerHandle> {
  const requestedPort = options?.port ?? (Number(process.env.PORT) || 3001);
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const distDir = options?.distDir ?? path.resolve(currentDir, '../dist');
  const roomManager = new RoomManager({
    botDelayMs: options?.botDelayMs,
    emptyRoomGraceMs: options?.emptyRoomGraceMs,
  });

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = req.url ?? '/';
      const pathname = url.split('?')[0];

      if (req.method === 'GET' && pathname === '/api/health') {
        const stats = roomManager.getStats();
        sendJson(res, 200, {
          ok: true,
          mode: 'local',
          transport: 'ws',
          rooms: stats.rooms,
          players: stats.players,
        });
        return;
      }

      if (pathname.startsWith('/api/')) {
        const handled = await handleApiRequest(req, res, {
          mode: 'local',
          botDelayMs: options?.botDelayMs,
        });
        if (handled) return;
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/') && pathname !== '/ws') {
        if (tryServeStatic(distDir, pathname, res)) {
          return;
        }
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    })().catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Internal Server Error',
        });
      }
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws' });

  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      const socket = client as HeartbeatWebSocket;
      if (socket.isAlive === false) {
        roomManager.handleDisconnect(socket);
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      if (socket.readyState === socket.OPEN) {
        socket.ping();
      }
    }
  }, options?.heartbeatMs ?? 30_000);

  wss.on('connection', (rawSocket: WebSocket) => {
    const ws = rawSocket as HeartbeatWebSocket;
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (rawData) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData.toString());
      } catch {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON payload' }));
        }
        return;
      }

      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof (parsed as { type?: unknown }).type !== 'string'
      ) {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'error', message: 'Malformed client message' }));
        }
        return;
      }

      roomManager.handleMessage(ws, parsed as ClientMessage);
    });

    ws.on('close', () => {
      roomManager.handleDisconnect(ws);
    });

    ws.on('error', () => {
      roomManager.handleDisconnect(ws);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : requestedPort;

  const close = async (): Promise<void> => {
    clearInterval(heartbeatInterval);
    roomManager.dispose();

    for (const client of wss.clients) {
      client.terminate();
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return {
    server,
    wss,
    port: boundPort,
    roomManager,
    close,
  };
}
