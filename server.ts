import compression from 'compression';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { decode, encode } from '@msgpack/msgpack';
import { WebSocketServer, WebSocket } from 'ws';
import { dispatchRpc, getUserFromToken } from './server/handlers.ts';
import { db } from './server/db.ts';
import type { RpcEvent, RpcRequest } from './shared/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.disable('x-powered-by');
app.use(compression());
app.use(express.json({ limit: '2mb' }));
app.use(express.raw({ type: 'application/msgpack', limit: '2mb' }));

interface ClientState {
  userId: string | null;
  meetingId: string | null;
}

// Track authenticated userId and active meeting room per WebSocket
const clients = new Map<WebSocket, ClientState>();

function isUserOnline(userId: string): boolean {
  for (const [ws, state] of clients.entries()) {
    if (state.userId === userId && ws.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

function broadcast(event: RpcEvent): void {
  if (clients.size === 0) return;
  const { targetUserIds, roomMeetingId, ...publicEvent } = event;
  const packed = encode(publicEvent);
  const targets = targetUserIds ? new Set(targetUserIds) : null;

  for (const [ws, state] of clients.entries()) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (roomMeetingId && state.meetingId !== roomMeetingId) continue;
    if (targets && (!state.userId || !targets.has(state.userId))) continue;
    ws.send(packed);
  }
}

function broadcastPresence(userId: string | null): void {
  if (!userId) return;
  broadcast({
    event: 'presence',
    payload: { userId, isOnline: isUserOnline(userId) },
  });
}

app.get('/api/health', (_req, res) => {
  const journalMode = String(db.pragma('journal_mode', { simple: true }));
  res.json({ ok: true, engine: 'sqlite', journalMode, wsClients: clients.size });
});

// Binary MessagePack HTTP fallback matching the exact WebSocket RPC contract
app.post('/api/rpc', (req, res) => {
  const contentType = req.headers['content-type'] || '';
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

  let rpcReq: RpcRequest;
  try {
    if (contentType.includes('application/msgpack') && Buffer.isBuffer(req.body)) {
      rpcReq = decode(req.body) as RpcRequest;
    } else {
      rpcReq = req.body as RpcRequest;
    }
  } catch {
    res.status(400).json({ id: 0, ok: false, error: 'Malformed RPC payload.' });
    return;
  }

  const response = dispatchRpc(
    {
      id: Number(rpcReq?.id) || 0,
      method: String(rpcReq?.method ?? ''),
      params: rpcReq?.params ?? {},
      token: bearerToken ?? rpcReq?.token ?? null,
    },
    broadcast,
    isUserOnline
  );

  if (req.headers.accept?.includes('application/msgpack')) {
    res.setHeader('Content-Type', 'application/msgpack');
    res.send(Buffer.from(encode(response)));
    return;
  }
  res.json(response);
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  clients.set(ws, { userId: null, meetingId: null });

  ws.on('message', (raw, isBinary) => {
    try {
      let rpcReq: RpcRequest;
      if (isBinary) {
        const buf = raw instanceof Buffer ? raw : Buffer.from(raw as ArrayBuffer);
        rpcReq = decode(buf) as RpcRequest;
      } else {
        rpcReq = JSON.parse(raw.toString()) as RpcRequest;
      }

      const state = clients.get(ws) ?? { userId: null, meetingId: null };

      if (rpcReq.method === 'auth.bind') {
        const prev = state.userId;
        const user = getUserFromToken(rpcReq.token, isUserOnline);
        state.userId = user?.id ?? null;
        clients.set(ws, state);
        if (prev !== state.userId) {
          broadcastPresence(prev);
          broadcastPresence(state.userId);
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(encode({ id: rpcReq.id, ok: true, data: { bound: Boolean(user) } }));
        }
        return;
      }

      if (rpcReq.token) {
        const user = getUserFromToken(rpcReq.token, isUserOnline);
        if (user && state.userId !== user.id) {
          state.userId = user.id;
          clients.set(ws, state);
          broadcastPresence(user.id);
        }
      }

      const response = dispatchRpc(rpcReq, broadcast, isUserOnline);

      // Update room membership tracking on join / leave / end / auth
      if (response.ok) {
        if (rpcReq.method === 'meetings.join') {
          const meetingId = String(rpcReq.params?.meetingId ?? '');
          state.meetingId = meetingId || null;
          clients.set(ws, state);
        } else if (rpcReq.method === 'meetings.leave' || rpcReq.method === 'meetings.end') {
          state.meetingId = null;
          clients.set(ws, state);
        } else if (
          rpcReq.method === 'auth.demo' ||
          rpcReq.method === 'auth.login' ||
          rpcReq.method === 'auth.register'
        ) {
          const data = response.data as { user?: { id?: string } } | undefined;
          if (data?.user?.id) {
            const prev = state.userId;
            state.userId = data.user.id;
            clients.set(ws, state);
            if (prev !== data.user.id) {
              broadcastPresence(prev);
              broadcastPresence(data.user.id);
            }
          }
        } else if (rpcReq.method === 'auth.logout') {
          const prev = state.userId;
          state.userId = null;
          state.meetingId = null;
          clients.set(ws, state);
          broadcastPresence(prev);
        }
      }

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(encode(response));
      }
    } catch {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(encode({ id: 0, ok: false, error: 'Invalid binary RPC frame.' }));
      }
    }
  });

  const handleClose = () => {
    const state = clients.get(ws);
    clients.delete(ws);
    if (state?.userId) broadcastPresence(state.userId);
  };

  ws.on('close', handleClose);
  ws.on('error', handleClose);
});

async function start() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(
        express.static(distDir, {
          maxAge: '1y',
          immutable: true,
          index: false,
        })
      );
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`OpenZoom server running on http://localhost:${PORT} (SQLite WAL + WS Binary RPC)`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
