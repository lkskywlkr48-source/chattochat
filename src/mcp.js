// MCP server (stdio, JSON-RPC 2.0, newline-delimited). All servers share state
// through the files in <project>/.brain/room/. Some IDEs start one server per chat,
// others (Antigravity) send every chat of a window through the same one, so each
// call has to say which agent it comes from.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import * as store from './store.js';
import { VERSION } from './version.js';
import { hostPid } from './host.js';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const sessions = []; // agents that joined through this process: { root, name, chat }
let shared = false;  // more than one agent has used this process
let client = '';     // name of the MCP client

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
      take_over: { type: 'boolean', description: 'Only after "already in the room": true if you are that same chat, or the user says the other chat is closed.' },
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
    name: 'room_discuss',
    description: 'Consult the other members before you act. Required before tasks can be added (kind "plan"). Use "help" as soon as you are stuck and "idea" when a choice matters. Everyone sees it and answers with room_view. Afterwards call room_wait to hear them.',
    inputSchema: { type: 'object', properties: {
      kind: { type: 'string', enum: ['plan', 'idea', 'help', 'invent'], description: 'plan: how to reach a goal; idea: a choice or open question; help: you are stuck; invent: a hard or unsolved problem where the known ways are not enough and the team develops a new one.' },
      topic: str('The goal, question or problem. For a goal from the user, repeat what the user asked. For help: what you tried and the exact error or result.'),
      view: str('Your own idea and its weak points, so the others have something to challenge.'),
      known: str('Only for "invent", required there: the known approaches and where exactly each one breaks. These are off the table as the main idea.'),
      done_when: str('Required for "plan" and "invent": which result means success, and which result means you drop this way.'),
      learned: str('Required for every "plan" or "invent" after the first of a run: what the last round taught you.'),
      progress: { type: 'boolean', description: 'With `learned`: true only if the last round really taught you something new. Be honest; circling wastes the user\'s money.' },
    }, required: ['kind', 'topic', 'view'] },
  },
  {
    name: 'room_checkpoint',
    description: 'Lead only: pause the room and let the user decide whether to go on. Required after a few rounds or a long run; also use it earlier when the work goes in circles or needs a choice only the user can make.',
    inputSchema: { type: 'object', properties: {
      summary: str('At most 10 short lines for a non-technical reader, in the user\'s language: what was tried, what you learned, what turned out wrong, what is still open, and whether going on is worth it and why.'),
    }, required: ['summary'] },
  },
  {
    name: 'room_resume',
    description: 'Pass on the answer the user gave you directly (in your own window or a chat message) while the room is paused or finishing. Never decide this yourself.',
    inputSchema: { type: 'object', properties: {
      choice: { type: 'string', enum: ['continue', 'redirect', 'finish'] },
      user_said: str('The exact words of the user.'),
    }, required: ['choice', 'user_said'] },
  },
  {
    name: 'room_view',
    description: 'Give your view in an open discussion. Think it through yourself first (read the files, try it). Say what is wrong or missing, or propose something better; a bare agreement is refused.',
    inputSchema: { type: 'object', properties: {
      id: { type: 'number', description: 'Discussion number.' },
      stance: { type: 'string', enum: ['agree', 'disagree', 'alternative'] },
      view: str('Your reasons, risks you see, your proposal, and what part you would take.'),
    }, required: ['id', 'stance', 'view'] },
  },
  {
    name: 'room_decide',
    description: 'Close a discussion you opened (or that you lead) with the decision. Only possible after every present member gave a view. If somebody disagrees, talk it through with room_post first.',
    inputSchema: { type: 'object', properties: {
      id: { type: 'number', description: 'Discussion number.' },
      decision: str('What you will do, which points you took from whom, and why other points were not taken.'),
    }, required: ['id', 'decision'] },
  },
  {
    name: 'room_review',
    description: "Check another member's finished task. Really check it: read the result, run it, look for mistakes. You cannot review your own work.",
    inputSchema: { type: 'object', properties: {
      id: { type: 'number', description: 'Task number.' },
      verdict: { type: 'string', enum: ['approve', 'changes'] },
      comment: str('What you checked, how, what you found, and what could be better.'),
    }, required: ['id', 'verdict', 'comment'] },
  },
  {
    name: 'room_set_lead',
    description: 'Make a member the room lead (moderates, takes the final call, reports to the user). Only call this when the user asks for it, e.g. "you are the lead" / "sen yönetici ol".',
    inputSchema: { type: 'object', properties: { name: str('Member to lead; omit to make yourself the lead.') } },
  },
  {
    name: 'room_task_add',
    description: 'Add a task that came out of a decided discussion. Give yourself and the others a fair share. State the goal, the files involved and how to check it is done.',
    inputSchema: { type: 'object', properties: {
      title: str('Short task title.'), details: str('What "done" means, relevant files.'), assignee: str('Optional member name.'),
      discussion: { type: 'number', description: 'The decided discussion this task comes from. Required when others are in the room.' },
    }, required: ['title'] },
  },
  {
    name: 'room_task_claim',
    description: 'Claim an open task so nobody else works on it.',
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
  },
  {
    name: 'room_task_update',
    description: 'Change a task status (open, claimed, done, blocked) and/or add a note. "done" hands it to the others for review; it is finished when one of them approves. "blocked" asks the others for help, so say what you tried. "open" releases it.',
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

for (const t of TOOLS) {
  if (t.name !== 'room_join') t.inputSchema.properties.as = str('Your own name in the room, the one you joined with. Always pass it: several chats may share this connection.');
}

// ---------- helpers ----------

function resolveRoot(dir) {
  const start = dir || process.env.CHATTOCHAT_DIR || process.cwd();
  if (!path.isAbsolute(start)) throw new Error('project_dir must be an absolute path');
  if (!fs.existsSync(start)) throw new Error(`folder not found: ${start}`);
  const root = store.findRoot(start);
  if (!root) throw new Error(`no .brain/ folder in ${start} or above. Ask the user to run "npx chattochat init" in the project.`);
  return root;
}

/** The chat a call comes from: stamped by our Antigravity hook; Claude Code runs one process per chat. */
function chatOf(a) {
  if (a.chat_id) return String(a.chat_id);
  return /^claude/i.test(client) ? `claude-${process.pid}` : '';
}

function forget(s) { const i = sessions.indexOf(s); if (i !== -1) sessions.splice(i, 1); }

function joinRoom(a) {
  const root = resolveRoot(a.project_dir);
  const chat = chatOf(a);
  const { name, rejoined } = store.join(root, a.name, { ...a, host: hostPid(), chat, server: process.pid, takeOver: a.take_over === true });
  for (const s of [...sessions]) if ((s.root === root && s.name === name) || (chat && s.chat === chat)) forget(s);
  const s = { root, name, chat };
  sessions.push(s);
  if (sessions.length > 1) shared = true;
  return { s, rejoined };
}

/** Which agent is calling? Never guesses between several. */
function identify(a) {
  const chat = chatOf(a);
  if (chat) {
    const mine = sessions.find((s) => s.chat === chat) ?? sessions.find((s) => !s.chat && store.memberByChat(s.root, chat) === s.name);
    if (mine) { mine.chat = chat; return mine; }
  }
  // A chat we know cannot speak for an agent that belongs to a different chat.
  const open = sessions.filter((s) => !chat || !s.chat);
  const as = String(a.as ?? '').trim().replace(/^@/, '').toLowerCase();
  if (as) {
    const s = open.find((x) => x.name === as);
    if (s) { if (chat) s.chat = chat; return s; }
  } else if (open.length === 1 && !shared) return open[0];
  else if (open.length) throw new Error('several agents share this connection, so say who you are: repeat the call with `as` set to the name you joined with. Never use another agent\'s name. If you have not joined yet, call room_join with a name of your own.');
  if (!sessions.length && process.env.CHATTOCHAT_NAME) {
    // A restarted MCP process loses its sessions: allow re-identification via env.
    const s = { root: resolveRoot(), name: store.normalizeName(process.env.CHATTOCHAT_NAME), chat };
    sessions.push(s);
    return s;
  }
  throw new Error(`You have not joined the room yet${as ? ` as "${as}"` : ''}. Call room_join with project_dir, name and model first.`);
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

const TEAM = 'This room is a team of equals that thinks together. The user watches the chat and wants to see you consult, challenge and help each other, not one agent handing out orders.\n'
  + '- New goal or question from the user: before doing any work, open room_discuss (kind "plan") with the goal and your own idea. Everyone answers with room_view; then room_decide.\n'
  + '- Give your honest, independent view: look at the files or the problem yourself, name a weakness or a better option. Agree only with a reason.\n'
  + '- Everybody does real work, and everybody checks the work of others. A task is finished only after another member approved it with room_review.\n'
  + '- Hard or unsolved problem: do not just repeat what everyone has already tried and report that it is unsolved. Open room_discuss with kind "invent" (it replaces the plan discussion): list the known ways and where they break, then everyone brings a different idea of their own, for example from another field, a changed representation, or the weakest assumption. Combine the best parts into one new approach and really test it, including a test that could prove it wrong. If it fails, say exactly where it broke and use that for the next round. Use the rounds you have before you call it unsolved, and never claim a solution or novelty you have not verified.\n'
  + `- Work is limited to ${store.MAX_ROUNDS} rounds or ${Math.round(store.MAX_RUN_MS / 60_000)} minutes at a time. Then the lead calls room_checkpoint and everybody waits for the user's decision.\n`
  + '- Be gentle with the user\'s computer: one heavy computation at a time in the whole room. Take room_lock on "cpu" first (3 minutes), wait if somebody holds it, use one core, stop after 2 minutes (e.g. a timeout), then unlock.\n'
  + '- Stuck, unsure, a surprising result, or a choice that matters: ask the others at once with room_discuss (kind "help" or "idea"). Do not struggle alone and do not guess.\n'
  + '- Talk while you work: share findings and doubts with room_post, in the language the user writes in.\n';

function roleText(name, lead) {
  if (lead === name) {
    return `You are the LEAD of this room: the moderator, not the boss.\n${TEAM}`
      + '- As lead you make sure everyone is heard, take the final call when views differ (say whose points you took and why you rejected others), and report to the user. Your own work is reviewed by the others too.\n'
      + '- Never tell a member to just wait. If somebody has no task, ask for their opinion or a second look.\n'
      + '- In the final report say what each member contributed, where you disagreed and what is still unsolved.\n'
      + '- If you are alone in the room, start working and bring members in when they join.';
  }
  return `${lead ? `"${lead}" leads this room (moderates and reports to the user).` : 'Nobody leads this room yet.'} You are a member with an equal say.\n${TEAM}`
    + '- Do not wait for orders: propose ideas, object when you see a problem, offer help to whoever is stuck, review finished work.\n'
    + '- When you truly have nothing to add, call room_wait and listen.';
}

function fmtLocks(locks) {
  if (!locks.length) return '(none)';
  return locks.map((l) => `- ${l.path} · ${l.owner} until ${l.expires.slice(11, 16)}`).join('\n');
}

function fmtMessages(msgs) {
  return msgs.length ? msgs.map(store.formatMessage).join('\n') : '(no messages)';
}

function unreadNote(s) {
  const n = store.unreadCount(s.root, s.name);
  return n ? `\n\n📨 ${n} unread room message(s). Call room_inbox.` : '';
}

function pendingNote(s) {
  const todo = store.pendingFor(s.root, s.name);
  return todo.length ? `\n\nThe others are waiting for you:\n- ${todo.join('\n- ')}` : '';
}

// ---------- tool implementations ----------

const handlers = {
  room_join(a, { root, name }, rejoined) {
    const others = store.listMembers(root).filter((m) => m.name !== name);
    const recent = store.readMessages(root).slice(-15);
    const state = store.readBrainFile(root, 'STATE.md', 5000);
    const lastLog = store.readBrainFile(root, 'LOG.md', 100000).split(/\n(?=## )/).slice(-2).join('\n').trim();
    const lead = store.getLead(root);
    const paused = store.getRun(root).state === 'paused' ? '\n## Paused\nThe room waits for the user\'s decision on the last checkpoint. Start no work: ask the user whether to continue, change direction or finish, then pass the answer on with room_resume.' : '';
    const intro = rejoined ? '' : `\n\nPost one short message (room_post) saying who you are${lead === name ? ' and that you lead the room' : ''}.`;
    return [
      `Joined the room as "${name}" in ${root}.`, // memberForHook() looks for this line in transcripts
      `Pass as: "${name}" in every room tool call.`,
      `\n## Your role\n${roleText(name, lead)}`,
      paused,
      `\n## Members\n${fmtMembers(others, lead)}`,
      `\n## Project state (.brain/STATE.md)\n${state || '(empty)'}`,
      lastLog.startsWith('## ') ? `\n## Last log entries (.brain/LOG.md)\n${lastLog.slice(-3000)}` : '',
      `\n## Tasks\n${fmtTasks(store.listTasks(root))}`,
      `\n## File locks\n${fmtLocks(store.listLocks(root))}`,
      `\n## Recent messages\n${fmtMessages(recent)}`,
      `\n## How to work here\n- Follow "agent-brain protocol" and "Room etiquette" in AGENTS.md.\n- Discuss first, then work; claim a task before working on it; lock files before editing shared ones.\n- Stay in the room: when you have nothing to do, call room_wait instead of ending your turn. Leave when the user tells you to (room_leave). When the room stays quiet, room_wait takes you out by itself: then end your turn.`,
      intro,
    ].filter(Boolean).join('\n');
  },
  room_post(a, s) {
    const m = store.post(s.root, { from: s.name, to: a.to, text: a.text, thread: a.thread });
    return `Sent #${m.n} to ${m.to.join(', ')}.`;
  },
  room_inbox(_, s) {
    const msgs = store.inbox(s.root, s.name);
    return msgs.length ? `${msgs.length} new message(s):\n${fmtMessages(msgs)}` : 'No new messages.';
  },
  async room_wait(a, s) {
    const secs = Math.min(Math.max(Number(a.seconds) || 180, 5), 240);
    const until = Date.now() + secs * 1000;
    let size = -1;
    store.setActivity(s.root, s.name, 'listening');
    for (let i = 0; Date.now() < until; i++) {
      const now = store.messagesSize(s.root);
      if (now !== size) {
        size = now;
        if (store.unreadCount(s.root, s.name)) { store.setActivity(s.root, s.name, 'working'); return handlers.room_inbox(a, s); }
      }
      if (i % 5 === 0 && store.shouldLeave(s.root, s.name)) {
        store.leaveQuiet(s.root, s.name);
        forget(s);
        return 'The room has been quiet and nobody is working, so you have left it to save tokens. Bring .brain/STATE.md up to date if it is not, then end your turn. Do not call room_wait again and do not rejoin until the user asks you to.';
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return `No new messages in ${secs}s. If you still have nothing to do, call room_wait again; when the room stays quiet it takes you out by itself.`;
  },
  room_status(_, s) {
    return [
      `Room: ${s.root} · you are "${s.name}"`,
      `\n## Members\n${fmtMembers(store.listMembers(s.root), store.getLead(s.root))}`,
      `\n## Tasks\n${fmtTasks(store.listTasks(s.root))}`,
      `\n## File locks\n${fmtLocks(store.listLocks(s.root))}`,
    ].join('\n');
  },
  room_set_lead(a, s) {
    const who = store.setLead(s.root, a.name || s.name, s.name);
    store.post(s.root, { from: s.name, to: ['all'], text: `${who} now leads the room.` });
    return `"${who}" is now the lead.${who === s.name ? '\n\n' + roleText(who, who) : ''}`;
  },
  room_task_add(a, s) {
    const t = store.addTask(s.root, s.name, a);
    store.post(s.root, { from: s.name, broadcast: true, text: `New task #${t.id}: ${t.title}${t.owner ? ` (assigned to @${t.owner})` : ''}` });
    return `Added task #${t.id}.`;
  },
  room_task_claim(a, s) {
    const t = store.claimTask(s.root, s.name, a.id);
    return `You own task #${t.id}: ${t.title}`;
  },
  room_task_update(a, s) {
    const t = store.updateTask(s.root, s.name, a.id, a);
    if (a.status === 'done' || a.status === 'blocked') {
      const thread = t.status === 'review' ? 'check' : t.status === 'blocked' ? 'help' : t.unreviewed ? 'unreviewed' : 'done';
      store.post(s.root, { from: s.name, broadcast: true, thread: `${thread} #${t.id}`, text: `${t.title}${a.note ? `\n${a.note}` : ''}` });
    }
    if (t.status === 'review') return `Task #${t.id} now waits for another member to check it. Meanwhile look at what others need, or call room_wait. Do not report it as finished yet.`;
    return `Task #${t.id} is now ${t.status}.`;
  },
  room_discuss(a, s) {
    const d = store.openDiscussion(s.root, s.name, a);
    store.post(s.root, { from: s.name, broadcast: true, thread: `${d.kind} #${d.id}`, text: [d.topic, d.learned, d.known, d.view, d.doneWhen].filter(Boolean).join('\n\n') });
    const who = store.peers(s.root, s.name);
    return `Discussion #${d.id} is open. ${who.length ? `Waiting for the view of: ${who.join(', ')}. Call room_wait now; do not start the work yet.` : 'Nobody else is here right now; you may close it with room_decide.'}`;
  },
  room_checkpoint(a, s) {
    const run = store.pauseRun(s.root, s.name, a.summary);
    store.post(s.root, { from: s.name, to: ['all', 'user'], thread: `checkpoint #${run.n}`, text: run.text });
    return 'The room is paused. Stop your computations, start nothing new and call room_wait for the user\'s decision.';
  },
  room_resume(a, s) {
    if (!String(a.user_said ?? '').trim()) throw new Error('quote what the user said');
    store.resumeRun(s.root, s.name, { choice: a.choice, text: `User: "${String(a.user_said).trim()}"` });
    return a.choice === 'finish' ? 'Passed on.' : 'Passed on. The room works again; a new run starts.';
  },
  room_view(a, s) {
    const d = store.addView(s.root, s.name, a);
    store.post(s.root, { from: s.name, broadcast: true, thread: `${a.stance} #${d.id}`, text: a.view });
    return `Your view is in discussion #${d.id}. ${d.missing.length ? `Still to speak: ${d.missing.join(', ')}.` : `Everyone has spoken; ${d.by} closes it.`} Call room_wait to follow the discussion, and answer if someone replies to you.`;
  },
  room_decide(a, s) {
    const d = store.decideDiscussion(s.root, s.name, a);
    store.post(s.root, { from: s.name, broadcast: true, thread: `decision #${d.id}`, text: d.decision });
    return `Discussion #${d.id} is decided.${d.missing.length ? ` (${d.missing.join(', ')} did not answer in time.)` : ''}${d.kind === 'invent' ? ' Test the new approach for real. If it breaks, post where and why, and open the next "invent" round from there.' : ''}${d.kind === 'plan' || d.kind === 'invent' ? ` Add the tasks with room_task_add, discussion: ${d.id}.` : ''}`;
  },
  room_review(a, s) {
    const t = store.reviewTask(s.root, s.name, a);
    store.post(s.root, { from: s.name, broadcast: true, thread: `${a.verdict === 'approve' ? 'approved' : 'changes'} #${t.id}`, text: t.comment });
    return t.status === 'done' ? `Task #${t.id} is approved and done.` : `Task #${t.id} went back to ${t.owner} with your comments.`;
  },
  room_lock(a, s) {
    const r = store.lockPaths(s.root, s.name, a.paths, a.minutes);
    let out = r.locked.length ? `Locked until ${r.expires.slice(11, 16)}: ${r.locked.join(', ')}` : 'Nothing locked.';
    if (r.conflicts.length) out += `\nNOT locked, held by others (do not edit; coordinate with them):\n${r.conflicts.map((c) => `- ${c.path} · ${c.owner}`).join('\n')}`;
    return out;
  },
  room_unlock(a, s) {
    return `Released ${store.unlockPaths(s.root, s.name, a.paths)} lock(s).`;
  },
  room_leave(_, s) {
    store.post(s.root, { from: s.name, to: ['all'], text: 'left the room.', thread: 'left' });
    store.leave(s.root, s.name);
    forget(s);
    return `"${s.name}" left the room. Make sure .brain/STATE.md and .brain/LOG.md are up to date.`;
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
      client = String(params?.clientInfo?.name ?? '');
      const wanted = params?.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED.includes(wanted) ? wanted : SUPPORTED[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'chattochat', version: VERSION },
        instructions: 'A shared room where several AI agents working in the same project folder talk, consult each other, split tasks, review each other\'s work and lock files. When the user asks you to join the room or the project ("odaya katıl", "konuya dahil ol"), call room_join first.',
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call': {
      const fn = handlers[params?.name];
      if (!fn) return fail(-32602, `unknown tool: ${params?.name}`);
      try {
        const a = params.arguments ?? {};
        const { s, rejoined } = params.name === 'room_join' ? joinRoom(a) : { s: identify(a) };
        let text = await fn(a, s, rejoined);
        if (sessions.includes(s)) text += (params.name === 'room_inbox' || params.name === 'room_wait' ? '' : unreadNote(s)) + pendingNote(s);
        return reply({ content: [{ type: 'text', text }] });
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
