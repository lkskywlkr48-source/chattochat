import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as store from '../src/store.js';
import { startServer } from '../src/web.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'chattochat.js');

function tmpProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chattochat-'));
  fs.mkdirSync(path.join(dir, '.brain'));
  fs.writeFileSync(path.join(dir, '.brain', 'STATE.md'), '# STATE\nGoal: test\n');
  return fs.realpathSync(dir);
}

test('messages: addressing, mentions and per-member inbox', () => {
  const dir = tmpProject();
  store.join(dir, 'opus', { model: 'claude-opus-5-5' });
  store.join(dir, 'gemini', { model: 'gemini-3-pro' });
  store.post(dir, { from: 'opus', text: 'hello everyone' });
  store.post(dir, { from: 'opus', text: '@gemini can you check the CSS?' });
  store.post(dir, { from: 'opus', to: ['user'], text: 'only for the user' });
  const g = store.inbox(dir, 'gemini');
  assert.deepEqual(g.map((m) => m.text), ['hello everyone', '@gemini can you check the CSS?']);
  assert.deepEqual(g[1].to, ['gemini']);
  assert.equal(store.inbox(dir, 'gemini').length, 0, 'cursor advanced');
  assert.equal(store.inbox(dir, 'opus').length, 0, 'own messages are not in the inbox');
  const b = store.post(dir, { from: 'opus', text: 'Plan: I take login, @gemini takes the navbar' });
  assert.deepEqual(b.to, ['all'], 'a mention inside a broadcast keeps it a broadcast');
  assert.deepEqual(store.post(dir, { from: 'opus', text: '@gemini, @codex: sync?' }).to, ['gemini', 'codex']);
  assert.throws(() => store.join(dir, 'all'), /reserved/);
  assert.throws(() => store.join(dir, '../x'), /invalid name/);
});

test('a newcomer does not get old history as unread', () => {
  const dir = tmpProject();
  store.join(dir, 'opus');
  store.post(dir, { from: 'opus', text: 'old' });
  store.join(dir, 'codex');
  assert.equal(store.unreadCount(dir, 'codex'), 0);
  store.post(dir, { from: 'opus', text: 'new' });
  assert.equal(store.unreadCount(dir, 'codex'), 1);
});

test('tasks and file locks', () => {
  const dir = tmpProject();
  store.join(dir, 'opus'); store.join(dir, 'gemini');
  const t = store.addTask(dir, 'opus', { title: 'Build login page' });
  assert.equal(t.status, 'open');
  store.claimTask(dir, 'gemini', t.id);
  assert.throws(() => store.claimTask(dir, 'opus', t.id), /claimed by gemini/);
  store.updateTask(dir, 'gemini', t.id, { status: 'done' });
  assert.equal(store.listTasks(dir)[0].status, 'done');

  const a = store.lockPaths(dir, 'opus', ['src/app'], 10);
  assert.deepEqual(a.locked, ['src/app']);
  const b = store.lockPaths(dir, 'gemini', ['src/app/login.tsx', 'README.md']);
  assert.deepEqual(b.locked, ['README.md']);
  assert.equal(b.conflicts[0].owner, 'opus');
  assert.equal(store.unlockPaths(dir, 'opus'), 1);
  assert.deepEqual(store.lockPaths(dir, 'gemini', ['src/app/login.tsx']).locked, ['src/app/login.tsx']);
});

test('concurrent writers from separate processes keep every message with unique numbers', async () => {
  const dir = tmpProject();
  const script = `import * as s from ${JSON.stringify(path.join(ROOT, 'src', 'store.js'))};
    const [dir, who] = process.argv.slice(-2); s.join(dir, who);
    for (let i = 0; i < 40; i++) s.post(dir, { from: who, text: who + ' ' + i });`;
  await Promise.all(['a1', 'a2', 'a3', 'a4'].map((who) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', script, dir, who], { stdio: 'inherit' });
    p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`exit ${c}`))));
  })));
  const msgs = store.readMessages(dir);
  assert.equal(msgs.length, 160);
  assert.equal(new Set(msgs.map((m) => m.n)).size, 160);
});

// ---------- MCP over stdio ----------

function mcpClient(cwd) {
  const p = spawn(process.execPath, [BIN, 'mcp'], { cwd, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = ''; let id = 0; const waiting = new Map();
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg); waiting.delete(msg.id);
    }
  });
  const call = (method, params) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  const tool = async (name, args = {}) => {
    const r = await call('tools/call', { name, arguments: args });
    return { text: r.result.content[0].text, isError: Boolean(r.result.isError) };
  };
  return { call, tool, close: () => p.stdin.end() };
}

test('two agents talk through two MCP server processes', async () => {
  const dir = tmpProject();
  const opus = mcpClient(dir); const gemini = mcpClient(dir);
  try {
    const init = await opus.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'chattochat');
    const list = await opus.call('tools/list', {});
    assert.ok(list.result.tools.some((t) => t.name === 'room_join'));

    assert.match((await opus.tool('room_post', { text: 'hi' })).text, /not joined/);
    const joined = await opus.tool('room_join', { project_dir: dir, name: 'opus', model: 'claude-opus-5-5', tool: 'Claude Code' });
    assert.match(joined.text, /Goal: test/);
    await opus.tool('room_task_add', { title: 'Fix the navbar', assignee: 'gemini' });

    const g = await gemini.tool('room_join', { project_dir: dir, name: 'gemini', model: 'gemini-3-pro' });
    assert.match(g.text, /#1 \[claimed · gemini\] Fix the navbar/);
    assert.match(g.text, /opus \(claude-opus-5-5, Claude Code\): active/);

    const waiter = gemini.tool('room_wait', { seconds: 10 });
    await new Promise((r) => setTimeout(r, 300));
    await opus.tool('room_post', { text: '@gemini navbar breaks below 375px' });
    const got = await waiter;
    assert.match(got.text, /opus → gemini: @gemini navbar breaks below 375px/);

    await gemini.tool('room_post', { text: 'fixed, see src/nav.css', to: ['opus'] });
    const status = await opus.tool('room_status');
    assert.match(status.text, /1 unread room message/);
    assert.match((await opus.tool('room_inbox')).text, /gemini → opus: fixed/);

    const bad = await opus.tool('room_task_claim', { id: 99 });
    assert.equal(bad.isError, true);
  } finally { opus.close(); gemini.close(); }
});

// ---------- web panel ----------

test('web panel: snapshot, posting as user, host and header guards', async () => {
  const dir = tmpProject();
  store.join(dir, 'opus');
  const { server, port } = await startServer(dir, 47900);
  const base = `http://127.0.0.1:${port}`;
  try {
    const html = await fetch(base + '/');
    assert.equal(html.status, 200);
    assert.match(await html.text(), /ChatToChat/);

    const noHeader = await fetch(base + '/api/post', { method: 'POST', body: JSON.stringify({ text: 'x' }) });
    assert.equal(noHeader.status, 403);
    const evil = await fetch(base + '/api/post', { method: 'POST', headers: { 'x-chattochat': '1', origin: 'http://evil.example' }, body: '{"text":"x"}' });
    assert.equal(evil.status, 403);

    const sent = await fetch(base + '/api/post', { method: 'POST', headers: { 'x-chattochat': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text: 'please focus on tests', to: ['opus'] }) });
    assert.equal(sent.status, 200);
    assert.equal(store.inbox(dir, 'opus')[0].from, 'user');

    const snap = await (await fetch(base + '/api/snapshot')).json();
    assert.equal(snap.members[0].name, 'opus');
    assert.match(snap.state, /Goal: test/);
  } finally { server.close(); }
});

// ---------- init ----------

test('init creates memory, instructions and MCP configs, and is idempotent', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chattochat-init-')));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# My rules\nKeep this.\n');
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  const run = () => execFileSync(process.execPath, [BIN, 'init'], { cwd: dir, encoding: 'utf8' });
  run();
  for (const f of ['.brain/STATE.md', '.brain/LOG.md', '.brain/.gitignore', 'AGENTS.md', 'GEMINI.md', '.cursor/rules/chattochat.mdc', '.agent/rules/chattochat.md', '.claude/settings.json']) {
    assert.ok(fs.existsSync(path.join(dir, f)), f);
  }
  const claude = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  assert.match(claude, /Keep this\./);
  assert.match(claude, /@AGENTS\.md/);
  const mcp = JSON.parse(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8'));
  assert.ok(mcp.mcpServers.other && mcp.mcpServers['chattochat']);
  const snapshot = () => ['AGENTS.md', 'CLAUDE.md', '.mcp.json', '.claude/settings.json'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const before = snapshot();
  run();
  assert.equal(snapshot(), before, 'second run changes nothing');
});
