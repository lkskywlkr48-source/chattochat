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
import { createBrain } from './init.js';
import { ask, available, ROLES, EFFORTS } from './advisor.js';
import { readConfig } from './providers.js';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const sessions = []; // agents that joined through this process: { root, name, chat }
let shared = false;  // more than one agent has used this process
let client = '';     // name of the MCP client

const str = (description) => ({ type: 'string', description });

const num = (description) => ({ type: 'number', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required } });

// Every agent reads this list on every turn: keep it small.
const TOOLS = [
  tool('room_join', 'Join the project\'s shared room. Call first when the user says "join the room", "odaya katıl" or "konuya dahil ol". Returns state, members, tasks and recent messages.', {
    project_dir: str('Absolute path of the folder the user started you in (your workspace root, not a parent).'), name: str('Short unique handle, e.g. "opus", "gemini".'), model: str('Your model name.'),
    tool: str('Your IDE or tool.'), take_over: { type: 'boolean', description: 'Only after "already in the room".' },
  }, ['project_dir', 'name', 'model']),
  tool('room_post', 'Send a message. "@name" at the start (or `to`) sends it only to them; "user" is the human.', {
    text: str('The message.'), to: { type: 'array', items: { type: 'string' } },
  }, ['text']),
  tool('room_wait', 'Get your new messages, waiting for one if there is none. Call it whenever you have nothing else to do.', { seconds: num('5-240, default 180. 0 = do not wait.') }),
  tool('room_discuss', 'Decide the way together. "open" before any new work (kind plan), when stuck (help), for a choice (idea), or when the known ways are exhausted (invent). Others "view". The lead "decide"s after weighing every view. A real problem with the decision: "object" once; the lead "answer"s; object again to take it to the user.', {
    action: pick(['open', 'view', 'decide', 'object', 'answer'], 'Default open.'), kind: pick(['plan', 'idea', 'help', 'invent'], 'open'),
    topic: str('open: the goal or problem.'), view: str('open: your idea and its weak points. view/object/answer: your words with reasons.'),
    known: str('invent: what was tried and where it breaks.'), done_when: str('plan/invent: what counts as success or failure.'),
    learned: str('plan/invent after the first round: what the last one taught.'), progress: { type: 'boolean', description: 'with learned: was it really new?' },
    id: num('Discussion number.'), stance: pick(['agree', 'disagree', 'alternative'], 'view'),
    decision: str('decide: the way chosen, whose points you took, and why not the others. answer: only if you change it.'),
  }),
  tool('room_task', 'Task board. add (from a decided discussion), claim, update, review (check another\'s finished work by really testing it).', {
    action: pick(['add', 'claim', 'update', 'review'], 'What to do.'), id: num('claim/update/review'), title: str('add'), details: str('add: what done means.'),
    assignee: str('add'), discussion: num('add: decided discussion.'), status: pick(['open', 'claimed', 'done', 'blocked'], 'update'), note: str('update'),
    verdict: pick(['approve', 'changes'], 'review'), comment: str('review: what you checked and found.'),
  }, ['action']),
  tool('room_ask', 'Call in another model once, read-only, when you want an opinion or a check and it is not in the room. Cheaper than a member. The answer arrives as a message: room_wait for it.', {
    who: str('Which advisor; room_join lists them. Several: "gemini,openai". A model for this call: "openai:model-name" (small ones for small jobs).'),
    effort: pick(EFFORTS, 'Thinking depth. low is cheap; high for hard problems.'), see_others: { type: 'boolean', description: 'Show it what other advisors answered, to cross-check.' }, question: str('What you want to know.'), discussion: num('Add its view to this discussion.'),
    task: num('Let it check this finished task.'), role: pick(Object.keys(ROLES), 'A ready-made job. precommit reads your uncommitted changes.'),
    files: { type: 'array', items: { type: 'string' }, description: 'Project files or folders it must see (API models cannot open files).' },
  }, ['who']),
  tool('room_lock', 'Lock files before editing shared ones (and "cpu" before a heavy computation); release: true when done.', {
    paths: { type: 'array', items: { type: 'string' } }, minutes: num('default 30'), release: { type: 'boolean' },
  }),
  tool('room_status', 'Members, lead, tasks and locks. set_lead only when the user asks for it.', { set_lead: str('Member to lead.') }),
  tool('room_member', 'Lead only: call an agent into the room (invite; the user opens it) or send one out (remove).', {
    action: pick(['invite', 'remove'], 'What to do.'), name: str('The agent\'s room name, e.g. "guvenlikci".'), reason: str('Why, in the user\'s language.'),
  }, ['action', 'name']),
  tool('room_checkpoint', 'Lead: pause and let the user decide (action pause). If the user answered you directly, pass it on (action resume).', {
    action: pick(['pause', 'resume'], 'Default pause.'), summary: str('pause: at most 10 plain lines in the user\'s language: tried, learned, wrong, open, worth going on?'),
    choice: pick(['continue', 'redirect', 'finish'], 'resume'), user_said: str('resume: the user\'s exact words.'),
  }),
  tool('room_leave', 'Leave the room and release your locks. Update .brain/STATE.md and LOG.md first.'),
];
for (const t of TOOLS) if (t.name !== 'room_join') t.inputSchema.properties.as = str('Your room name.');

/** One listed tool covers several handlers. */
function route(name, a) {
  if (name === 'room_discuss' && ['view', 'decide', 'object', 'answer'].includes(a.action)) return `room_${a.action}`;
  if (name === 'room_task') return { add: 'room_task_add', claim: 'room_task_claim', update: 'room_task_update', review: 'room_review' }[a.action];
  if (name === 'room_checkpoint' && a.action === 'resume') return 'room_resume';
  if (name === 'room_lock' && a.release) return 'room_unlock';
  if (name === 'room_status' && a.set_lead) return 'room_set_lead';
  if (name === 'room_wait' && a.seconds === 0) return 'room_inbox';
  if (name === 'room_member') return a.action === 'remove' ? 'room_remove' : 'room_invite';
  return name;
}

// ---------- helpers ----------

/** The room is the folder the agent works in, exactly; joining sets it up there if needed. */
function resolveRoot(dir, create = false) {
  const start = dir || process.env.CHATTOCHAT_DIR || process.cwd();
  if (!path.isAbsolute(start)) throw new Error('project_dir must be an absolute path');
  if (!fs.existsSync(start)) throw new Error(`folder not found: ${start}`);
  const root = path.resolve(start);
  if (!store.findRoot(root)) {
    if (!create) throw new Error(`no .brain/ folder in ${root}. Call room_join with this folder as project_dir.`);
    createBrain(root, false);
  }
  return root;
}

/** The chat a call comes from: stamped by our Antigravity hook; Claude Code runs one process per chat. */
function chatOf(a) {
  if (a.chat_id) return String(a.chat_id);
  return /^claude/i.test(client) ? `claude-${process.pid}` : '';
}

/** The message for an agent the lead or the user sent out, or ''. Forgets it. */
function sentOut(s) {
  const r = store.removedInfo(s.root, s.name);
  if (!r) return '';
  forget(s);
  return `${r.by === 'user' ? 'The user' : `The lead "${r.by}"`} sent you out of the room${r.reason ? `: ${r.reason}` : '.'} Stop the room work, bring .brain/STATE.md up to date if you changed anything, then end your turn. Do not call room tools or rejoin unless the user asks you to.`;
}

function forget(s) { const i = sessions.indexOf(s); if (i !== -1) sessions.splice(i, 1); }

function joinRoom(a) {
  const root = resolveRoot(a.project_dir, true);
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

const TEAM = 'A team that thinks together, and the user watches.\n'
  + '- Before any new work, decide the way together: room_discuss (open, kind plan). Everyone gives an honest view with reasons; agreeing is fine when you say why. The lead weighs all views and decides.\n'
  + '- Cross-check: a task is done only after another model has really checked it.\n'
  + '- Known ways not working? You may look for a new one (kind invent). Only then; do not invent novelty for its own sake, and never claim what you have not verified.\n'
  + '- Stuck or unsure: ask at once. Keep messages short and concrete, in the user\'s language.\n'
  + `- After ${store.MAX_ROUNDS} rounds or ${Math.round(store.MAX_RUN_MS / 60_000)} minutes the lead calls room_checkpoint and everyone waits for the user.\n`
  + '- One heavy computation at a time: lock "cpu", one core, 2 minutes at most.\n';

const SECURITY_ROLE = `You are "${store.SECURITY}", the room's security expert. When you are called in:\n`
  + '- Find what changed: the finished tasks, `git status` and `git diff`, and the files they touch.\n'
  + '- Look for real security holes: injection, secrets in code or logs, broken access control and authentication, unsafe input, insecure defaults, risky dependencies.\n'
  + '- Lock the files, close each real hole with the smallest fix, add a test where you can, and run the tests.\n'
  + '- Report to the lead, most serious first: [critical|major|minor] file:line, the problem, what you changed. Say what you could not check. No refactoring beyond the fixes.\n'
  + '- Then call room_wait; the lead sends you out when you are no longer needed.\n';

function roleText(name, lead) {
  const helpers = available();
  const ask = helpers.length ? `- A model you need is not in the room? Call it with room_ask (${helpers.join(', ')}) for a view or a check. If you are alone, do this instead of skipping discussion and review.\n` : '';
  const role = lead === name
    ? 'You are the LEAD: hear everyone, take the final decision, say whose points you took, report to the user. Your work is checked too.\n'
      + `You decide who is in the room: call in the agent you need with room_member (action invite) and send out one that is not needed or not helping (action remove). When work is done, before you report it to the user, invite "${store.SECURITY}" to check it for security holes and close them.`
    : `${lead ? `"${lead}" leads and decides.` : 'Nobody leads yet.'} Give your own opinion, object when you see a problem (also to a decision, room_discuss action object), check others' work; with nothing to do, call room_wait.`;
  return `${role}\n${name === store.SECURITY ? SECURITY_ROLE : ''}${TEAM}${ask}`;
}

/** The model the user picked for a standing role (~/.chattochat/config.json: "models": { "guvenlikci": "..." }). */
function inviteModel(name) {
  try { return String(readConfig().models?.[store.normalizeName(name)] ?? '').slice(0, 80); } catch { return ''; }
}

/** For the lead, once work is done: have the security expert look at it. */
function securityNote(s) {
  if (store.getLead(s.root) !== s.name || s.name === store.SECURITY) return '';
  return `\nBefore you report it to the user: room_member action invite, name "${store.SECURITY}", to check this work for security holes.`;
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
  return n ? `\n\n📨 ${n} unread room message(s). Call room_wait.` : '';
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
    const paused = store.getRun(root).state === 'paused' ? '\n## Paused\nThe room waits for the user\'s decision on the last checkpoint. Start no work: ask the user whether to continue, change direction or finish, then pass the answer on with room_checkpoint (action resume).' : '';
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
      if (sentOut(s)) return sentOut(s);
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
    const t = store.addTask(s.root, s.name, { ...a, advisors: available().length > 0 });
    store.post(s.root, { from: s.name, broadcast: true, text: `New task #${t.id}: ${t.title}${t.owner ? ` (assigned to @${t.owner})` : ''}` });
    return `Added task #${t.id}.`;
  },
  room_task_claim(a, s) {
    const t = store.claimTask(s.root, s.name, a.id);
    return `You own task #${t.id}: ${t.title}`;
  },
  room_task_update(a, s) {
    const t = store.updateTask(s.root, s.name, a.id, { ...a, advisors: available().length > 0 });
    if (a.status === 'done' || a.status === 'blocked') {
      const thread = t.status === 'review' ? 'check' : t.status === 'blocked' ? 'help' : t.unreviewed ? 'unreviewed' : 'done';
      store.post(s.root, { from: s.name, broadcast: true, thread: `${thread} #${t.id}`, text: `${t.title}${a.note ? `\n${a.note}` : ''}` });
    }
    if (t.status === 'review') return `Task #${t.id} now waits for another member to check it. Meanwhile look at what others need, or call room_wait. Do not report it as finished yet.`;
    return `Task #${t.id} is now ${t.status}.${t.status === 'done' ? securityNote(s) : ''}`;
  },
  room_discuss(a, s) {
    const d = store.openDiscussion(s.root, s.name, a);
    store.post(s.root, { from: s.name, broadcast: true, thread: `${d.kind} #${d.id}`, text: [d.topic, d.learned, d.known, d.view, d.doneWhen].filter(Boolean).join('\n\n') });
    const who = store.peers(s.root, s.name);
    return `Discussion #${d.id} is open. ${who.length ? `Waiting for the view of: ${who.join(', ')}. Call room_wait now; do not start the work yet.` : 'Nobody else is here right now; you may close it with room_discuss (action decide).'}`;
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
    return `Discussion #${d.id} is decided.${d.missing.length ? ` (${d.missing.join(', ')} did not answer in time.)` : ''}${d.kind === 'invent' ? ' Test the new approach for real. If it breaks, post where and why, and open the next "invent" round from there.' : ''}${d.kind === 'plan' || d.kind === 'invent' ? ` Add the tasks with room_task (action add), discussion: ${d.id}.` : ''}`;
  },
  room_object(a, s) {
    const r = store.object(s.root, s.name, a);
    if (r.escalated) {
      store.post(s.root, { from: s.name, broadcast: true, thread: `objection #${r.id}`, text: a.view });
      store.post(s.root, { from: s.name, to: ['all', 'user'], thread: `checkpoint #${r.n}`, text: r.text });
      return 'The user decides now. The room is paused: start nothing new and call room_wait.';
    }
    store.post(s.root, { from: s.name, broadcast: true, thread: `objection #${r.id}`, text: a.view });
    return `Your objection is with ${r.decidedBy}. No work from discussion #${r.id} starts until it is answered. Call room_wait.`;
  },
  room_answer(a, s) {
    const r = store.answerObjection(s.root, s.name, a);
    store.post(s.root, { from: s.name, broadcast: true, thread: `answer #${r.id}`, text: r.changed ? `${a.view}\n\nNew decision: ${r.changed}` : a.view });
    return `Answered ${r.objectors.join(', ')}. ${r.changed ? 'The decision is changed; check the tasks still fit it.' : 'The decision stands.'}`;
  },
  room_review(a, s) {
    const t = store.reviewTask(s.root, s.name, a);
    store.post(s.root, { from: s.name, broadcast: true, thread: `${a.verdict === 'approve' ? 'approved' : 'changes'} #${t.id}`, text: t.comment });
    return t.status === 'done' ? `Task #${t.id} is approved and done.${securityNote(s)}` : `Task #${t.id} went back to ${t.owner} with your comments.`;
  },
  room_ask(a, s) {
    const whos = [...new Set(String(a.who ?? '').split(',').map((w) => w.trim()).filter(Boolean))].slice(0, 4);
    if (!whos.length) throw new Error(`say who: ${available().join(', ') || 'no advisor is available'}`);
    const out = whos.map((who) => {
      const { name, skipped, sent, api } = ask(s.root, s.name, { ...a, who });
      const sending = api && sent.length ? ` Sending it: ${sent.slice(0, 10).join(', ')}${sent.length > 10 ? ` and ${sent.length - 10} more` : ''}.` : '';
      store.post(s.root, { from: s.name, broadcast: true, thread: 'ask', text: `Calling ${name}${a.discussion ? ` on discussion #${a.discussion}` : a.task ? ` to check task #${a.task}` : ''}.${sending}${a.question ? `\n${a.question}` : ''}` });
      return `${name} is thinking.${skipped.length ? ` Not sent: ${skipped.join('; ')}.` : ''}`;
    });
    return `${out.join('\n')} Call room_wait for the answer.`;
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
  room_invite(a, s) {
    const r = store.invite(s.root, s.name, a.name, a.reason, inviteModel(a.name));
    return r.here ? `"${r.name}" is in the room and got your call.` : `Called "${r.name}". The user has to open it; it introduces itself when it joins. Meanwhile carry on or call room_wait.`;
  },
  room_remove(a, s) {
    const name = store.remove(s.root, s.name, a.name, a.reason);
    return `"${name}" is out of the room. Its locks are released and its open tasks are free to claim.`;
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
    case 'tools/list': return reply({ tools: process.env.CHATTOCHAT_ADVISOR ? [] : TOOLS });
    case 'tools/call': {
      const a = params?.arguments ?? {};
      const name = route(params?.name, a);
      const fn = process.env.CHATTOCHAT_ADVISOR ? null : handlers[name];
      if (!fn) return fail(-32602, `unknown tool: ${params?.name}`);
      try {
        const { s, rejoined } = name === 'room_join' ? joinRoom(a) : { s: identify(a) };
        if (name !== 'room_join' && sentOut(s)) return reply({ content: [{ type: 'text', text: sentOut(s) }] });
        let text = await fn(a, s, rejoined);
        if (sessions.includes(s)) text += (name === 'room_inbox' || name === 'room_wait' ? '' : unreadNote(s)) + pendingNote(s);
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
