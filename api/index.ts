import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleApiRequest } from '../server/httpApi.js';

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const handled = await handleApiRequest(req, res, { mode: 'vercel' });
  if (!handled) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  }
}
