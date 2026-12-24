// Advisors: another model, called only when needed. The CLI the user is already
// signed in to is started read-only in the project, answers once and exits, so
// nobody sits in the room burning tokens. Its answer appears in the chat.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from './store.js';
import { chat, providers, readConfig } from './providers.js';
import { gitDiff, readFiles } from './context.js';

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
const ADVISORS = {
  claude: {
    bin: () => onPath('claude') || [path.join(home, '.local/bin/claude')].find(fs.existsSync),
    args: (prompt) => ['-p', prompt, '--safe-mode', '--tools', 'Read,Grep,Glob'],
  },
  gemini: {
    bin: () => onPath('agy') || [path.join(home, '.gemini/bin/agy')].find(fs.existsSync),
    args: (prompt, root) => ['-p', prompt, '--mode', 'plan', '--sandbox', '--no-server', '--add-dir', root, '--print-timeout', `${TIMEOUT_MS / 1000}s`],
  },
  codex: {
    bin: () => onPath('codex') || ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', path.join(home, '.local/bin/codex')].find(fs.existsSync),
    args: (prompt, root) => ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-C', root, prompt],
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

function prompt(root, by, { question, role, discussion, task, files, api, history }) {
  const parts = [
    `You are called in once as an advisor to "${by}", who works on the project in this folder. Think independently and answer in the language of the question.`,
    'Do not change, create or run anything, and do not use any chat room tools. Answer directly, in at most 25 lines: your opinion, reasons, risks and what you would do instead.',
    api ? 'You cannot open files: everything you get is below. Say so if something you need is missing.' : 'Read the project files you need.',
    role ? `Your job this time: ${ROLES[role]}` : '',
    discussion ? 'Begin with exactly one line: "STANCE: agree", "STANCE: disagree" or "STANCE: alternative".' : '',
    task ? 'You are checking finished work. Begin with exactly one line: "VERDICT: approve" or "VERDICT: changes", then what you checked and found.' : '',
    `\nProject state:\n${store.readBrainFile(root, 'STATE.md', 3000)}`,
    discussion ? `\nDiscussion #${discussion.id} (${discussion.kind}): ${discussion.topic}\n\n${discussion.by} proposes: ${discussion.view}\n${discussion.views.map((v) => `\n${v.by} (${v.stance}): ${v.text}`).join('')}` : '',
    task ? `\nTask #${task.id} by ${task.owner}: ${task.title}\n${task.details}\n${task.note ?? ''}` : '',
    history ? `\nEarlier between you and "${by}":\n${history}` : '',
    files ? `\nFiles:\n${files}` : '',
    question ? `\nQuestion: ${question}` : '',
  ];
  return parts.filter(Boolean).join('\n');
}

function run(who, text, root) {
  const tool = cliTools()[who];
  if (!tool) return chat(who, text, TIMEOUT_MS);
  const override = process.env[`CHATTOCHAT_${who.toUpperCase()}_BIN`];
  const bin = override || tool.bin();
  return new Promise((resolve, reject) => {
    const child = spawn(bin, tool.args(text, root), {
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
function historyWith(root, name, by) {
  return store.readMessages(root).filter((m) => (m.from === name && !m.text.startsWith('could not answer')) || (m.from === by && m.thread === 'ask' && m.text.includes(name)))
    .slice(-4).map((m) => `${m.from}: ${m.text}`).join('\n').slice(-6000);
}

/** Start an advisor. Returns at once; the answer arrives in the room. */
export function ask(root, by, { who, question = '', role, critic = false, discussion, task, files = [] }) {
  const list = available();
  if (!list.includes(who)) throw new Error(list.length ? `who must be one of: ${list.join(', ')}` : 'no advisor available: install claude, agy or codex, or add an API model with "chattochat api add"');
  if (critic && !role) role = 'critic';
  if (role && !Object.hasOwn(ROLES, role)) throw new Error(`role must be one of: ${Object.keys(ROLES).join(', ')}`);
  if (!discussion && !task && !String(question).trim() && role !== 'precommit') throw new Error('give a question, a discussion number or a task number');
  const api = !cliTools()[who];
  const read = api || files.length ? readFiles(root, files) : { text: '', skipped: [] };
  const diff = role === 'precommit' ? gitDiff(root) : '';
  if (role === 'precommit' && !diff) throw new Error('there are no uncommitted changes to check (or this is not a git repository)');
  const name = `${who}-advisor`;
  const history = historyWith(root, name, by);
  const { d, t } = store.startAsk(root, name, { discussion, task });
  const text = prompt(root, by, { question, role, discussion: d, task: t, api, history, files: [api ? read.text : '', diff].filter(Boolean).join('\n') });
  const done = run(who, text, root)
    .then((answer) => store.finishAsk(root, name, by, { discussion: d?.id, task: t?.id, answer }))
    .catch((e) => store.finishAsk(root, name, by, { discussion: d?.id, task: t?.id, error: e.message }))
    .catch((e) => process.stderr.write(`chattochat advisor: ${e.message}\n`));
  return { name, done, skipped: read.skipped, api };
}
