// Advisors: another model, called only when needed. The CLI the user is already
// signed in to is started read-only in the project, answers once and exits, so
// nobody sits in the room burning tokens. Its answer appears in the chat.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from './store.js';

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

/** CHATTOCHAT_ADVISORS: "off", or a comma list to allow only some. */
export function available() {
  const only = process.env.CHATTOCHAT_ADVISORS;
  if (only === 'off') return [];
  const allowed = only ? only.split(',').map((s) => s.trim()) : Object.keys(ADVISORS);
  return allowed.filter((n) => ADVISORS[n] && (process.env[`CHATTOCHAT_${n.toUpperCase()}_BIN`] || ADVISORS[n].bin()));
}

function prompt(root, by, { question, critic, discussion, task }) {
  const parts = [
    `You are called in once as an advisor to "${by}", who works on the project in this folder. Think independently, read the files you need, and answer in the language of the question.`,
    'Do not change, create or run anything, and do not use any chat room tools. Answer directly, in at most 25 lines: your opinion, reasons, risks and what you would do instead.',
    critic ? 'Your job this time: argue against the proposal. Find what breaks it. If you honestly cannot, say so.' : '',
    discussion ? 'Begin with exactly one line: "STANCE: agree", "STANCE: disagree" or "STANCE: alternative".' : '',
    task ? 'You are checking finished work. Begin with exactly one line: "VERDICT: approve" or "VERDICT: changes", then what you checked and found.' : '',
    `\nProject state:\n${store.readBrainFile(root, 'STATE.md', 3000)}`,
    discussion ? `\nDiscussion #${discussion.id} (${discussion.kind}): ${discussion.topic}\n\n${discussion.by} proposes: ${discussion.view}\n${discussion.views.map((v) => `\n${v.by} (${v.stance}): ${v.text}`).join('')}` : '',
    task ? `\nTask #${task.id} by ${task.owner}: ${task.title}\n${task.details}\n${task.note ?? ''}` : '',
    question ? `\nQuestion: ${question}` : '',
  ];
  return parts.filter(Boolean).join('\n').slice(0, 30_000);
}

function run(who, text, root) {
  const override = process.env[`CHATTOCHAT_${who.toUpperCase()}_BIN`];
  const bin = override || ADVISORS[who].bin();
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ADVISORS[who].args(text, root), {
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

/** Start an advisor. Returns at once; the answer arrives in the room. */
export function ask(root, by, { who, question = '', critic = false, discussion, task }) {
  const list = available();
  if (!list.includes(who)) throw new Error(list.length ? `who must be one of: ${list.join(', ')}` : 'no advisor tool (claude, agy or codex) is installed on this computer');
  if (!discussion && !task && !String(question).trim()) throw new Error('give a question, a discussion number or a task number');
  const name = `${who}-advisor`;
  const { d, t } = store.startAsk(root, name, { discussion, task });
  const done = run(who, prompt(root, by, { question, critic, discussion: d, task: t }), root)
    .then((answer) => store.finishAsk(root, name, by, { discussion: d?.id, task: t?.id, answer }))
    .catch((e) => store.finishAsk(root, name, by, { discussion: d?.id, task: t?.id, error: e.message }))
    .catch((e) => process.stderr.write(`chattochat advisor: ${e.message}\n`));
  return { name, done };
}
