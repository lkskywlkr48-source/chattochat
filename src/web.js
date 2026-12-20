// Local web panel: watch the room and talk to the agents as "user".
// Binds to 127.0.0.1 only and rejects foreign Host/Origin headers.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui.html');

function json(res, code, data) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('invalid JSON')); } });
    req.on('error', reject);
  });
}

/** Fingerprint of everything the panel shows, to push "changed" events. */
function fingerprint(root) {
  const parts = [];
  for (const name of ['messages.jsonl', 'members.json', 'tasks.json', 'locks.json']) {
    try { const s = fs.statSync(path.join(store.roomDir(root), name)); parts.push(`${s.size}:${s.mtimeMs}`); } catch { parts.push('-'); }
  }
  try { parts.push(String(fs.statSync(path.join(store.brainDir(root), 'STATE.md')).mtimeMs)); } catch { parts.push('-'); }
  return parts.join('|');
}

export function createServer(root, port) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const clients = new Set();
  let last = fingerprint(root);
  let timer, keepAlive;

  const server = http.createServer(async (req, res) => {
    // Guard against DNS rebinding and cross-site requests from other web pages.
    if (!allowedHosts.has(req.headers.host)) return json(res, 403, { error: 'forbidden host' });
    const origin = req.headers.origin;
    if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ''))) return json(res, 403, { error: 'forbidden origin' });

    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:",
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        });
        return res.end(fs.readFileSync(UI));
      }
      if (req.method === 'GET' && url.pathname === '/api/snapshot') {
        const after = Number(url.searchParams.get('after')) || 0;
        let messages = store.readMessages(root, after);
        if (!after && messages.length > 300) messages = messages.slice(-300);
        return json(res, 200, {
          root, project: path.basename(root), messages,
          members: store.listMembers(root), tasks: store.listTasks(root), locks: store.listLocks(root),
          state: store.readBrainFile(root, 'STATE.md', 20000),
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'POST') {
        if (req.headers['x-chattochat'] !== '1') return json(res, 403, { error: 'missing header' });
        const body = await readBody(req);
        if (url.pathname === '/api/post') return json(res, 200, store.post(root, { from: 'user', to: body.to, text: body.text }));
        if (url.pathname === '/api/task') return json(res, 200, store.addTask(root, 'user', body));
        if (url.pathname === '/api/task/update') return json(res, 200, store.updateTask(root, 'user', body.id, body));
      }
      json(res, 404, { error: 'not found' });
    } catch (e) {
      json(res, 400, { error: e.message });
    }
  });
  server.on('listening', () => {
    timer = setInterval(() => {
      const now = fingerprint(root);
      if (now !== last) { last = now; for (const c of clients) c.write('event: change\ndata: {}\n\n'); }
    }, 600);
    keepAlive = setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25_000);
  });
  server.on('close', () => { clearInterval(timer); clearInterval(keepAlive); for (const c of clients) c.end(); });
  return server;
}

/** Start on `port`, or the next free port. Resolves with the actual port. */
export function startServer(root, port = 4777, tries = 20) {
  return new Promise((resolve, reject) => {
    const attempt = (p, left) => {
      const server = createServer(root, p);
      server.once('error', (e) => {
        server.close(() => {});
        if (e.code === 'EADDRINUSE' && left > 0) attempt(p + 1, left - 1); else reject(e);
      });
      server.listen(p, '127.0.0.1', () => resolve({ server, port: p }));
    };
    attempt(port, tries);
  });
}
