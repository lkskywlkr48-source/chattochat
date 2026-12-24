// Advisors: another model, called only when needed. The CLI the user is already
// signed in to is started read-only in the project, answers once and exits, so
// nobody sits in the room burning tokens. Its answer appears in the chat.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from './store.js';
import { chat, providers, readConfig } from './providers.js';
import { gitDiff, readFiles, redact } from './context.js';

/** Ready-made jobs, so the agent does not have to describe them each time. */
export const ROLES = {
  critic: 'Argue against the proposal. Find what breaks it. If you honestly cannot, say so.',
  for: 'Make the strongest honest case for the proposal, and say under which conditions it fails.',
  review: 'Review the code: bugs first, then risks and missing cases. Give file and line, most serious first.',
  debug: 'Find the root cause. List hypotheses, say which the evidence supports, and how to confirm it before fixing anything.',
  plan: 'Break the goal into small ordered steps, each with how to check it, and name the riskiest step.',
  security: 'Audit for security problems (injection, secrets, access control, unsafe input). Severity, place and fix for each.',
  precommit: 'These are the uncommitted changes. Would you commit them? Look for bugs, leftovers, secrets and missing tests.',
  tests: 'Say which tests are missing and write the most valuable ones as code.',
  refactor: 'Suggest how to make this simpler without changing behaviour, biggest win first.',
};

export const EFFORTS = ['low', 'medium', 'high'];

// Findings in one shape, so the team can see at once what matters.
const GRADED = new Set(['review', 'security', 'precommit', 'debug']);
const GRADING = 'List findings most serious first, one per line: [critical|major|minor] file:line, the problem, the fix. Only real problems, no praise. End with "Confidence: low|medium|high" and what you could not check.';
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;

const TIMEOUT_MS = 4 * 60_000;
const home = os.homedir();

function onPath(name) {
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of process.platform === 'win32' ? ['.exe', '.cmd'] : ['']) {
      const p = path.join(d, name + ext);
      if (d && fs.existsSync(p)) return p;
    }
  }
  return null;
}

// IDEs often start the server with a short PATH, so look in the usual places too.
// `args` must keep the model from changing anything.
const opt = (flag, value) => (value ? [flag, value] : []);
const ADVISORS = {
  claude: {
    bin: () => onPath('claude') || [path.join(home, '.local/bin/claude')].find(fs.existsSync),
    args: (prompt, root, { model, effort }) => ['-p', prompt, '--safe-mode', '--tools', 'Read,Grep,Glob', ...opt('--model', model), ...opt('--effort', effort)],
  },
  gemini: {
    bin: () => onPath('agy') || [path.join(home, '.gemini/bin/agy')].find(fs.existsSync),
    args: (prompt, root, { model, effort }) => ['-p', prompt, '--mode', 'plan', '--sandbox', '--no-server', '--add-dir', root, '--print-timeout', `${TIMEOUT_MS / 1000}s`, ...opt('--model', model), ...opt('--effort', effort)],
  },
  codex: {
    bin: () => onPath('codex') || ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', path.join(home, '.local/bin/codex')].find(fs.existsSync),
    args: (prompt, root, { model, effort }) => ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-C', root, ...opt('-m', model), ...opt('-c', effort && `model_reasoning_effort="${effort}"`), prompt],
  },
};

// Other command line tools the user adds in ~/.chattochat/config.json:
//   "cli": { "qwen": { "command": "/path/qwen", "args": ["-p", "{prompt}"] } }
// Making such a tool read-only is up to the arguments the user gives it.
function customCli() {
  try {
    return Object.fromEntries(Object.entries(readConfig().cli ?? {}).filter(([n, c]) => !ADVISORS[n] && c?.command && Array.isArray(c.args))
      .map(([n, c]) => [n, { bin: () => c.command, args: (prompt, root) => c.args.map((a) => String(a).replaceAll('{prompt}', prompt).replaceAll('{root}', root)) }]));
  } catch { return {}; }
}
const cliTools = () => ({ ...ADVISORS, ...customCli() });

/** CHATTOCHAT_ADVISORS: "off", or a comma list to allow only some. */
export function available() {
  const only = process.env.CHATTOCHAT_ADVISORS;
  if (only === 'off') return [];
  const tools = cliTools(), apis = providers().map((p) => p.name);
  const allowed = only ? only.split(',').map((s) => s.trim()) : [...Object.keys(tools), ...apis];
  return allowed.filter((n) => apis.includes(n) || (tools[n] && (process.env[`CHATTOCHAT_${n.toUpperCase()}_BIN`] || tools[n].bin())));
}

function prompt(root, by, { question, role, discussion, task, files, look, others, api, history }) {
  const parts = [
    `You are called in once as an advisor to "${by}", who works on the project in this folder. Think independently and answer in the language of the question.`,
    'Do not change, create or run anything, and do not use any chat room tools. Answer directly, in at most 25 lines: your opinion, reasons, risks and what you would do instead.',
    api ? 'You cannot open files: everything you get is below. Say so if something you need is missing.' : 'Read the project files you need.',
    role ? `Your job this time: ${ROLES[role]}` : '',
    GRADED.has(role) ? GRADING : '',
    discussion ? 'Begin with exactly one line: "STANCE: agree", "STANCE: disagree" or "STANCE: alternative".' : '',
    task ? 'You are checking finished work. Begin with exactly one line: "VERDICT: approve" or "VERDICT: changes", then what you checked and found.' : '',
    `\nProject state:\n${store.readBrainFile(root, 'STATE.md', 3000)}`,
    discussion ? `\nDiscussion #${discussion.id} (${discussion.kind}): ${discussion.topic}\n\n${discussion.by} proposes: ${discussion.view}\n${discussion.views.map((v) => `\n${v.by} (${v.stance}): ${v.text}`).join('')}` : '',
    task ? `\nTask #${task.id} by ${task.owner}: ${task.title}\n${task.details}\n${task.note ?? ''}` : '',
    history ? `\nEarlier between you and "${by}":\n${history}` : '',
    others ? `\nWhat other advisors answered "${by}" (check them, do not just agree):\n${others}` : '',
    look?.length ? `\nStart with these files: ${look.join(', ')}` : '',
    files ? `\nFiles:\n${files}` : '',
    question ? `\nQuestion: ${question}` : '',
  ];
  return parts.filter(Boolean).join('\n');
}

function run(who, text, root, how) {
  const tool = cliTools()[who];
  if (!tool) return chat(who, text, TIMEOUT_MS, how);
  const override = process.env[`CHATTOCHAT_${who.toUpperCase()}_BIN`];
  const bin = override || tool.bin();
  return new Promise((resolve, reject) => {
    const child = spawn(bin, tool.args(text, root, how), {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS,
      env: { ...process.env, CHATTOCHAT_ADVISOR: '1' }, // its hooks and room server stay silent
    });
    let out = '', err = '';
    child.stdout.on('data', (c) => { if (out.length < 100_000) out += c; });
    child.stderr.on('data', (c) => { err = (err + c).slice(-600); });
    child.on('error', reject);
    child.on('close', (code, signal) => (code === 0 && out.trim() ? resolve(out.trim())
      : reject(new Error(signal ? 'no answer in time' : err.trim() || `exit ${code}, no answer`))));
  });
}

/** The last few things said between this agent and this advisor, so a follow-up question makes sense. */
function historyWith(root, name, who, by, before) {
  return store.readMessages(root)
    .filter((m) => m.n <= before)
    .filter((m) => (m.from === name && !m.text.startsWith('could not answer')) || (m.from === by && m.thread === 'ask' && (m.text.includes(name) || m.text.includes(`@${who}`))))
    .slice(-4).map((m) => `${m.from}: ${m.text.slice(0, 1500)}`).join('\n').slice(-3000);
}

/** The latest answers other advisors gave this agent. Only sent when asked for: it costs tokens. */
function othersSaid(root, name) {
  return store.readMessages(root)
    .filter((m) => m.from.endsWith('-advisor') && m.from !== name && !m.text.startsWith('could not answer'))
    .slice(-3).map((m) => `${m.from}: ${m.text.slice(0, 1500)}`).join('\n\n');
}

/** Start an advisor. Returns at once; the answer arrives in the room. */
export function ask(root, by, { who: asked, question = '', role, critic = false, discussion, task, files = [], effort, see_others: seeOthers = false, before = Infinity }) {
  // "openai:small-model" picks a model for this one call.
  const [who, ...rest] = String(asked ?? '').split(':');
  const model = rest.join(':');
  const list = available();
  if (!list.includes(who)) throw new Error(list.length ? `who must be one of: ${list.join(', ')}` : 'no advisor available: install claude, agy or codex, or add an API model with "chattochat api add"');
  if (model && !MODEL_RE.test(model)) throw new Error('that is not a model name');
  if (effort && !EFFORTS.includes(effort)) throw new Error(`effort must be one of: ${EFFORTS.join(', ')}`);
  if (critic && !role) role = 'critic';
  if (role && !Object.hasOwn(ROLES, role)) throw new Error(`role must be one of: ${Object.keys(ROLES).join(', ')}`);
  if (!discussion && !task && !String(question).trim() && role !== 'precommit' && !(role && files.length)) throw new Error('give a question, a discussion number or a task number');
  const api = !cliTools()[who];
  const read = files.length ? readFiles(root, files) : { text: '', skipped: [], names: [] };
  const diff = role === 'precommit' ? gitDiff(root) : '';
  if (role === 'precommit' && !diff) throw new Error('there are no uncommitted changes to check (or this is not a git repository)');
  const name = `${who}-advisor`;
  const history = historyWith(root, name, who, by, before);
  const others = seeOthers ? othersSaid(root, name) : '';
  const { d, t } = store.startAsk(root, name, { discussion, task, byUser: by === 'user' });
  // A command line tool opens files itself, so it only gets their names: far fewer tokens.
  let text = prompt(root, by, { question, role, discussion: d, task: t, api, history, others, look: api ? null : read.names, files: [api ? read.text : '', diff].filter(Boolean).join('\n') });
  if (api) text = redact(text);
  const done = run(who, text, root, { model, effort })
    .then((answer) => store.finishAsk(root, name, by, { discussion: d?.id, task: t?.id, answer }))
    .catch((e) => store.finishAsk(root, name, by, { discussion: d?.id, task: t?.id, error: e.message }))
    .catch((e) => process.stderr.write(`chattochat advisor: ${e.message}\n`));
  return { name, done, skipped: read.skipped, sent: read.names, api };
}

/**
 * The user's own "@openai is this right?" from the panel: that model answers
 * directly, without the lead. Returns false when the message is for agents.
 */
export function askFromUser(root, text) {
  const list = available();
  const members = new Set(store.listMembers(root).filter((m) => m.status !== 'left').map((m) => m.name));
  const whos = [];
  let rest = String(text ?? '').trim();
  for (let m; (m = rest.match(/^@([a-z0-9][a-z0-9_-]*)(?::([A-Za-z0-9._\/-]+))?(?=[\s,]|$)[\s,]*/));) {
    const who = m[1].replace(/-advisor$/, '');
    // Somebody in the room by that name gets the message as usual.
    if (!list.includes(who) || members.has(m[1]) || whos.length === 4) break;
    whos.push(m[2] ? `${who}:${m[2]}` : who);
    rest = rest.slice(m[0].length);
  }
  if (!whos.length) return false;
  if (!rest) throw new Error('write your question after the model name');
  // Files named in the question go along.
  const files = [...new Set(rest.split(/[\s,;"'`()]+/).map((w) => w.replace(/[.?!:]+$/, ''))
    .filter((w) => /[./]/.test(w) && !/^[./]+$/.test(w) && fs.existsSync(path.resolve(root, w))))].slice(0, 10);
  const lead = store.getLead(root);
  const before = store.readMessages(root).at(-1)?.n ?? 0; // the history ends before this question
  // Only the lead is told, so the other agents do not spend tokens on it.
  store.post(root, { from: 'user', to: [...whos.map((w) => `${w.split(':')[0]}-advisor`), ...(lead ? [lead] : [])], thread: 'ask', text: String(text).trim(), exact: true });
  for (const who of whos) {
    try { ask(root, 'user', { who, question: rest, files, before }); }
    catch (e) { store.post(root, { from: `${who.split(':')[0]}-advisor`, to: ['user'], text: `could not answer: ${e.message}` }); }
  }
  return true;
}
