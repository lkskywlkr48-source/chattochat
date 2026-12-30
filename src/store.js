// File-based store for the room: messages, members, tasks and file locks.
// Everything lives in <project>/.brain/room/ so that any process (one MCP
// server per agent, the web panel, the CLI) can share it without a daemon.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RESERVED = new Set(['all', 'user', 'everyone', 'system']);
export const ACTIVE_MS = 15 * 60 * 1000;
// Waiting costs tokens: with nothing said for this long, a waiting agent leaves the room.
export const IDLE_MS = (Number(process.env.CHATTOCHAT_IDLE_MINUTES) || 10) * 60_000;
// Work comes in runs. At the end of a run the agents stop, report and ask the user how to go on.
const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
export const MAX_ROUNDS = num(process.env.CHATTOCHAT_ROUNDS, 3);
export const MAX_RUN_MS = num(process.env.CHATTOCHAT_MINUTES, 45) * 60_000;
const GONE_MS = 60 * 60_000; // not seen for this long: its window was closed
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function brainDir(root) { return path.join(root, '.brain'); }
export function roomDir(root) { return path.join(root, '.brain', 'room'); }

/** Walk up from `start` to the first folder that has a .brain/ directory. */
/**
 * The room belongs to the folder you started in, exactly. A parent's .brain/ is
 * another project's room: never climb up to it.
 */
export function findRoot(start = process.cwd()) {
  const dir = path.resolve(start);
  return fs.existsSync(path.join(dir, '.brain')) ? dir : null;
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

export function post(root, { from, to, text, thread, broadcast = false, exact = false }) {
  const sender = from === 'user' ? 'user' : normalizeName(from);
  const body = String(text ?? '').trim();
  if (!body) throw new Error('empty message');
  if (body.length > 8000) throw new Error('message too long (max 8000 characters); write details to a file and link it');
  let recipients = Array.isArray(to) ? to : (to ? String(to).split(/[,\s]+/) : []);
  recipients = recipients.map((r) => String(r).replace(/^@/, '').toLowerCase()).filter(Boolean);
  // Chat convention: a message that *starts* with @name(s) is addressed to them;
  // a mention in the middle of a broadcast only highlights the name.
  const lead = !exact && body.match(/^(?:@[a-z0-9][a-z0-9_-]{0,31}[\s,:]*)+/i);
  if (lead) for (const m of lead[0].matchAll(/@([a-z0-9][a-z0-9_-]{0,31})/gi)) recipients.push(m[1].toLowerCase());
  recipients = [...new Set(recipients)].filter((r) => r !== sender);
  if (broadcast || !recipients.length) recipients = ['all'];
  return withLock(root, () => {
    const msg = { n: lastN(root) + 1, ts: new Date().toISOString(), from: sender, to: recipients, text: body };
    if (thread) msg.thread = String(thread).slice(0, 80);
    fs.appendFileSync(f(root, 'messages.jsonl'), JSON.stringify(msg) + '\n');
    if (sender !== 'user') touchUnlocked(root, sender);
    return msg;
  });
}

export function isFor(msg, name) {
  // A departure is shown in the chat but must not wake anybody up.
  return msg.thread !== 'left' && msg.from !== name && (msg.to.includes('all') || msg.to.includes(name));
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

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const TAKEN_MS = 5 * 60_000; // a name seen this recently may still be in use

/**
 * One IDE window can run many chats through a single MCP server, so a process
 * does not identify an agent. `chat` is the chat's own id when the IDE tells us,
 * `server` the pid of the MCP server the agent joined through.
 */
export function join(root, rawName, { model = '', tool = '', role = '', host = null, chat = '', server = null, takeOver = false } = {}) {
  const name = normalizeName(rawName);
  if (RESERVED.has(name)) throw new Error(`"${name}" is reserved; pick another name`);
  return withLock(root, () => {
    const members = readJSON(f(root, 'members.json'), {});
    const now = new Date().toISOString();
    const prev = members[name];
    if (!takeOver && prev && prev.status !== 'left' && prev.server && alive(prev.server) && !(chat && prev.chat === chat)
      && Date.now() - Date.parse(prev.lastSeen) < TAKEN_MS) {
      throw new Error(`"${name}" is already in the room from another chat. Join with a different name (e.g. "${name}-2") and tell the user. Only if you are that same chat, or the user says the other one is closed, call room_join again with take_over: true.`);
    }
    // The same chat under a new name: its old name leaves.
    if (chat) for (const [n, m] of Object.entries(members)) if (n !== name && m.chat === chat) { m.status = 'left'; m.activity = ''; delete m.chat; }
    members[name] = { model: String(model).slice(0, 60), tool: String(tool).slice(0, 60), role: String(role).slice(0, 120),
      joined: prev?.joined ?? now, since: now, lastSeen: now, status: 'active', activity: 'working' };
    // The IDE process that hosts this agent; hooks use it to tell which member they belong to.
    if (Number.isInteger(host) && host > 1) members[name].host = host;
    if (chat) members[name].chat = String(chat);
    if (server) members[name].server = server;
    // Agents whose window was closed never said goodbye; don't let them keep the lead.
    for (const m of Object.values(members)) if (m.status !== 'left' && Date.now() - Date.parse(m.lastSeen) > GONE_MS) { m.status = 'left'; m.activity = ''; }
    writeJSON(f(root, 'members.json'), members);
    // Coming into an empty room starts afresh, unless the user still owes an answer.
    const alone = !Object.entries(members).some(([n, m]) => n !== name && m.status !== 'left' && Date.now() - Date.parse(m.lastSeen) < ACTIVE_MS);
    if (alone && getRun(root).state !== 'paused') writeJSON(f(root, 'run.json'), { n: getRun(root).n });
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
    if (activity === 'listening' && members[name].activity !== 'listening') members[name].listeningSince = new Date().toISOString();
    members[name].activity = activity;
    members[name].lastSeen = new Date().toISOString();
    writeJSON(f(root, 'members.json'), members);
  });
}

/** The member (not left) that a chat id belongs to, or null. */
export function memberByChat(root, chat) {
  const hit = chat && Object.entries(readJSON(f(root, 'members.json'), {})).find(([, m]) => m.chat === chat && m.status !== 'left');
  return hit ? hit[0] : null;
}

/** Name under which a chat last joined this room, read from the IDE's transcript; undefined if there is no transcript. */
function nameInTranscript(root, file) {
  let text;
  try { text = fs.readFileSync(String(file).replace(/^~(?=\/)/, os.homedir()), 'utf8'); } catch { return undefined; }
  const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
  let name = null;
  for (const m of text.matchAll(/Joined the room as \\*"([a-z0-9][a-z0-9_-]{0,31})\\*" in ([^"]+?)\.\\+n/g)) if (real(m[2]) === real(root)) name = m[1];
  return name;
}

/**
 * Which member a hook belongs to. Hosts with one process per chat are matched by
 * process. When the IDE names the chat, only that chat's own member will do: the
 * other chats of the same window share the process.
 */
export function memberForHook(root, { host, chat, transcript }) {
  const known = memberByChat(root, chat);
  if (known) return known;
  if (!Number.isInteger(host) || host <= 1) return null;
  const here = Object.entries(readJSON(f(root, 'members.json'), {})).filter(([, m]) => m.host === host && m.status !== 'left');
  if (!chat) return here.sort((a, b) => b[1].since.localeCompare(a[1].since))[0]?.[0] ?? null;
  const unbound = here.filter(([, m]) => !m.chat).map(([n]) => n);
  if (!unbound.length) return null;
  const name = nameInTranscript(root, transcript);
  if (name === undefined) return unbound.length === 1 ? unbound[0] : null;
  if (!unbound.includes(name)) return null;
  withLock(root, () => {
    const members = readJSON(f(root, 'members.json'), {});
    if (members[name] && !members[name].chat) { members[name].chat = chat; writeJSON(f(root, 'members.json'), members); }
  });
  return name;
}

/** True when `name` has nothing to wait for: a quiet room and nobody else at work. */
export function shouldLeave(root, name) {
  const members = readJSON(f(root, 'members.json'), {});
  const me = members[name];
  if (!me || me.status === 'left') return false;
  const age = (ts) => (ts ? Date.now() - Date.parse(ts) : Infinity);
  const last = readMessages(root).filter((m) => m.thread !== 'left').at(-1);
  if (Math.min(age(last?.ts), age(me.since ?? me.joined), me.activity === 'listening' ? age(me.listeningSince) : Infinity) < IDLE_MS) return false;
  // Someone in the middle of a task may be running one long command, so wait longer for them.
  const busy = new Set(listTasks(root).filter((t) => t.status === 'claimed').map((t) => t.owner));
  return !Object.entries(members).some(([n, m]) => n !== name && m.status !== 'left' && m.activity === 'working'
    && age(m.lastSeen) < (busy.has(n) ? 3 : 1) * IDLE_MS);
}

/** Leave because the room went quiet. */
export function leaveQuiet(root, name) {
  post(root, { from: name, text: `left the room (nothing new for ${Math.round(IDLE_MS / 60_000)} minutes).`, thread: 'left', broadcast: true });
  leave(root, name);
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

// ---------- calling agents in and sending them out ----------

/** The room's standing security expert: whoever joins under this name gets the security role. */
export const SECURITY = 'guvenlikci';

function mayManage(root, by) {
  if (by === 'user') return 'user';
  const who = normalizeName(by);
  if (getLead(root) !== who) throw new Error('only the lead (or the user) can call agents in or send them out');
  return who;
}

/** Ask an agent to come to the room. The user is told too, since the user opens it. */
export function invite(root, by, rawName, reason = '', model = '') {
  const from = mayManage(root, by);
  const name = normalizeName(rawName);
  if (RESERVED.has(name)) throw new Error(`"${name}" is reserved`);
  if (name === from) throw new Error('you are already in the room');
  const m = readJSON(f(root, 'members.json'), {})[name];
  const here = m && m.status !== 'left' && Date.now() - Date.parse(m.lastSeen) < ACTIVE_MS;
  const why = String(reason ?? '').trim();
  const text = here
    ? `@${name} you are needed${why ? `: ${why}` : '.'}`
    : `Calling "${name}" to the room${why ? `: ${why}` : '.'}\nUser: open it in your IDE${model ? ` with the model ${model}` : ''} and say "join the room, your name is ${name}".`;
  const msg = post(root, { from, to: here ? [name] : [name, 'user'], text, thread: 'invite', exact: true });
  return { name, here, n: msg.n };
}

/** Send a member out. It learns on its next room call and stops. */
export function remove(root, by, rawName, reason = '') {
  const from = mayManage(root, by);
  const name = normalizeName(rawName);
  if (name === from) throw new Error('to leave yourself, call room_leave');
  const m = readJSON(f(root, 'members.json'), {})[name];
  if (!m || m.status === 'left') throw new Error(`"${name}" is not in the room`);
  leave(root, name);
  withLock(root, () => {
    const members = readJSON(f(root, 'members.json'), {});
    members[name].removed = { by: from, ts: new Date().toISOString(), reason: String(reason ?? '').trim().slice(0, 300) };
    writeJSON(f(root, 'members.json'), members);
  });
  const why = String(reason ?? '').trim();
  post(root, { from, to: ['all'], thread: 'removed', text: `${name} was sent out of the room${why ? `: ${why}` : '.'}` });
  return name;
}

/** Why `name` was sent out, or null if it was not. */
export function removedInfo(root, name) {
  const m = readJSON(f(root, 'members.json'), {})[name];
  return m && m.status === 'left' && m.removed ? m.removed : null;
}

export function listMembers(root) {
  const members = readJSON(f(root, 'members.json'), {});
  const now = Date.now();
  return Object.entries(members).map(([name, m]) => ({
    name, ...m, active: m.status !== 'left' && now - Date.parse(m.lastSeen) < ACTIVE_MS,
  }));
}

// ---------- tasks ----------

const TASK_STATES = new Set(['open', 'claimed', 'review', 'done', 'blocked']);

export function listTasks(root) { return readJSON(f(root, 'tasks.json'), []); }

export function addTask(root, by, { title, details = '', assignee = '', discussion, advisors = false }) {
  const author = by === 'user' ? 'user' : normalizeName(by);
  const t = String(title ?? '').trim();
  if (!t) throw new Error('task title is required');
  return withLock(root, () => {
    const tasks = listTasks(root);
    if (author !== 'user') checkRun(root);
    // Agents agree on a plan before anyone gets work. The user may add tasks freely.
    if (author !== 'user' && (advisors || peers(root, author).length)) checkPlan(root, tasks, discussion);
    const id = (tasks.reduce((mx, x) => Math.max(mx, x.id), 0) || 0) + 1;
    const owner = assignee ? normalizeName(assignee) : '';
    const task = { id, title: t.slice(0, 200), details: String(details).slice(0, 2000), status: owner ? 'claimed' : 'open',
      owner, createdBy: author, updated: new Date().toISOString() };
    if (discussion) task.discussion = Number(discussion);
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
    checkRun(root);
    const plan = listDiscussions(root).find((d) => d.id === task.discussion);
    if (plan) checkObjections(plan);
    if (task.status === 'review') throw new Error(`task #${id} is waiting for review; use room_task (action review)`);
    if (task.owner && task.owner !== name && task.status === 'claimed') throw new Error(`task #${id} is already claimed by ${task.owner}`);
    Object.assign(task, { owner: name, status: 'claimed', updated: new Date().toISOString() });
    writeJSON(f(root, 'tasks.json'), tasks);
    return task;
  });
}

export function updateTask(root, by, id, { status, note, advisors = false }) {
  const name = by === 'user' ? 'user' : normalizeName(by);
  return withLock(root, () => {
    const tasks = listTasks(root);
    const task = tasks.find((x) => x.id === Number(id));
    if (!task) throw new Error(`no task #${id}`);
    if (status) {
      if (!TASK_STATES.has(status)) throw new Error(`status must be one of: ${[...TASK_STATES].join(', ')}`);
      if (status === 'done' && name !== 'user' && task.status !== 'done') finish(root, task, name, advisors);
      else task.status = status;
      if (status === 'open') task.owner = '';
    }
    if (note) task.note = String(note).slice(0, 1000);
    task.updated = new Date().toISOString();
    task.updatedBy = name;
    writeJSON(f(root, 'tasks.json'), tasks);
    return task;
  });
}

// ---------- working as a team: discussions and peer review ----------

const VIEW_WAIT_MS = 5 * 60_000;    // how long a decision waits for a silent member
const REVIEW_WAIT_MS = 10 * 60_000; // how long finished work waits for a reviewer
const MIN_WORDS = 6;                // "ok" is not an opinion

/** Other members who are here and awake. */
export function peers(root, name) {
  return listMembers(root).filter((m) => m.name !== name && m.active && m.activity !== 'idle').map((m) => m.name);
}

export function listDiscussions(root) { return readJSON(f(root, 'discussions.json'), []); }

function substance(text, what) {
  const t = String(text ?? '').trim();
  if (t.split(/\s+/).length < MIN_WORDS) throw new Error(`${what} needs substance: give your reasons, in at least a full sentence`);
  if (t.length > 6000) throw new Error(`${what} is too long (max 6000 characters)`);
  return t;
}

function findDiscussion(list, id) {
  const d = list.find((x) => x.id === Number(id));
  if (!d) throw new Error(`no discussion #${id}`);
  if (d.status !== 'open') throw new Error(`discussion #${id} is already decided`);
  return d;
}

const missingViews = (root, d) => [...new Set([...peers(root, d.by), ...(d.asked ?? [])])].filter((p) => !d.views.some((v) => v.by === p));

export function openDiscussion(root, by, { kind = 'plan', topic, view, known, done_when, learned, progress }) {
  const name = normalizeName(by);
  if (!['plan', 'idea', 'help', 'invent'].includes(kind)) throw new Error('kind must be one of: plan, idea, help, invent');
  const t = String(topic ?? '').trim();
  if (!t) throw new Error('topic is required');
  const v = substance(view, 'your own view');
  // A new way starts from an honest list of the old ones, so nobody just repeats them.
  const k = kind === 'invent' ? substance(known, '`known` (the approaches already tried by others or by you, and where each one breaks)') : '';
  const round = kind === 'plan' || kind === 'invent';
  const goal = round ? substance(done_when, '`done_when` (which result means success, and which result means dropping this way)') : '';
  return withLock(root, () => {
    const list = listDiscussions(root);
    checkRun(root);
    let lesson = '';
    if (round) {
      const run = getRun(root);
      if (runLimit(root)) throw new Error(`${runLimit(root)} No new round now. Finish the running step, then the lead calls room_checkpoint so the user can decide.`);
      if (run.rounds) {
        lesson = substance(learned, '`learned` (what the last round taught you that you did not know before)');
        if (typeof progress !== 'boolean') throw new Error('say honestly with `progress` (true or false) whether the last round taught you something new');
      }
      const stuck = run.rounds && !progress ? (run.stuck || 0) + 1 : 0;
      const stop = stuck >= 2;
      writeJSON(f(root, 'run.json'), { ...run, state: 'running', started: run.started || new Date().toISOString(), rounds: run.rounds + (stop ? 0 : 1), stuck });
      if (stop) throw new Error('two rounds in a row brought nothing new. Do not go in circles: the lead calls room_checkpoint so the user can decide.');
    }
    const d = { id: list.length + 1, kind, ...(goal && { doneWhen: goal }), ...(lesson && { learned: lesson }), topic: t.slice(0, 1500), by: name, view: v, ...(k && { known: k }), views: [], status: 'open', created: new Date().toISOString() };
    list.push(d);
    writeJSON(f(root, 'discussions.json'), list);
    return d;
  });
}

export function addView(root, by, { id, stance, view }) {
  const name = normalizeName(by);
  if (!['agree', 'disagree', 'alternative'].includes(stance)) throw new Error('stance must be one of: agree, disagree, alternative');
  const v = substance(view, 'your view (say why)');
  return withLock(root, () => {
    const list = listDiscussions(root);
    const d = findDiscussion(list, id);
    d.views.push({ by: name, stance, text: v, ts: new Date().toISOString() });
    writeJSON(f(root, 'discussions.json'), list);
    return { ...d, missing: missingViews(root, d) };
  });
}

export function decideDiscussion(root, by, { id, decision }) {
  const name = normalizeName(by);
  const text = substance(decision, 'the decision');
  return withLock(root, () => {
    const list = listDiscussions(root);
    const d = findDiscussion(list, id);
    // Everyone gives an opinion; the lead weighs them and takes the final call.
    const lead = getLead(root);
    if (lead && lead !== name && peers(root, name).includes(lead)) throw new Error(`the lead (${lead}) takes the final decision on discussion #${id}. Give your view and call room_wait`);
    if (!lead && d.by !== name) throw new Error(`only ${d.by} can close discussion #${id}`);
    const missing = missingViews(root, d);
    if (missing.length && Date.now() - Date.parse(d.created) < VIEW_WAIT_MS) {
      throw new Error(`still waiting for the view of ${missing.join(', ')} on discussion #${id}. Call room_wait; do not decide or start without them`);
    }
    Object.assign(d, { status: 'decided', decision: text, decidedBy: name, decided: new Date().toISOString() });
    writeJSON(f(root, 'discussions.json'), list);
    return { ...d, missing };
  });
}

/** A task needs a plan everyone discussed. A plan whose tasks are all done is used up. */
function checkPlan(root, tasks, id) {
  const how = 'Open one with room_discuss (kind "plan"), hear everyone, close it with room_discuss (action decide), then pass its id as `discussion`.';
  if (!id) throw new Error(`the team has not discussed this work. ${how}`);
  const d = listDiscussions(root).find((x) => x.id === Number(id));
  if (!d) throw new Error(`no discussion #${id}. ${how}`);
  if (d.status !== 'decided') throw new Error(`discussion #${id} is still open: hear everyone and close it with room_discuss (action decide) first`);
  checkObjections(d);
  const used = tasks.filter((t) => t.discussion === d.id);
  if (used.length && used.every((t) => t.status === 'done')) throw new Error(`all work from discussion #${id} is finished; new work needs a new discussion. ${how}`);
}

/** "done" from an agent means "ready for another member to check" while someone is here to check it. */
function finish(root, task, name, advisors) {
  if (!task.owner) task.owner = name;
  const waited = task.status === 'review' && Date.now() - Date.parse(task.reviewSince) > REVIEW_WAIT_MS;
  if ((!advisors && !peers(root, task.owner).length) || waited) { task.status = 'done'; task.unreviewed = true; return; }
  if (task.status !== 'review') task.reviewSince = new Date().toISOString();
  task.status = 'review';
}

export function reviewTask(root, by, { id, verdict, comment }) {
  const name = normalizeName(by);
  if (!['approve', 'changes'].includes(verdict)) throw new Error('verdict must be "approve" or "changes"');
  const text = substance(comment, 'a review (what you checked, how, and what you found)');
  return withLock(root, () => {
    const tasks = listTasks(root);
    const task = tasks.find((x) => x.id === Number(id));
    if (!task) throw new Error(`no task #${id}`);
    if (task.status !== 'review') throw new Error(`task #${id} is not waiting for review (it is ${task.status})`);
    if (task.owner === name) throw new Error('you cannot review your own work; another member must check it');
    task.status = verdict === 'approve' ? 'done' : 'claimed';
    Object.assign(task, { reviewer: name, updated: new Date().toISOString(), updatedBy: name });
    writeJSON(f(root, 'tasks.json'), tasks);
    return { ...task, comment: text };
  });
}

// ---------- objecting to the lead's decision ----------

const unanswered = (d) => (d.objections ?? []).filter((o) => !o.answer);

function checkObjections(d) {
  const open = unanswered(d);
  if (open.length) throw new Error(`${open.map((o) => o.by).join(', ')} objected to the decision on discussion #${d.id}. No work from it until the lead answers with room_discuss (action answer).`);
}

/**
 * The lead does not have the last word unchallenged: a member who sees a real
 * problem objects once. Objecting again after the answer hands it to the user.
 */
export function object(root, by, { id, view }) {
  const name = normalizeName(by);
  const text = substance(view, 'your objection (what breaks, and what you would do instead)');
  return withLock(root, () => {
    checkRun(root);
    const list = listDiscussions(root);
    const d = list.find((x) => x.id === Number(id));
    if (!d) throw new Error(`no discussion #${id}`);
    if (d.status !== 'decided') throw new Error(`discussion #${id} is still open: give your view (action view)`);
    if (d.decidedBy === name) throw new Error('you took this decision; change it by answering an objection');
    const tasks = listTasks(root).filter((t) => t.discussion === d.id);
    if (tasks.length && tasks.every((t) => t.status === 'done')) throw new Error(`the work from discussion #${id} is finished; open a new discussion`);
    const mine = (d.objections ?? []).filter((o) => o.by === name);
    if (mine.some((o) => !o.answer)) throw new Error('your objection is not answered yet. Call room_wait');
    if (mine.length > 1 || mine[0]?.escalated) throw new Error('this already went to the user; follow their answer');
    if (mine.length) {
      mine[0].escalated = true;
      writeJSON(f(root, 'discussions.json'), list);
      const run = getRun(root);
      writeJSON(f(root, 'run.json'), { ...run, n: run.n + 1, state: 'paused', paused: new Date().toISOString() });
      const short = (s) => s.replace(/\s+/g, ' ').slice(0, 300);
      return { escalated: true, n: run.n + 1, id: d.id, text: `${name} and ${d.decidedBy} disagree on discussion #${d.id}.\nDecision: ${short(d.decision)}\n${name}: ${short(text)}\nContinue keeps the decision. Change direction to say otherwise.` };
    }
    d.objections = [...(d.objections ?? []), { by: name, text, ts: new Date().toISOString() }];
    writeJSON(f(root, 'discussions.json'), list);
    return { id: d.id, decidedBy: d.decidedBy };
  });
}

/** The lead answers every open objection, keeping the decision or changing it. */
export function answerObjection(root, by, { id, view, decision }) {
  const name = normalizeName(by);
  const text = substance(view, 'your answer (why you keep or change the decision)');
  const changed = String(decision ?? '').trim() ? substance(decision, 'the new decision') : '';
  return withLock(root, () => {
    const list = listDiscussions(root);
    const d = list.find((x) => x.id === Number(id));
    if (!d) throw new Error(`no discussion #${id}`);
    const lead = getLead(root);
    if (name !== d.decidedBy && name !== lead) throw new Error(`the lead (${lead || d.decidedBy}) answers objections`);
    const open = unanswered(d);
    if (!open.length) throw new Error(`no open objection on discussion #${id}`);
    for (const o of open) o.answer = text;
    if (changed) d.decision = changed;
    writeJSON(f(root, 'discussions.json'), list);
    return { id: d.id, changed, objectors: open.map((o) => o.by) };
  });
}

/** What the others are waiting for from this member. */
export function pendingFor(root, name) {
  const out = [];
  const run = getRun(root);
  if (run.state === 'paused') return out; // the user's turn
  if (run.state === 'finishing') return [getLead(root) === name
    ? 'The user wants to finish: start no new work. Bring .brain/STATE.md and LOG.md up to date, post the final report (plain words, honest about what is unsolved), then call room_leave and end your turn.'
    : 'The user wants to finish: start no new work. Post anything the lead still needs, release your locks, call room_leave and end your turn.'];
  if (getLead(root) === name) {
    const limit = runLimit(root);
    const last = listDiscussions(root).filter((d) => d.kind === 'plan' || d.kind === 'invent').at(-1);
    const work = last ? listTasks(root).filter((t) => t.discussion === last.id) : [];
    const over = Date.now() - Date.parse(run.started) >= MAX_RUN_MS || run.stuck >= 2;
    if (limit && (over || (work.length && work.every((t) => t.status === 'done')))) out.push(`${limit} Let the others finish their running step, then call room_checkpoint.`);
  }
  for (const d of listDiscussions(root).filter((x) => x.status === 'open')) {
    if (d.by !== name && !d.views.some((v) => v.by === name)) out.push(`Give your view on discussion #${d.id} (${d.kind}, by ${d.by}) with room_view: ${d.topic.slice(0, 200)}`);
    else if (d.by === name && !missingViews(root, d).length) out.push(`Everyone has spoken on discussion #${d.id}: answer their points and close it with room_discuss (action decide).`);
  }
  for (const d of listDiscussions(root).filter((x) => unanswered(x).length && (x.decidedBy === name || getLead(root) === name))) {
    out.push(`Answer the objection of ${unanswered(d).map((o) => o.by).join(', ')} on discussion #${d.id} with room_discuss (action answer): ${unanswered(d)[0].text.slice(0, 200)}`);
  }
  for (const t of listTasks(root).filter((x) => x.status === 'review' && x.owner !== name)) out.push(`Check ${t.owner}'s work on task #${t.id} (${t.title}) with room_task (action review).`);
  return out;
}

// ---------- advisors (see advisor.js) ----------

const MAX_ASKS = num(process.env.CHATTOCHAT_ASKS, 8); // advisor calls per run cost money

/** Note that an advisor was called, so a decision waits for it. */
export function startAsk(root, name, { discussion, task, byUser = false }) {
  return withLock(root, () => {
    // The user's own questions are not held back by the pause or the agents' limit.
    if (!byUser) checkRun(root);
    const run = getRun(root);
    if (!byUser && (run.asks || 0) >= MAX_ASKS) throw new Error(`this run already called advisors ${MAX_ASKS} times. Decide with what you have, or the lead calls room_checkpoint.`);
    const list = listDiscussions(root);
    const d = discussion ? findDiscussion(list, discussion) : null;
    const t = task ? listTasks(root).find((x) => x.id === Number(task)) : null;
    if (task && t?.status !== 'review') throw new Error(`task #${task} is not waiting for review`);
    if (d) { d.asked = [...new Set([...(d.asked ?? []), name])]; writeJSON(f(root, 'discussions.json'), list); }
    if (!byUser) writeJSON(f(root, 'run.json'), { ...run, asks: (run.asks || 0) + 1 });
    return { d, t };
  });
}

/** Put an advisor's answer (or failure) into the room, as a view or a review when asked for one. */
export function finishAsk(root, name, by, { discussion, task, answer = '', error = '' }) {
  const mark = answer.match(/^\W*(STANCE|VERDICT)\W+(agree|disagree|alternative|approve|changes)\W*$/im);
  const word = mark?.[2].toLowerCase();
  const text = (mark ? answer.replace(mark[0], '') : answer).trim().slice(0, 5500);
  let thread;
  if (!error) {
    try {
      if (discussion) { const stance = ['agree', 'disagree'].includes(word) ? word : 'alternative'; addView(root, name, { id: discussion, stance, view: text }); thread = `${stance} #${discussion}`; }
      else if (task && (word === 'approve' || word === 'changes')) { reviewTask(root, name, { id: task, verdict: word, comment: text }); thread = `${word === 'approve' ? 'approved' : 'changes'} #${task}`; }
    } catch { /* decided or reviewed meanwhile: the answer still reaches the asker */ }
  }
  if (discussion && (error || !thread)) {
    withLock(root, () => {
      const list = listDiscussions(root);
      const d = list.find((x) => x.id === Number(discussion));
      if (d?.asked) { d.asked = d.asked.filter((n) => n !== name); writeJSON(f(root, 'discussions.json'), list); }
    });
  }
  const lead = getLead(root);
  const to = by === 'user' && lead ? ['user', lead] : [by];
  post(root, error
    ? { from: name, to, text: `could not answer: ${error.slice(0, 500)}` }
    : { from: name, ...(thread ? { broadcast: true, thread } : { to }), text: text || '(empty answer)' });
}

// ---------- runs: stop now and then and ask the user ----------

/** { n, state: idle|running|paused|finishing, started, rounds, stuck } */
export function getRun(root) { return { n: 0, state: 'idle', rounds: 0, stuck: 0, ...readJSON(f(root, 'run.json'), {}) }; }

/** Why no new round may start, or '' when it may. */
export function runLimit(root) {
  const run = getRun(root);
  if (run.state !== 'running') return '';
  if (run.stuck >= 2) return 'Two rounds in a row brought nothing new.';
  if (run.rounds >= MAX_ROUNDS) return `This run had its ${MAX_ROUNDS} rounds.`;
  if (Date.now() - Date.parse(run.started) >= MAX_RUN_MS) return `This run has taken ${Math.round(MAX_RUN_MS / 60_000)} minutes.`;
  return '';
}

function checkRun(root) {
  const { state } = getRun(root);
  if (state === 'paused') throw new Error('the room is paused until the user decides. Call room_wait. If the user answered you directly, pass it on with room_checkpoint (action resume).');
  if (state === 'finishing') throw new Error('the user wants to finish: no new work. Post the final report and call room_leave. Only if the user gave a new goal since, pass it on with room_checkpoint (action resume).');
}

export function pauseRun(root, by, summary) {
  const name = normalizeName(by);
  const text = substance(summary, 'the summary');
  if (text.length > 1800 || text.split('\n').filter((l) => l.trim()).length > 12) throw new Error('too long for the user: at most 10 short lines in plain words');
  return withLock(root, () => {
    const run = getRun(root), lead = getLead(root);
    if (run.state === 'paused') throw new Error('the room is already paused; call room_wait');
    if (lead && lead !== name && peers(root, name).includes(lead)) throw new Error(`the lead (${lead}) writes the checkpoint`);
    const next = { ...run, n: run.n + 1, state: 'paused', paused: new Date().toISOString() };
    writeJSON(f(root, 'run.json'), next);
    return { ...next, text };
  });
}

const RESUME = {
  continue: () => `Continue the way you were going: another ${MAX_ROUNDS} rounds at most.`,
  redirect: (t) => t,
  finish: () => 'Finish now. The lead posts a final report in plain words; then everyone leaves the room.',
};

/** The user's answer to a checkpoint. */
export function resumeRun(root, by, { choice, text = '' }) {
  if (!Object.hasOwn(RESUME, choice)) throw new Error('choice must be one of: continue, redirect, finish');
  const extra = String(text).trim();
  if (choice === 'redirect' && !extra) throw new Error('say what should change');
  const run = withLock(root, () => {
    const cur = getRun(root);
    if (cur.state !== 'paused' && !(cur.state === 'finishing' && choice !== 'finish')) throw new Error('the room is not paused');
    const next = { n: cur.n, state: choice === 'finish' ? 'finishing' : 'running', started: new Date().toISOString(), rounds: 0, stuck: 0 };
    writeJSON(f(root, 'run.json'), next);
    return next;
  });
  const body = RESUME[choice](extra) + (choice !== 'redirect' && extra ? `\n${extra}` : '');
  post(root, { from: by, broadcast: true, thread: `${choice} #${run.n}`, text: body });
  return run;
}

// ---------- starting over ----------

/**
 * Empty the room for a fresh start: messages, tasks, discussions and the run.
 * The old files move to room/archive/<time>/; the .brain/*.md memory is untouched.
 * One marker message stays, so message numbers (and everybody's read position)
 * keep counting up and agents that are still here learn what happened.
 */
export function clearRoom(root) {
  return withLock(root, () => {
    const n = lastN(root) + 1;
    const archive = f(root, path.join('archive', new Date().toISOString().replace(/[:.]/g, '-')));
    fs.mkdirSync(archive, { recursive: true });
    for (const name of ['messages.jsonl', 'tasks.json', 'discussions.json']) {
      if (fs.existsSync(f(root, name))) fs.copyFileSync(f(root, name), path.join(archive, name));
    }
    const all = Object.entries(readJSON(f(root, 'members.json'), {}));
    const here = Object.fromEntries(all.filter(([, m]) => m.status !== 'left' && Date.now() - Date.parse(m.lastSeen) < GONE_MS));
    const cursors = readJSON(f(root, 'cursors.json'), {});
    const room = readJSON(f(root, 'room.json'), {});
    if (!here[room.lead]) {
      room.lead = Object.keys(here).sort((a, b) => here[a].joined.localeCompare(here[b].joined))[0] ?? null;
      room.leadSetBy = 'cleared';
    }
    writeJSON(f(root, 'tasks.json'), []);
    writeJSON(f(root, 'discussions.json'), []);
    writeJSON(f(root, 'run.json'), { n: getRun(root).n });
    writeJSON(f(root, 'locks.json'), liveLocks(root).filter((l) => here[l.owner]));
    writeJSON(f(root, 'members.json'), here);
    writeJSON(f(root, 'cursors.json'), Object.fromEntries(Object.entries(cursors).filter(([name]) => here[name])));
    writeJSON(f(root, 'room.json'), room);
    const marker = { n, ts: new Date().toISOString(), from: 'user', to: ['all'], thread: 'cleared',
      text: 'I cleared the room. The earlier messages, tasks and discussions no longer count: stop work that belongs to them, then call room_wait for my next message.' };
    const tmp = f(root, `messages.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(marker) + '\n');
    fs.renameSync(tmp, f(root, 'messages.jsonl'));
    return { archive };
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
  return `#${m.n} ${time} ${m.from}${to}${m.thread ? ` [${m.thread}]` : ''}: ${m.text}`;
}
