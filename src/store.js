// File-based store for the room: messages, members, tasks and file locks.
// Everything lives in <project>/.brain/room/ so that any process (one MCP
// server per agent, the web panel, the CLI) can share it without a daemon.
import fs from 'node:fs';
import path from 'node:path';

export const RESERVED = new Set(['all', 'user', 'everyone', 'system']);
export const ACTIVE_MS = 15 * 60 * 1000;
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function brainDir(root) { return path.join(root, '.brain'); }
export function roomDir(root) { return path.join(root, '.brain', 'room'); }

/** Walk up from `start` to the first folder that has a .brain/ directory. */
export function findRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.brain'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function normalizeName(raw) {
  const name = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!NAME_RE.test(name)) {
    throw new Error(`invalid name "${raw}": use 1-32 letters, digits, - or _ (e.g. "opus", "gemini", "codex")`);
  }
  return name;
}

// ---------- low-level file helpers ----------

function ensureRoom(root) {
  if (!fs.existsSync(brainDir(root))) {
    throw new Error(`no .brain/ folder in ${root}. Run "chattochat init" there first.`);
  }
  fs.mkdirSync(roomDir(root), { recursive: true });
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error(`cannot read ${file}: ${e.message}`); }
}

function writeJSON(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
function sleepMs(ms) { Atomics.wait(sleepBuf, 0, 0, ms); }

/** Cross-process mutex using an exclusive mkdir. Stale locks (crashed holder) expire. */
export function withLock(root, fn) {
  ensureRoom(root);
  const lock = path.join(roomDir(root), '.lock');
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { fs.mkdirSync(lock); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 5_000) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
      } catch { continue; }
      if (Date.now() > deadline) throw new Error('room is busy (lock timeout); try again');
      sleepMs(15);
    }
  }
  try { return fn(); }
  finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

const f = (root, name) => path.join(roomDir(root), name);

// ---------- messages ----------

export function readMessages(root, after = 0) {
  let text;
  try { text = fs.readFileSync(f(root, 'messages.jsonl'), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const m = JSON.parse(line); if (m.n > after) out.push(m); } catch { /* skip a torn line */ }
  }
  return out;
}

function lastN(root) {
  const all = readMessages(root);
  return all.length ? all[all.length - 1].n : 0;
}

/** Message size on disk, used by watchers to notice new messages cheaply. */
export function messagesSize(root) {
  try { return fs.statSync(f(root, 'messages.jsonl')).size; } catch { return 0; }
}

export function post(root, { from, to, text, thread }) {
  const sender = from === 'user' ? 'user' : normalizeName(from);
  const body = String(text ?? '').trim();
  if (!body) throw new Error('empty message');
  if (body.length > 8000) throw new Error('message too long (max 8000 characters); write details to a file and link it');
  let recipients = Array.isArray(to) ? to : (to ? String(to).split(/[,\s]+/) : []);
  recipients = recipients.map((r) => String(r).replace(/^@/, '').toLowerCase()).filter(Boolean);
  // Chat convention: a message that *starts* with @name(s) is addressed to them;
  // a mention in the middle of a broadcast only highlights the name.
  const lead = body.match(/^(?:@[a-z0-9][a-z0-9_-]{0,31}[\s,:]*)+/i);
  if (lead) for (const m of lead[0].matchAll(/@([a-z0-9][a-z0-9_-]{0,31})/gi)) recipients.push(m[1].toLowerCase());
  recipients = [...new Set(recipients)].filter((r) => r !== sender);
  if (!recipients.length) recipients = ['all'];
  return withLock(root, () => {
    const msg = { n: lastN(root) + 1, ts: new Date().toISOString(), from: sender, to: recipients, text: body };
    if (thread) msg.thread = String(thread).slice(0, 80);
    fs.appendFileSync(f(root, 'messages.jsonl'), JSON.stringify(msg) + '\n');
    if (sender !== 'user') touchUnlocked(root, sender);
    return msg;
  });
}

export function isFor(msg, name) {
  return msg.from !== name && (msg.to.includes('all') || msg.to.includes(name));
}

/** Unread messages for `name`. Advances the read cursor unless peek is set. */
export function inbox(root, name, { peek = false } = {}) {
  name = normalizeName(name);
  return withLock(root, () => {
    const cursors = readJSON(f(root, 'cursors.json'), {});
    const all = readMessages(root, cursors[name] ?? 0);
    const mine = all.filter((m) => isFor(m, name));
    if (!peek && all.length) { cursors[name] = all[all.length - 1].n; writeJSON(f(root, 'cursors.json'), cursors); }
    touchUnlocked(root, name);
    return mine;
  });
}

export function unreadCount(root, name) {
  const cursors = readJSON(f(root, 'cursors.json'), {});
  return readMessages(root, cursors[name] ?? 0).filter((m) => isFor(m, name)).length;
}

// ---------- members ----------

function touchUnlocked(root, name) {
  const members = readJSON(f(root, 'members.json'), {});
  if (members[name]) { members[name].lastSeen = new Date().toISOString(); writeJSON(f(root, 'members.json'), members); }
}

export function join(root, rawName, { model = '', tool = '', role = '', host = null } = {}) {
  const name = normalizeName(rawName);
  if (RESERVED.has(name)) throw new Error(`"${name}" is reserved; pick another name`);
  return withLock(root, () => {
    const members = readJSON(f(root, 'members.json'), {});
    const now = new Date().toISOString();
    const prev = members[name];
    members[name] = { model: String(model).slice(0, 60), tool: String(tool).slice(0, 60), role: String(role).slice(0, 120),
      joined: prev?.joined ?? now, lastSeen: now, status: 'active', activity: 'working' };
    // The IDE process that hosts this agent; hooks use it to tell which member they belong to.
    if (Number.isInteger(host) && host > 1) {
      for (const m of Object.values(members)) if (m.host === host && m !== members[name]) delete m.host;
      members[name].host = host;
    }
    writeJSON(f(root, 'members.json'), members);
    // The first agent to join leads the room until the user picks someone else.
    const room = readJSON(f(root, 'room.json'), {});
    const leadOk = room.lead && members[room.lead] && members[room.lead].status !== 'left';
    if (!leadOk && room.lead !== name) { room.lead = name; room.leadSetBy = 'first-to-join'; writeJSON(f(root, 'room.json'), room); }
    // A newcomer starts with everything unread except history it gets in the briefing.
    const cursors = readJSON(f(root, 'cursors.json'), {});
    if (cursors[name] === undefined) { cursors[name] = lastN(root); writeJSON(f(root, 'cursors.json'), cursors); }
    return { name, rejoined: Boolean(prev) };
  });
}

/** Who leads the room: plans the work, assigns tasks, reviews and tests. */
export function getLead(root) {
  return readJSON(f(root, 'room.json'), {}).lead || null;
}

export function setLead(root, rawName, by = 'user') {
  const name = normalizeName(rawName);
  return withLock(root, () => {
    const members = readJSON(f(root, 'members.json'), {});
    if (!members[name] || members[name].status === 'left') throw new Error(`"${name}" is not in the room`);
    const room = readJSON(f(root, 'room.json'), {});
    room.lead = name; room.leadSetBy = by;
    writeJSON(f(root, 'room.json'), room);
    return name;
  });
}

/** "working" or "listening" (waiting for messages); shown in the panel. */
export function setActivity(root, rawName, activity) {
  const name = normalizeName(rawName);
  return withLock(root, () => {
    const members = readJSON(f(root, 'members.json'), {});
    if (!members[name]) return;
    members[name].activity = activity;
    members[name].lastSeen = new Date().toISOString();
    writeJSON(f(root, 'members.json'), members);
  });
}

/** The member (not left) whose agent runs inside the given host process. */
export function memberByHost(root, host) {
  if (!Number.isInteger(host) || host <= 1) return null;
  const members = readJSON(f(root, 'members.json'), {});
  const hit = Object.entries(members).find(([, m]) => m.host === host && m.status !== 'left');
  return hit ? hit[0] : null;
}

/** Milliseconds since anything was said in the room. */
export function msSinceLastMessage(root) {
  try { return Date.now() - fs.statSync(f(root, 'messages.jsonl')).mtimeMs; } catch { return Infinity; }
}

export function leave(root, rawName) {
  const name = normalizeName(rawName);
  return withLock(root, () => {
    const members = readJSON(f(root, 'members.json'), {});
    if (members[name]) { members[name].status = 'left'; members[name].activity = ''; members[name].lastSeen = new Date().toISOString(); }
    writeJSON(f(root, 'members.json'), members);
    const locks = readJSON(f(root, 'locks.json'), []).filter((l) => l.owner !== name);
    writeJSON(f(root, 'locks.json'), locks);
    // If the lead leaves, the longest-standing remaining member takes over.
    const room = readJSON(f(root, 'room.json'), {});
    if (room.lead === name) {
      const next = Object.entries(members).filter(([, m]) => m.status !== 'left').sort((a, b) => a[1].joined.localeCompare(b[1].joined))[0];
      room.lead = next ? next[0] : null; room.leadSetBy = 'lead-left';
      writeJSON(f(root, 'room.json'), room);
    }
  });
}

export function listMembers(root) {
  const members = readJSON(f(root, 'members.json'), {});
  const now = Date.now();
  return Object.entries(members).map(([name, m]) => ({
    name, ...m, active: m.status !== 'left' && now - Date.parse(m.lastSeen) < ACTIVE_MS,
  }));
}

// ---------- tasks ----------

const TASK_STATES = new Set(['open', 'claimed', 'done', 'blocked']);

export function listTasks(root) { return readJSON(f(root, 'tasks.json'), []); }

export function addTask(root, by, { title, details = '', assignee = '' }) {
  const author = by === 'user' ? 'user' : normalizeName(by);
  const t = String(title ?? '').trim();
  if (!t) throw new Error('task title is required');
  return withLock(root, () => {
    const tasks = listTasks(root);
    const id = (tasks.reduce((mx, x) => Math.max(mx, x.id), 0) || 0) + 1;
    const owner = assignee ? normalizeName(assignee) : '';
    const task = { id, title: t.slice(0, 200), details: String(details).slice(0, 2000), status: owner ? 'claimed' : 'open',
      owner, createdBy: author, updated: new Date().toISOString() };
    tasks.push(task);
    writeJSON(f(root, 'tasks.json'), tasks);
    return task;
  });
}

export function claimTask(root, rawName, id) {
  const name = normalizeName(rawName);
  return withLock(root, () => {
    const tasks = listTasks(root);
    const task = tasks.find((x) => x.id === Number(id));
    if (!task) throw new Error(`no task #${id}`);
    if (task.status === 'done') throw new Error(`task #${id} is already done`);
    if (task.owner && task.owner !== name && task.status === 'claimed') throw new Error(`task #${id} is already claimed by ${task.owner}`);
    Object.assign(task, { owner: name, status: 'claimed', updated: new Date().toISOString() });
    writeJSON(f(root, 'tasks.json'), tasks);
    return task;
  });
}

export function updateTask(root, by, id, { status, note }) {
  const name = by === 'user' ? 'user' : normalizeName(by);
  return withLock(root, () => {
    const tasks = listTasks(root);
    const task = tasks.find((x) => x.id === Number(id));
    if (!task) throw new Error(`no task #${id}`);
    if (status) {
      if (!TASK_STATES.has(status)) throw new Error(`status must be one of: ${[...TASK_STATES].join(', ')}`);
      task.status = status;
      if (status === 'open') task.owner = '';
    }
    if (note) task.note = String(note).slice(0, 1000);
    task.updated = new Date().toISOString();
    task.updatedBy = name;
    writeJSON(f(root, 'tasks.json'), tasks);
    return task;
  });
}

// ---------- advisory file locks ----------

function liveLocks(root) {
  const now = Date.now();
  return readJSON(f(root, 'locks.json'), []).filter((l) => Date.parse(l.expires) > now);
}

export function listLocks(root) { return liveLocks(root); }

function overlaps(a, b) {
  const na = a.replace(/\/+$/, ''), nb = b.replace(/\/+$/, '');
  return na === nb || na.startsWith(nb + '/') || nb.startsWith(na + '/');
}

/** Lock paths for `minutes`. Returns { locked, conflicts }; conflicting paths are not locked. */
export function lockPaths(root, rawName, paths, minutes = 30) {
  const name = normalizeName(rawName);
  const mins = Math.min(Math.max(Number(minutes) || 30, 1), 240);
  const list = (Array.isArray(paths) ? paths : [paths]).map((p) => String(p).trim().replace(/^\.\//, '')).filter(Boolean);
  if (!list.length) throw new Error('give at least one path');
  return withLock(root, () => {
    let locks = liveLocks(root);
    const expires = new Date(Date.now() + mins * 60_000).toISOString();
    const locked = [], conflicts = [];
    for (const p of list) {
      const other = locks.find((l) => l.owner !== name && overlaps(l.path, p));
      if (other) { conflicts.push({ path: p, owner: other.owner, expires: other.expires }); continue; }
      locks = locks.filter((l) => !(l.owner === name && l.path === p));
      locks.push({ path: p, owner: name, expires });
      locked.push(p);
    }
    writeJSON(f(root, 'locks.json'), locks);
    touchUnlocked(root, name);
    return { locked, conflicts, expires };
  });
}

export function unlockPaths(root, rawName, paths) {
  const name = normalizeName(rawName);
  const list = paths ? (Array.isArray(paths) ? paths : [paths]).map((p) => String(p).replace(/^\.\//, '')) : null;
  return withLock(root, () => {
    const before = liveLocks(root);
    const after = before.filter((l) => l.owner !== name || (list && !list.includes(l.path)));
    writeJSON(f(root, 'locks.json'), after);
    return before.length - after.length;
  });
}

// ---------- briefing for a newcomer ----------

export function readBrainFile(root, file, maxChars = 6000) {
  try {
    const t = fs.readFileSync(path.join(brainDir(root), file), 'utf8');
    return t.length > maxChars ? t.slice(0, maxChars) + '\n…(truncated)' : t;
  } catch { return ''; }
}

export function formatMessage(m) {
  const to = m.to.includes('all') ? '' : ` → ${m.to.join(', ')}`;
  const time = m.ts.slice(11, 16);
  return `#${m.n} ${time} ${m.from}${to}: ${m.text}`;
}
