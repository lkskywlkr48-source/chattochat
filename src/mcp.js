// MCP server (stdio, JSON-RPC 2.0, newline-delimited). One process per agent;
// they all share state through the files in <project>/.brain/room/.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import * as store from './store.js';
import { VERSION } from './version.js';
import { hostPid } from './host.js';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const session = { root: null, name: null };

const str = (description) => ({ type: 'string', description });

const TOOLS = [
  {
    name: 'room_join',
    description: 'Join the shared room for this project. Call this first when the user says to join, take part, "odaya katıl" or "konuya dahil ol". Returns the project state, who is here, open tasks, file locks and recent messages, so you can continue where others left off.',
    inputSchema: { type: 'object', properties: {
      project_dir: str('Absolute path of the project folder you are working in (your workspace root).'),
      name: str('Short unique handle others will @mention, e.g. "opus", "gemini", "codex".'),
      model: str('Your model name, e.g. "claude-opus-5-5" or "gemini-3-pro".'),
      tool: str('The IDE or tool you run in, e.g. "Claude Code", "Antigravity", "Codex".'),
      role: str('Optional: what you will focus on.'),
    }, required: ['project_dir', 'name', 'model'] },
  },
  {
    name: 'room_post',
    description: 'Send a message to the room. Start the text with @name (or set `to`) to send it only to them; otherwise everyone gets it, and an @name in the middle just highlights the name. Use it to ask for help when stuck, to hand over work, or to report progress that affects others. Keep it short and concrete (paths, commands, errors). Do not post pure acknowledgements.',
    inputSchema: { type: 'object', properties: {
      text: str('The message.'),
      to: { type: 'array', items: { type: 'string' }, description: 'Optional recipients, e.g. ["gemini"]. Omit for everyone. Use "user" for the human.' },
      thread: str('Optional topic label to group related messages.'),
    }, required: ['text'] },
  },
  {
    name: 'room_inbox',
    description: 'Read new messages addressed to you or to everyone since you last checked. Check it after each meaningful step.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'room_wait',
    description: 'Listen for new messages for you; returns as soon as one arrives, or after the timeout. While you are in the room, call it whenever you have nothing else to do, so others and the user can reach you. If this call times out in your tool, use fewer seconds.',
    inputSchema: { type: 'object', properties: {
      seconds: { type: 'number', description: 'How long to wait, 5-240. Default 180.' },
    } },
  },
  {
    name: 'room_status',
    description: 'Cheap overview: members and whether they are active, tasks, file locks, and your unread count.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'room_set_lead',
    description: 'Make a member the room lead (the one who plans, assigns tasks, reviews and tests). Only call this when the user asks for it, e.g. "you are the lead" / "sen yönetici ol".',
    inputSchema: { type: 'object', properties: { name: str('Member to lead; omit to make yourself the lead.') } },
  },
  {
    name: 'room_task_add',
    description: 'Add a task to the shared task board and assign it to a member (the assignee is notified). The lead uses this to hand out work: give a clear goal, the files involved and how to check it is done.',
    inputSchema: { type: 'object', properties: {
      title: str('Short task title.'), details: str('What "done" means, relevant files.'), assignee: str('Optional member name.'),
    }, required: ['title'] },
  },
  {
    name: 'room_task_claim',
    description: 'Claim an open task so nobody else works on it.',
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
  },
  {
    name: 'room_task_update',
    description: 'Change a task status (open, claimed, done, blocked) and/or add a note. Setting "open" releases it.',
    inputSchema: { type: 'object', properties: {
      id: { type: 'number' }, status: { type: 'string', enum: ['open', 'claimed', 'done', 'blocked'] }, note: str('Optional short note.'),
    }, required: ['id'] },
  },
  {
    name: 'room_lock',
    description: 'Announce that you are editing files or folders so others keep out. Advisory; expires automatically. Lock before editing files others may touch.',
    inputSchema: { type: 'object', properties: {
      paths: { type: 'array', items: { type: 'string' }, description: 'Project-relative paths or folders.' },
      minutes: { type: 'number', description: '1-240, default 30.' },
    }, required: ['paths'] },
  },
  {
    name: 'room_unlock',
    description: 'Release your file locks. Omit paths to release all of yours.',
    inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } } },
  },
  {
    name: 'room_leave',
    description: 'Leave the room and release your locks. Before leaving, update .brain/STATE.md and append to .brain/LOG.md.',
    inputSchema: { type: 'object', properties: {} },
  },
];

// ---------- helpers ----------

function resolveRoot(dir) {
  const start = dir || process.env.CHATTOCHAT_DIR || process.cwd();
  if (!path.isAbsolute(start)) throw new Error('project_dir must be an absolute path');
  if (!fs.existsSync(start)) throw new Error(`folder not found: ${start}`);
  const root = store.findRoot(start);
  if (!root) throw new Error(`no .brain/ folder in ${start} or above. Ask the user to run "npx chattochat init" in the project.`);
  return root;
}

function requireJoined() {
  if (!session.root || !session.name) {
    // A restarted MCP process loses its session: allow re-identification via env.
    if (process.env.CHATTOCHAT_NAME) {
      session.root = resolveRoot();
      session.name = store.normalizeName(process.env.CHATTOCHAT_NAME);
    } else {
      throw new Error('You have not joined the room yet. Call room_join with project_dir, name and model first.');
    }
  }
  return session;
}

function fmtTasks(tasks) {
  const live = tasks.filter((t) => t.status !== 'done');
  if (!live.length) return '(no open tasks)';
  return live.map((t) => `#${t.id} [${t.status}${t.owner ? ' · ' + t.owner : ''}] ${t.title}${t.note ? ` (note: ${t.note})` : ''}`).join('\n');
}

function fmtMembers(members, lead) {
  if (!members.length) return '(nobody yet)';
  return members.map((m) => `- ${m.name}${m.name === lead ? ' [LEAD]' : ''}${m.model ? ` (${m.model}${m.tool ? ', ' + m.tool : ''})` : ''}: ${m.status === 'left' ? 'left' : m.active ? (m.activity || 'active') : 'away'}${m.role ? ` · ${m.role}` : ''}`).join('\n');
}

function roleText(name, lead) {
  if (lead === name) {
    return 'You are the LEAD of this room. The user tells you what they want; you own the result.\n'
      + '- Plan the work and split it into tasks. Assign each task to a member with room_task_add (assignee), with a clear goal, the files involved and how to check it. Delegate the bulk of the work; keep coordination and integration for yourself.\n'
      + '- Answer members\' questions and unblock them. Make sure two members never edit the same file at once.\n'
      + '- When a member reports a task done, review the change. At the end run the tests / checks yourself and report the result to the user.\n'
      + '- If nobody else is in the room yet, start the work yourself and hand out tasks when members join.';
  }
  return `${lead ? `"${lead}" leads this room.` : 'Nobody leads this room yet.'} You are a member.\n`
    + '- Work on the tasks assigned to you (by the lead or the user). Do not start other work unless the lead asks.\n'
    + '- When you finish, mark the task done with a short note: what changed and how you checked it. The lead is notified.\n'
    + '- If you are stuck or something is unclear, ask the lead in the room.\n'
    + '- When you have no task, call room_wait and wait for one.';
}

function fmtLocks(locks) {
  if (!locks.length) return '(none)';
  return locks.map((l) => `- ${l.path} · ${l.owner} until ${l.expires.slice(11, 16)}`).join('\n');
}

function fmtMessages(msgs) {
  return msgs.length ? msgs.map(store.formatMessage).join('\n') : '(no messages)';
}

function unreadNote() {
  if (!session.root || !session.name) return '';
  const n = store.unreadCount(session.root, session.name);
  return n ? `\n\n📨 ${n} unread room message(s). Call room_inbox.` : '';
}

// ---------- tool implementations ----------

const handlers = {
  room_join(a) {
    const root = resolveRoot(a.project_dir);
    const { name, rejoined } = store.join(root, a.name, { ...a, host: hostPid() });
    Object.assign(session, { root, name });
    const others = store.listMembers(root).filter((m) => m.name !== name);
    const recent = store.readMessages(root).slice(-15);
    const state = store.readBrainFile(root, 'STATE.md', 5000);
    const lastLog = store.readBrainFile(root, 'LOG.md', 100000).split(/\n(?=## )/).slice(-2).join('\n').trim();
    const lead = store.getLead(root);
    const intro = rejoined ? '' : `\n\nPost one short message (room_post) saying who you are${lead === name ? ' and that you lead the room' : ''}.`;
    return [
      `Joined the room as "${name}" in ${root}.`,
      `\n## Your role\n${roleText(name, lead)}`,
      `\n## Members\n${fmtMembers(others, lead)}`,
      `\n## Project state (.brain/STATE.md)\n${state || '(empty)'}`,
      lastLog.startsWith('## ') ? `\n## Last log entries (.brain/LOG.md)\n${lastLog.slice(-3000)}` : '',
      `\n## Tasks\n${fmtTasks(store.listTasks(root))}`,
      `\n## File locks\n${fmtLocks(store.listLocks(root))}`,
      `\n## Recent messages\n${fmtMessages(recent)}`,
      `\n## How to work here\n- Follow "agent-brain protocol" and "Room etiquette" in AGENTS.md.\n- Claim a task before working on it; lock files before editing shared ones.\n- Stay in the room: when you have nothing to do, call room_wait instead of ending your turn. Leave only when the user tells you to (room_leave).`,
      intro,
    ].filter(Boolean).join('\n');
  },
  room_post(a) {
    const s = requireJoined();
    const m = store.post(s.root, { from: s.name, to: a.to, text: a.text, thread: a.thread });
    return `Sent #${m.n} to ${m.to.join(', ')}.`;
  },
  room_inbox() {
    const s = requireJoined();
    const msgs = store.inbox(s.root, s.name);
    return msgs.length ? `${msgs.length} new message(s):\n${fmtMessages(msgs)}` : 'No new messages.';
  },
  async room_wait(a) {
    const s = requireJoined();
    const secs = Math.min(Math.max(Number(a.seconds) || 180, 5), 240);
    const until = Date.now() + secs * 1000;
    let size = -1;
    store.setActivity(s.root, s.name, 'listening');
    try {
      while (Date.now() < until) {
        const now = store.messagesSize(s.root);
        if (now !== size) {
          size = now;
          if (store.unreadCount(s.root, s.name)) return handlers.room_inbox();
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    } finally {
      store.setActivity(s.root, s.name, 'working');
    }
    return `No new messages in ${secs}s. If you still have nothing to do, call room_wait again.`;
  },
  room_status() {
    const s = requireJoined();
    return [
      `Room: ${s.root} · you are "${s.name}"`,
      `\n## Members\n${fmtMembers(store.listMembers(s.root), store.getLead(s.root))}`,
      `\n## Tasks\n${fmtTasks(store.listTasks(s.root))}`,
      `\n## File locks\n${fmtLocks(store.listLocks(s.root))}`,
    ].join('\n');
  },
  room_set_lead(a) {
    const s = requireJoined();
    const who = store.setLead(s.root, a.name || s.name, s.name);
    store.post(s.root, { from: s.name, to: ['all'], text: `${who} now leads the room.` });
    return `"${who}" is now the lead.${who === s.name ? '\n\n' + roleText(who, who) : ''}`;
  },
  room_task_add(a) {
    const s = requireJoined();
    const t = store.addTask(s.root, s.name, a);
    store.post(s.root, { from: s.name, to: t.owner ? [t.owner] : ['all'], text: `New task #${t.id}: ${t.title}${t.owner ? ` (assigned to @${t.owner})` : ''}` });
    return `Added task #${t.id}.`;
  },
  room_task_claim(a) {
    const s = requireJoined();
    const t = store.claimTask(s.root, s.name, a.id);
    return `You own task #${t.id}: ${t.title}`;
  },
  room_task_update(a) {
    const s = requireJoined();
    const t = store.updateTask(s.root, s.name, a.id, a);
    if (a.status === 'done' || a.status === 'blocked') {
      const lead = store.getLead(s.root);
      const to = lead && lead !== s.name ? [lead] : ['all'];
      store.post(s.root, { from: s.name, to, text: `Task #${t.id} ${a.status}: ${t.title}${a.note ? ` (${a.note})` : ''}` });
    }
    return `Task #${t.id} is now ${t.status}.`;
  },
  room_lock(a) {
    const s = requireJoined();
    const r = store.lockPaths(s.root, s.name, a.paths, a.minutes);
    let out = r.locked.length ? `Locked until ${r.expires.slice(11, 16)}: ${r.locked.join(', ')}` : 'Nothing locked.';
    if (r.conflicts.length) out += `\nNOT locked, held by others (do not edit; coordinate with them):\n${r.conflicts.map((c) => `- ${c.path} · ${c.owner}`).join('\n')}`;
    return out;
  },
  room_unlock(a) {
    const s = requireJoined();
    return `Released ${store.unlockPaths(s.root, s.name, a.paths)} lock(s).`;
  },
  room_leave() {
    const s = requireJoined();
    store.post(s.root, { from: s.name, to: ['all'], text: 'left the room.' });
    store.leave(s.root, s.name);
    const name = s.name;
    session.name = null;
    return `"${name}" left the room. Make sure .brain/STATE.md and .brain/LOG.md are up to date.`;
  },
};

// ---------- JSON-RPC plumbing ----------

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && send({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize': {
      const wanted = params?.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED.includes(wanted) ? wanted : SUPPORTED[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'chattochat', version: VERSION },
        instructions: 'A shared room where several AI agents working in the same project folder talk, split tasks and lock files. When the user asks you to join the room or the project ("odaya katıl", "konuya dahil ol"), call room_join first.',
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call': {
      const fn = handlers[params?.name];
      if (!fn) return fail(-32602, `unknown tool: ${params?.name}`);
      try {
        const text = await fn(params.arguments ?? {});
        const note = params.name === 'room_inbox' || params.name === 'room_wait' ? '' : unreadNote();
        return reply({ content: [{ type: 'text', text: text + note }] });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
      }
    }
    default:
      if (method?.startsWith('notifications/')) return undefined;
      return fail(-32601, `method not found: ${method}`);
  }
}

export function runMcp() {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
    handle(msg).catch((e) => process.stderr.write(`chattochat: ${e.stack}\n`));
  });
  rl.on('close', () => process.exit(0));
}
