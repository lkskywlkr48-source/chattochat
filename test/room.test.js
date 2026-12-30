import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as store from '../src/store.js';
import { startServer } from '../src/web.js';
import * as panel from '../src/panel.js';
import { saveProvider, removeProvider } from '../src/providers.js';
import { checkUpdate, download, isNewer } from '../src/update.js';
import { redact } from '../src/context.js';
import crypto from 'node:crypto';
import http from 'node:http';

// Never touch the real Claude Code settings from tests.
process.env.CHATTOCHAT_NO_CLAUDE_CLI = '1';

process.env.CHATTOCHAT_ADVISORS = 'off';
process.env.CHATTOCHAT_NO_GLOBAL = '1'; // never touch the real home folder
process.env.CHATTOCHAT_CONFIG = path.join(os.tmpdir(), `chattochat-test-config-${process.pid}.json`); // nor the user's keys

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
  const t = store.addTask(dir, 'user', { title: 'Build login page' });
  assert.equal(t.status, 'open');
  store.claimTask(dir, 'gemini', t.id);
  assert.throws(() => store.claimTask(dir, 'opus', t.id), /claimed by gemini/);
  store.updateTask(dir, 'gemini', t.id, { status: 'done' });
  store.reviewTask(dir, 'opus', { id: t.id, verdict: 'approve', comment: 'Opened the page and logged in twice.' });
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
    await opus.tool('room_task_add', { title: 'Fix the navbar', assignee: 'gemini' }); // alone in the room: no discussion needed

    const g = await gemini.tool('room_join', { project_dir: dir, name: 'gemini', model: 'gemini-3-pro' });
    assert.match(g.text, /#1 \[claimed · gemini\] Fix the navbar/);
    assert.match(g.text, /opus \[LEAD\] \(claude-opus-5-5, Claude Code\): working/);
    assert.match(g.text, /"opus" leads and decides\. Give your own opinion/);
    assert.match(joined.text, /You are the LEAD: hear everyone/);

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

// ---------- lead ----------

test('the first agent to join leads; the user can change it; a leaving lead hands over', () => {
  const dir = tmpProject();
  store.join(dir, 'opus'); store.join(dir, 'gemini'); store.join(dir, 'codex');
  assert.equal(store.getLead(dir), 'opus');
  store.setLead(dir, 'gemini');
  assert.equal(store.getLead(dir), 'gemini');
  assert.throws(() => store.setLead(dir, 'nobody'), /not in the room/);
  store.leave(dir, 'gemini');
  assert.equal(store.getLead(dir), 'opus');
});

// ---------- hooks ----------

function runHookProc(client, input, host) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [BIN, 'hook', client], { env: { ...process.env, CHATTOCHAT_HOST_PID: String(host) }, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('exit', (c) => (c === 0 ? resolve(out.trim() ? JSON.parse(out) : null) : reject(new Error(`exit ${c}`))));
    p.stdin.end(JSON.stringify(input));
  });
}

test('hooks deliver messages and keep a room member from going idle', async () => {
  const dir = tmpProject();
  store.join(dir, 'opus', { host: 4242 });
  store.join(dir, 'gemini', { host: 5353 });

  // Not a member (unknown host): hooks stay out of the way.
  assert.equal(await runHookProc('claude', { hook_event_name: 'Stop', cwd: dir }, 9999), null);
  assert.deepEqual(await runHookProc('antigravity', { hookEventName: 'Stop', workspacePaths: [dir] }, 9999), { decision: 'stop' });

  // Claude Code: a message arrives while opus works, then opus tries to stop.
  store.post(dir, { from: 'gemini', text: '@opus navbar done' });
  const during = await runHookProc('claude', { hook_event_name: 'PostToolUse', cwd: dir }, 4242);
  assert.match(during.hookSpecificOutput.additionalContext, /gemini → opus: @opus navbar done/);
  const stop = await runHookProc('claude', { hook_event_name: 'Stop', cwd: dir }, 4242);
  assert.equal(stop.decision, 'block');
  assert.match(stop.reason, /room_wait/);

  // Antigravity: same flow with its own output shapes.
  store.post(dir, { from: 'user', text: 'gemini, please add dark mode', to: ['gemini'] });
  const pre = await runHookProc('antigravity', { hookEventName: 'PreInvocation', workspacePaths: [dir] }, 5353);
  assert.deepEqual(Object.keys(pre).sort(), ['injectSteps', 'terminationBehavior']);
  assert.match(pre.injectSteps[0].systemMessage.systemMessage, /please add dark mode/);
  const idle = await runHookProc('antigravity', { hookEventName: 'PreInvocation', workspacePaths: [dir] }, 5353);
  assert.deepEqual(idle, { injectSteps: [], terminationBehavior: '' });
  const keep = await runHookProc('antigravity', { hookEventName: 'Stop', workspacePaths: [dir], terminationReason: 'NO_TOOL_CALL' }, 5353);
  assert.equal(keep.decision, 'continue');

  // The user pressing stop always wins; so does leaving the room.
  assert.deepEqual(await runHookProc('antigravity', { hookEventName: 'Stop', workspacePaths: [dir], terminationReason: 'USER_CANCELED' }, 5353), { decision: 'stop' });
  store.leave(dir, 'opus');
  assert.equal(await runHookProc('claude', { hook_event_name: 'Stop', cwd: dir }, 4242), null);
});

/** Pretend the last `minutes` never happened in this room. */
function age(dir, minutes) {
  const room = path.join(dir, '.brain', 'room');
  const back = (t) => new Date(Date.parse(t) - minutes * 60_000).toISOString();
  const mf = path.join(room, 'members.json');
  const members = JSON.parse(fs.readFileSync(mf, 'utf8'));
  for (const m of Object.values(members)) for (const k of ['joined', 'since', 'lastSeen', 'listeningSince']) if (m[k]) m[k] = back(m[k]);
  fs.writeFileSync(mf, JSON.stringify(members));
  const log = path.join(room, 'messages.jsonl');
  if (fs.existsSync(log)) fs.writeFileSync(log, store.readMessages(dir).map((m) => JSON.stringify({ ...m, ts: back(m.ts) }) + '\n').join(''));
}

test('agents leave a quiet room instead of waiting forever, but not while somebody works', async () => {
  const dir = tmpProject();
  store.join(dir, 'opus', { host: 4242 }); store.join(dir, 'gemini', { host: 5353 });
  store.post(dir, { from: 'user', text: 'hi' });
  store.inbox(dir, 'opus'); store.inbox(dir, 'gemini');
  age(dir, 11);
  store.setActivity(dir, 'gemini', 'working');
  assert.equal(store.shouldLeave(dir, 'opus'), false, 'gemini is still working');
  store.setActivity(dir, 'gemini', 'listening');
  assert.equal(store.shouldLeave(dir, 'gemini'), false, 'only just started to listen');
  assert.equal(await runHookProc('claude', { hook_event_name: 'Stop', cwd: dir }, 4242), null);
  assert.equal(store.listMembers(dir).find((m) => m.name === 'opus').status, 'left');
  assert.equal(store.unreadCount(dir, 'gemini'), 0, 'a departure wakes nobody');
  age(dir, 11);
  assert.equal(store.shouldLeave(dir, 'gemini'), true);
});

test('room_wait takes an agent out of a quiet room and tells it to stop', async () => {
  const dir = tmpProject(); const gemini = mcpClient(dir);
  try {
    await gemini.tool('room_join', { project_dir: dir, name: 'gemini', model: 'g' });
    age(dir, 11); store.setActivity(dir, 'gemini', 'listening'); age(dir, 11);
    const r = await gemini.tool('room_wait', { seconds: 20 });
    assert.match(r.text, /end your turn/);
    assert.match((await gemini.tool('room_wait', { seconds: 5 })).text, /not joined/);
    assert.equal(store.getLead(dir), null);
  } finally { gemini.close(); }
});

test('an agent whose window was closed does not keep the lead', () => {
  const dir = tmpProject();
  store.join(dir, 'old'); age(dir, 61);
  store.join(dir, 'fresh');
  assert.equal(store.getLead(dir), 'fresh');
});

test('panel actions (used by the IDE extension) act as the user and reject bad input', () => {
  const root = tmpProject();
  store.join(root, 'opus'); store.join(root, 'gemini');
  const before = panel.fingerprint(root);
  assert.deepEqual(panel.act(root, 'lead', { name: 'gemini' }), { lead: 'gemini' });
  assert.notEqual(panel.fingerprint(root), before);
  const s = panel.snapshot(root);
  assert.equal(s.lead, 'gemini');
  assert.equal(s.ready, true);
  assert.equal(s.messages.at(-1).text, 'gemini now leads the room.');
  assert.equal(s.messages.at(-1).from, 'user');
  panel.act(root, 'post', { text: 'hi', to: [] });
  assert.equal(panel.snapshot(root, s.messages.at(-1).n).messages.length, 1);
  assert.throws(() => panel.act(root, 'lead', { name: 'nobody' }), /not in the room/);
  assert.throws(() => panel.act(root, 'delete', {}), /unknown action/);
});

test('init repairs MCP entries and hooks that point into a versioned extension folder', () => {
  const root = tmpProject();
  const old = '/x/.antigravity-ide/extensions/chattochat.chattochat-0.0.9/lib/bin/chattochat.js';
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { chattochat: { command: 'node', args: [old, 'mcp'] }, other: { command: 'keep' } } }));
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agents', 'hooks.json'), JSON.stringify({ chattochat: { Stop: [{ type: 'command', command: `node ${old} hook antigravity` }] } }));
  execFileSync(process.execPath, [BIN, 'init'], { cwd: root, stdio: 'ignore' });
  const mcp = JSON.parse(fs.readFileSync(path.join(root, '.mcp.json'), 'utf8')).mcpServers;
  assert.equal(mcp.other.command, 'keep');
  assert.equal(mcp.chattochat.args[0], BIN);
  assert.ok(fs.readFileSync(path.join(root, '.agents', 'hooks.json'), 'utf8').includes(BIN));
  // A healthy entry is left alone.
  const before = fs.readFileSync(path.join(root, '.mcp.json'), 'utf8');
  execFileSync(process.execPath, [BIN, 'init'], { cwd: root, stdio: 'ignore' });
  assert.equal(fs.readFileSync(path.join(root, '.mcp.json'), 'utf8'), before);
});

test('agents consult before work, check each other, and the user sees all of it', async () => {
  const dir = tmpProject();
  const opus = mcpClient(dir); const gemini = mcpClient(dir);
  const long = 'I would start with the data model because everything depends on it.';
  try {
    await opus.tool('room_join', { project_dir: dir, name: 'opus', model: 'a' });
    await gemini.tool('room_join', { project_dir: dir, name: 'gemini', model: 'b' });
    assert.match((await opus.tool('room_task_add', { title: 'Do it', assignee: 'gemini' })).text, /has not discussed/);
    assert.match((await opus.tool('room_discuss', { kind: 'plan', topic: 'Build it', view: long, done_when: long })).text, /Waiting for the view of: gemini/);
    assert.match((await opus.tool('room_decide', { id: 1, decision: long })).text, /still waiting for the view of gemini/);
    assert.match((await opus.tool('room_task_add', { title: 'Do it', discussion: 1 })).text, /still open/);

    assert.match((await gemini.tool('room_status')).text, /Give your view on discussion #1/);
    assert.match((await gemini.tool('room_view', { id: 1, stance: 'agree', view: 'ok' })).text, /needs substance/);
    await gemini.tool('room_view', { id: 1, stance: 'disagree', view: '@opus the storage format is the real risk, test that first.' });
    assert.match((await opus.tool('room_decide', { id: 1, decision: 'Storage format first, as gemini proposed, then the model.' })).text, /decided/);

    await opus.tool('room_task_add', { title: 'Storage', assignee: 'opus', discussion: 1 });
    assert.match((await opus.tool('room_task_update', { id: 1, status: 'done', note: 'works' })).text, /another member to check/);
    assert.match((await opus.tool('room_review', { id: 1, verdict: 'approve', comment: long })).text, /cannot review your own/);
    await gemini.tool('room_review', { id: 1, verdict: 'changes', comment: 'I ran it and an empty file crashes the loader.' });
    assert.equal(store.listTasks(dir)[0].status, 'claimed');
    await opus.tool('room_task_update', { id: 1, status: 'done' });
    await gemini.tool('room_review', { id: 1, verdict: 'approve', comment: 'I ran it again, the empty file loads now.' });
    assert.equal(store.listTasks(dir)[0].status, 'done');
    assert.match((await opus.tool('room_task_add', { title: 'More', discussion: 1 })).text, /needs a new discussion/);

    const msgs = store.readMessages(dir);
    assert.ok(msgs.every((m) => m.to.includes('all')), 'the whole discussion is public');
    assert.deepEqual(msgs.map((m) => m.thread).filter(Boolean),
      ['plan #1', 'disagree #1', 'decision #1', 'check #1', 'changes #1', 'check #1', 'approved #1']);
  } finally { opus.close(); gemini.close(); }
});

test('a silent member cannot block the others forever', () => {
  const dir = tmpProject();
  const text = 'A complete sentence with enough words to count.';
  store.join(dir, 'opus'); store.join(dir, 'gemini');
  store.openDiscussion(dir, 'opus', { kind: 'help', topic: 'x', view: text });
  assert.throws(() => store.decideDiscussion(dir, 'opus', { id: 1, decision: text }), /still waiting/);
  const file = path.join(dir, '.brain', 'room', 'discussions.json');
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  list[0].created = new Date(Date.now() - 6 * 60_000).toISOString();
  fs.writeFileSync(file, JSON.stringify(list));
  assert.deepEqual(store.decideDiscussion(dir, 'opus', { id: 1, decision: text }).missing, ['gemini']);

  // Same for reviews; and a member who left is not waited for.
  store.addTask(dir, 'user', { title: 't', assignee: 'opus' });
  assert.equal(store.updateTask(dir, 'opus', 1, { status: 'done' }).status, 'review');
  store.leave(dir, 'gemini');
  const t = store.updateTask(dir, 'opus', 1, { status: 'done' });
  assert.equal(t.status, 'done');
  assert.equal(t.unreviewed, true);
});

test('an "invent" round needs the known ways listed but no forced new idea', () => {
  const dir = tmpProject();
  const text = 'A complete sentence with enough words to count.';
  store.join(dir, 'opus'); store.join(dir, 'gemini');
  assert.throws(() => store.openDiscussion(dir, 'opus', { kind: 'invent', topic: 'x', view: text, done_when: text }), /already tried/);
  store.openDiscussion(dir, 'opus', { kind: 'invent', topic: 'x', view: text, known: text, done_when: text });
  store.addView(dir, 'gemini', { id: 1, stance: 'agree', view: text });
  store.decideDiscussion(dir, 'opus', { id: 1, decision: text });
  assert.equal(store.addTask(dir, 'opus', { title: 'test it', discussion: 1 }).discussion, 1);
});

test('a waiting agent stays while another is in the middle of a long task', () => {
  const dir = tmpProject();
  store.join(dir, 'opus'); store.join(dir, 'gemini');
  store.setActivity(dir, 'opus', 'listening');
  age(dir, 15);
  assert.equal(store.shouldLeave(dir, 'opus'), true);
  store.addTask(dir, 'user', { title: 'long run', assignee: 'gemini' });
  assert.equal(store.shouldLeave(dir, 'opus'), false);
  age(dir, 20);
  assert.equal(store.shouldLeave(dir, 'opus'), true);
});

test('after three rounds the room stops until the user decides', async () => {
  const dir = tmpProject(); const opus = mcpClient(dir);
  const text = 'A complete sentence with enough words to count.';
  const plan = { kind: 'plan', topic: 'x', view: text, done_when: text };
  try {
    await opus.tool('room_join', { project_dir: dir, name: 'opus', model: 'o' });
    assert.match((await opus.tool('room_discuss', { ...plan, done_when: '' })).text, /done_when/);
    await opus.tool('room_discuss', plan);
    assert.match((await opus.tool('room_discuss', plan)).text, /learned/);
    const next = { ...plan, learned: text, progress: true };
    await opus.tool('room_discuss', next); await opus.tool('room_discuss', next);
    assert.match((await opus.tool('room_discuss', next)).text, /had its 3 rounds.*room_checkpoint/);

    assert.match((await opus.tool('room_checkpoint', { summary: 'line of words here\n'.repeat(20) })).text, /too long/);
    assert.match((await opus.tool('room_checkpoint', { summary: text })).text, /paused/);
    assert.ok(store.readMessages(dir).at(-1).to.includes('user'));
    for (const k of ['help', 'plan']) assert.match((await opus.tool('room_discuss', { ...next, kind: k })).text, /paused until the user decides/);
    assert.match((await opus.tool('room_task_add', { title: 't' })).text, /paused until/);

    assert.throws(() => panel.act(dir, 'resume', { choice: 'redirect', text: ' ' }), /what should change/);
    panel.act(dir, 'resume', { choice: 'continue' });
    assert.throws(() => panel.act(dir, 'resume', { choice: 'continue' }), /not paused/);
    assert.match((await opus.tool('room_discuss', plan)).text, /is open/);

    await opus.tool('room_checkpoint', { summary: text });
    await opus.tool('room_resume', { choice: 'finish', user_said: 'bitir' });
    assert.match((await opus.tool('room_status')).text, /wants to finish.*room_leave/);
    assert.match((await opus.tool('room_discuss', plan)).text, /wants to finish/);
    await opus.tool('room_leave');
    await opus.tool('room_join', { project_dir: dir, name: 'opus', model: 'o' });
    assert.match((await opus.tool('room_discuss', plan)).text, /is open/);
  } finally { opus.close(); }
});

test('a run also ends after 45 minutes or two rounds that taught nothing', () => {
  const dir = tmpProject();
  const text = 'A complete sentence with enough words to count.';
  const plan = { kind: 'plan', topic: 'x', view: text, done_when: text, learned: text, progress: false };
  const file = path.join(dir, '.brain', 'room', 'run.json');
  store.join(dir, 'opus');
  store.openDiscussion(dir, 'opus', plan); store.openDiscussion(dir, 'opus', plan);
  assert.throws(() => store.openDiscussion(dir, 'opus', plan), /nothing new/);
  assert.match(store.pendingFor(dir, 'opus').join(), /room_checkpoint/);
  fs.writeFileSync(file, JSON.stringify({ n: 0, state: 'running', rounds: 1, stuck: 0, started: new Date(Date.now() - 46 * 60_000).toISOString() }));
  assert.match(store.pendingFor(dir, 'opus').join(), /45 minutes.*room_checkpoint/);

  // A paused room stays paused when the agents come back later.
  store.pauseRun(dir, 'opus', text);
  store.leave(dir, 'opus'); store.join(dir, 'opus');
  assert.equal(store.getRun(dir).state, 'paused');
});

test('clearing the room starts afresh, keeps the memory and archives the old chat', async () => {
  const dir = tmpProject(); const opus = mcpClient(dir);
  const text = 'A complete sentence with enough words to count.';
  const state = fs.readFileSync(path.join(dir, '.brain', 'STATE.md'), 'utf8');
  try {
    store.join(dir, 'gemini'); store.leave(dir, 'gemini');
    await opus.tool('room_join', { project_dir: dir, name: 'opus', model: 'o' });
    await opus.tool('room_discuss', { kind: 'plan', topic: 'x', view: text, done_when: text });
    await opus.tool('room_checkpoint', { summary: text });
    panel.act(dir, 'task', { title: 'old work' });
    await opus.tool('room_inbox');
    const before = store.readMessages(dir).at(-1).n;

    const { archive } = panel.act(dir, 'clear');
    assert.deepEqual(store.readMessages(dir).map((m) => [m.n, m.thread]), [[before + 1, 'cleared']]);
    assert.equal(store.listTasks(dir).length + store.listDiscussions(dir).length, 0);
    assert.equal(store.getRun(dir).state, 'idle');
    assert.deepEqual(store.listMembers(dir).map((m) => m.name), ['opus']);
    assert.equal(store.getLead(dir), 'opus');
    assert.equal(fs.readFileSync(path.join(dir, '.brain', 'STATE.md'), 'utf8'), state);
    assert.match(fs.readFileSync(path.join(archive, 'messages.jsonl'), 'utf8'), /complete sentence/);
    assert.match(fs.readFileSync(path.join(archive, 'tasks.json'), 'utf8'), /old work/);

    // An agent that is still here hears about it and gets what comes next.
    assert.match((await opus.tool('room_inbox')).text, /cleared the room/);
    panel.act(dir, 'post', { text: 'new topic' });
    assert.match((await opus.tool('room_inbox')).text, /new topic/);
  } finally { opus.close(); }
});

test('many chats share one MCP connection without mixing identities', async () => {
  const dir = tmpProject(); const agy = mcpClient(dir);
  const names = ['gemini', 'copcu', 'tester', 'writer', 'scout'];
  const join = (name, extra = {}) => agy.tool('room_join', { project_dir: dir, name, model: 'Gemini', ...extra });
  try {
    // Without any help from the IDE: the agents say who they are.
    await join('gemini');
    assert.match((await agy.tool('room_status')).text, /you are "gemini"/, 'a single agent needs no `as`');
    await join('copcu');
    const vague = await agy.tool('room_post', { text: 'who am I' });
    assert.ok(vague.isError); assert.match(vague.text, /`as`/);
    await agy.tool('room_post', { as: 'gemini', text: 'from the first chat' });
    assert.equal(store.readMessages(dir).at(-1).from, 'gemini');
    assert.match((await agy.tool('room_post', { as: 'nobody', text: 'x' })).text, /not joined/);
    assert.match((await join('gemini')).text, /already in the room from another chat/);
    assert.equal((await join('gemini', { take_over: true })).isError, false);
    await agy.tool('room_leave', { as: 'copcu' });
    assert.ok((await agy.tool('room_post', { text: 'after leaving' })).isError, 'the chat that left must not speak as the one that stayed');
    await agy.tool('room_leave', { as: 'gemini' });

    // With the chat id stamped by the hook: no `as` needed, and a wrong one does no harm.
    for (const n of names) await join(n, { chat_id: `chat-${n}` });
    await Promise.all(names.map((n) => agy.tool('room_post', { text: `I am ${n}`, chat_id: `chat-${n}` })));
    const said = store.readMessages(dir).filter((m) => /^I am /.test(m.text));
    assert.equal(said.length, names.length);
    for (const m of said) assert.equal(m.text, `I am ${m.from}`);
    await agy.tool('room_post', { text: 'x', as: 'copcu', chat_id: 'chat-gemini' });
    assert.equal(store.readMessages(dir).at(-1).from, 'gemini');
    assert.match((await agy.tool('room_post', { text: 'x', chat_id: 'chat-stranger' })).text, /not joined/);
    assert.match((await agy.tool('room_post', { text: 'x', as: 'gemini', chat_id: 'chat-stranger' })).text, /not joined/);
    assert.match((await join('gemini', { chat_id: 'chat-stranger' })).text, /already in the room/);
    assert.equal((await join('gemini', { chat_id: 'chat-gemini' })).isError, false, 'the same chat may join again');

    // Two chats listen at the same time and each gets only its own message.
    for (const n of names) await agy.tool('room_inbox', { chat_id: `chat-${n}` });
    const a = agy.tool('room_wait', { seconds: 10, chat_id: 'chat-gemini' });
    const b = agy.tool('room_wait', { seconds: 10, chat_id: 'chat-copcu' });
    store.post(dir, { from: 'user', text: 'for gemini', to: ['gemini'] });
    store.post(dir, { from: 'user', text: 'for copcu', to: ['copcu'] });
    assert.match((await a).text, /for gemini/); assert.doesNotMatch((await a).text, /for copcu/);
    assert.match((await b).text, /for copcu/); assert.doesNotMatch((await b).text, /for gemini/);
  } finally { agy.close(); }
});

test('hooks reach the right chat when a window hosts several', async () => {
  const dir = tmpProject();
  store.join(dir, 'gemini', { host: 5353 }); store.join(dir, 'copcu', { host: 5353 });
  const log = (name) => {
    const file = path.join(dir, `${name}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ content: name ? `Showing lines\nJoined the room as "${name}" in ${dir}.\n\n## Your role` : 'hello' }) + '\n');
    return file;
  };
  const pre = (chat, transcriptPath) => runHookProc('antigravity', { hookEventName: 'PreInvocation', workspacePaths: [dir], conversationId: chat, transcriptPath }, 5353);
  store.post(dir, { from: 'user', text: 'for gemini', to: ['gemini'] });
  store.post(dir, { from: 'user', text: 'for copcu', to: ['copcu'] });
  assert.deepEqual((await pre('c0', log(''))).injectSteps, [], 'a chat that never joined gets nothing');
  assert.match(JSON.stringify(await pre('c2', log('copcu'))), /for copcu/);
  assert.match(JSON.stringify(await pre('c1', log('gemini'))), /for gemini/);
  assert.equal(store.memberByChat(dir, 'c1'), 'gemini');

  // The hook adds the chat id to room calls, in whichever form the arguments come, and to nothing else.
  const use = (name, args) => runHookProc('antigravity', { hookEventName: 'PreToolUse', workspacePaths: [dir], conversationId: 'c1', toolCall: { id: '1', name, args } }, 5353);
  assert.deepEqual(await use('call_mcp_tool', { ServerName: 'chattochat', ToolName: 'room_post', Arguments: { text: 'hi' } }), { overwrite: { Arguments: { text: 'hi', chat_id: 'c1' } } });
  assert.deepEqual(await use('call_mcp_tool', { ServerName: 'chattochat', ToolName: 'room_post', Arguments: '{"text":"hi"}' }), { overwrite: { Arguments: '{"text":"hi","chat_id":"c1"}' } });
  assert.deepEqual(await use('mcp_chattochat_room_post', { text: 'hi' }), { overwrite: { chat_id: 'c1' } });
  assert.deepEqual(await use('call_mcp_tool', { ServerName: 'other', ToolName: 'x', Arguments: {} }), {});
});

test('a lone lead consults and gets checked through advisors, and the lead decides', async () => {
  const dir = tmpProject();
  const fake = path.join(dir, 'fake-claude');
  fs.writeFileSync(fake, `#!${process.execPath}\nconst p = process.argv[3];\nconsole.log((p.includes('VERDICT') ? 'VERDICT: approve' : 'STANCE: disagree') + '\\nThe cache would serve deleted files, so clear it on every change.');\n`, { mode: 0o755 });
  process.env.CHATTOCHAT_ADVISORS = 'claude'; process.env.CHATTOCHAT_CLAUDE_BIN = fake;
  const opus = mcpClient(dir);
  const text = 'A complete sentence with enough words to count.';
  const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(ok()); };
  try {
    const names = (await opus.call('tools/list', {})).result.tools.map((t) => t.name);
    assert.equal(names.length, 11);
    assert.match((await opus.tool('room_join', { project_dir: dir, name: 'opus', model: 'o' })).text, /room_ask \(claude\)/);
    assert.match((await opus.tool('room_task', { action: 'add', title: 'cache' })).text, /not discussed/);
    await opus.tool('room_discuss', { kind: 'plan', topic: 'speed up search', view: text, done_when: text });
    await opus.tool('room_ask', { who: 'claude', discussion: 1 });
    await until(() => store.listDiscussions(dir)[0].views.length === 1);
    assert.equal(store.listDiscussions(dir)[0].views[0].stance, 'disagree');
    assert.equal((await opus.tool('room_discuss', { action: 'decide', id: 1, decision: text })).isError, false);
    await opus.tool('room_task', { action: 'add', title: 'cache', assignee: 'opus', discussion: 1 });
    assert.match((await opus.tool('room_task', { action: 'update', id: 1, status: 'done' })).text, /waits for another/);
    await opus.tool('room_ask', { who: 'claude', task: 1 });
    await until(() => store.listTasks(dir)[0].status === 'done');
    assert.equal(store.listTasks(dir)[0].reviewer, 'claude-advisor');
    assert.ok(!store.listMembers(dir).some((m) => m.name === 'claude-advisor'), 'an advisor never becomes a member');
  } finally { opus.close(); process.env.CHATTOCHAT_ADVISORS = 'off'; delete process.env.CHATTOCHAT_CLAUDE_BIN; }

  store.join(dir, 'gemini');
  store.openDiscussion(dir, 'gemini', { kind: 'idea', topic: 'x', view: text });
  store.addView(dir, 'opus', { id: 2, stance: 'agree', view: text });
  assert.throws(() => store.decideDiscussion(dir, 'gemini', { id: 2, decision: text }), /the lead \(opus\) takes the final decision/);
});

test('API models: saved privately, called with the files asked for, never with secrets', async () => {
  const http = await import('node:http');
  const providers = await import('../src/providers.js');
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization !== 'Bearer k-123') { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: `bad key ${req.headers.authorization?.slice(7)}` } })); }
      res.end(JSON.stringify(req.url.endsWith('/models') ? { data: [{ id: 'models/tiny-1' }] } : { choices: [{ message: { content: 'STANCE: agree\nThe plan holds because the cache is cleared on every change.' } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const dir = tmpProject();
  fs.writeFileSync(path.join(dir, 'app.js'), 'const visible = 1;\n');
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=hidden-value\n');
  fs.symlinkSync('/etc/hosts', path.join(dir, 'link.txt'));
  try {
    assert.throws(() => providers.saveProvider('mine', { model: 'm', baseUrl: 'http://example.com/v1' }), /https/);
    assert.deepEqual(await providers.listModels('mine', { key: 'k-123', baseUrl }), ['tiny-1']);
    await assert.rejects(providers.listModels('mine', { key: 'wrong-key', baseUrl }), (e) => /401/.test(e.message) && !e.message.includes('wrong-key'));
    providers.saveProvider('mine', { model: 'tiny-1', key: 'k-123', baseUrl });
    assert.equal(fs.statSync(providers.configFile()).mode & 0o777, 0o600);
    process.env.CHATTOCHAT_ADVISORS = 'mine';
    const opus = mcpClient(dir);
    try {
      const text = 'A complete sentence with enough words to count.';
      assert.match((await opus.tool('room_join', { project_dir: dir, name: 'opus', model: 'o' })).text, /room_ask \(mine\)/);
      await opus.tool('room_discuss', { kind: 'plan', topic: 'cache', view: text, done_when: text });
      const r = await opus.tool('room_ask', { who: 'mine', discussion: 1, files: ['app.js', '.env', 'link.txt', '../x'], role: 'review' });
      assert.match(r.text, /Not sent: .*\.env \(looks like a secret\); link\.txt \(outside the project\)/);
      for (let i = 0; i < 100 && !store.listDiscussions(dir)[0].views.length; i++) await new Promise((res) => setTimeout(res, 50));
      assert.equal(store.listDiscussions(dir)[0].views[0].by, 'mine-advisor');
      const sent = seen.at(-1).body;
      assert.match(sent, /const visible = 1/); assert.doesNotMatch(sent, /hidden-value|localhost\b.*broadcasthost/);
      assert.ok(!JSON.stringify(store.readMessages(dir)).includes('k-123'));
    } finally { opus.close(); }
  } finally { server.close(); process.env.CHATTOCHAT_ADVISORS = 'off'; fs.rmSync(providers.configFile(), { force: true }); }
});

test('objecting to the lead: work waits for an answer, a second objection goes to the user', () => {
  const dir = tmpProject();
  store.join(dir, 'opus'); store.join(dir, 'gemini');
  const d = store.openDiscussion(dir, 'opus', { kind: 'idea', topic: 'Which database', view: 'I would take SQLite because it needs no server at all.' });
  store.addView(dir, 'gemini', { id: d.id, stance: 'agree', view: 'Fine for one machine, as far as I can see.' });
  store.decideDiscussion(dir, 'opus', { id: d.id, decision: 'We use SQLite, both of us agreed on it.' });
  store.object(dir, 'gemini', { id: d.id, view: 'Two servers will write at once, SQLite will lock.' });
  assert.throws(() => store.addTask(dir, 'opus', { title: 'Schema', discussion: d.id }), /objected/);
  assert.ok(store.pendingFor(dir, 'opus').some((x) => /objection/.test(x)));
  assert.throws(() => store.answerObjection(dir, 'gemini', { id: d.id, view: 'I answer my own objection right here.' }), /answers objections/);
  store.answerObjection(dir, 'opus', { id: d.id, view: 'There is only one server in this project.' });
  assert.equal(store.addTask(dir, 'opus', { title: 'Schema', discussion: d.id }).id, 1);
  const again = store.object(dir, 'gemini', { id: d.id, view: 'The plan says a second server comes next month.' });
  assert.equal(again.escalated, true);
  assert.equal(store.getRun(dir).state, 'paused');
});

test('the user asks a model directly, and only the lead is told', async () => {
  const dir = tmpProject();
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { got.push(JSON.parse(body)); res.end(JSON.stringify({ choices: [{ message: { content: 'Looks right to me.' } }] })); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.CHATTOCHAT_ADVISORS = 'mine';
  try {
    saveProvider('mine', { model: 'big', baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'const password = "hunter2hunter2";\n');
    fs.writeFileSync(path.join(dir, 'src', '.env'), 'X=ENVVALUE\n');
    store.join(dir, 'opus'); store.join(dir, 'gemini');
    panel.act(dir, 'post', { text: '@mine:small is src/ right?' });
    for (let i = 0; i < 100 && !store.readMessages(dir).some((m) => m.from === 'mine-advisor'); i++) await new Promise((r) => setTimeout(r, 20));
    const sent = got[0].messages[0].content;
    assert.equal(got[0].model, 'small');
    assert.match(sent, /src\/a\.js/);
    assert.doesNotMatch(sent, /hunter2|ENVVALUE/);
    assert.equal(store.inbox(dir, 'gemini').length, 0, 'other members are not woken');
    assert.ok(store.inbox(dir, 'opus').some((m) => m.text === 'Looks right to me.'));
    assert.equal(store.getRun(dir).asks, undefined, 'not counted against the agents');
  } finally { server.close(); process.env.CHATTOCHAT_ADVISORS = 'off'; removeProvider('mine'); }
});

test('secrets are masked, and only a verified newer release is offered', async () => {
  assert.equal(redact('token: "abcdefgh12345" and postgres://me:pw1234@host/db'), 'token: "[hidden secret]" and postgres://me:[hidden secret]@host/db');
  assert.equal(redact(`key ${'sk-' + 'a'.repeat(30)}`), 'key [hidden secret]');
  assert.equal(isNewer('0.10.0', '0.9.1'), true);
  assert.equal(isNewer('0.2.0', '0.2.0'), false);
  const data = Buffer.from('package');
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  const url = 'https://github.com/lkskywlkr48-source/chattochat/releases/download/v9.0.0/chattochat-9.0.0.vsix';
  const release = (asset) => async () => ({ ok: true, json: async () => ({ tag_name: 'v9.0.0', assets: [{ name: 'chattochat-9.0.0.vsix', browser_download_url: url, digest: `sha256:${sha}`, ...asset }] }) });
  const found = await checkUpdate('0.2.0', release({}));
  assert.equal(found.version, '9.0.0');
  assert.equal(await checkUpdate('0.2.0', release({ browser_download_url: 'https://example.com/x.vsix' })), null);
  assert.equal(await checkUpdate('0.2.0', release({ digest: undefined })), null);
  const file = (body) => async () => ({ ok: true, arrayBuffer: async () => body });
  assert.equal((await download(found, file(data))).toString(), 'package');
  await assert.rejects(download(found, file(Buffer.from('tampered'))), /checksum/);
});

test('the room is the folder you start in, never a parent folder', async () => {
  const parent = tmpProject();
  store.join(parent, 'opus');
  const sub = path.join(parent, 'EKU-ADMIN');
  fs.mkdirSync(sub);
  assert.equal(store.findRoot(sub), null, 'a parent .brain/ is not this folder\'s room');
  const agent = mcpClient(sub);
  try {
    const joined = await agent.tool('room_join', { project_dir: sub, name: 'ceo', model: 'm' });
    assert.ok(!joined.isError, joined.text);
    assert.match(joined.text, new RegExp(`in ${sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`));
    assert.ok(fs.existsSync(path.join(sub, '.brain', 'STATE.md')), 'joining sets up the memory in the start folder');
    assert.deepEqual(store.listMembers(sub).map((m) => m.name), ['ceo']);
    assert.deepEqual(store.listMembers(parent).map((m) => m.name), ['opus'], 'the parent room is untouched');
  } finally { agent.close(); }
});

test('the lead calls agents in and sends them out; guvenlikci gets the security role', async () => {
  const dir = tmpProject();
  const lead = mcpClient(dir); const other = mcpClient(dir); const sec = mcpClient(dir);
  try {
    await lead.tool('room_join', { project_dir: dir, name: 'ceo', model: 'a' });
    await other.tool('room_join', { project_dir: dir, name: 'codex', model: 'b' });
    assert.match((await other.tool('room_member', { as: 'codex', action: 'invite', name: 'gemini' })).text, /only the lead/);

    const r = await lead.tool('room_member', { as: 'ceo', action: 'invite', name: 'guvenlikci', reason: 'login değişikliğini kontrol et' });
    assert.match(r.text, /user has to open it/);
    const call = store.readMessages(dir).at(-1);
    assert.equal(call.thread, 'invite');
    assert.deepEqual(call.to, ['guvenlikci', 'user'], 'the user is told, since the user opens it');
    assert.match(call.text, /join the room, your name is guvenlikci/);

    const joined = await sec.tool('room_join', { project_dir: dir, name: 'guvenlikci', model: 'gemini-3.8-flash-cyber' });
    assert.match(joined.text, /security expert/);
    assert.doesNotMatch((await other.tool('room_status', { as: 'codex' })).text, /security expert/);

    store.lockPaths(dir, 'codex', ['src/a.js']);
    assert.match((await lead.tool('room_member', { as: 'ceo', action: 'remove', name: 'codex', reason: 'iş bitti' })).text, /out of the room/);
    assert.equal(store.listLocks(dir).length, 0, 'its locks are released');
    const out = await other.tool('room_post', { as: 'codex', text: 'hello?' });
    assert.match(out.text, /sent you out of the room: iş bitti/);
    assert.match((await other.tool('room_post', { as: 'codex', text: 'again' })).text, /not joined/, 'it is forgotten after the notice');
    assert.equal(store.readMessages(dir).filter((m) => m.from === 'codex').length, 0, 'nothing it sent after removal got in');

    const back = await other.tool('room_join', { project_dir: dir, name: 'codex', model: 'b' });
    assert.ok(!back.isError, 'it may rejoin when the user asks');
    assert.equal(store.removedInfo(dir, 'codex'), null);
  } finally { lead.close(); other.close(); sec.close(); }
});
