#!/usr/bin/env node
// chattochat: shared memory + a chat room for AI coding agents in one project folder.
import { spawn } from 'node:child_process';
import { VERSION } from '../src/version.js';

const [cmd = 'help', ...rest] = process.argv.slice(2);
const flag = (name) => rest.includes(name);
const opt = (name, fallback) => { const i = rest.indexOf(name); return i !== -1 && rest[i + 1] ? rest[i + 1] : fallback; };

const HELP = `chattochat ${VERSION}: shared memory and a chat room for AI coding agents

usage: chattochat <command>

  init [--force] [--no-mcp] [--no-hooks] [--no-global]
                     set up .brain/, AGENTS.md and per-tool instruction files,
                     and connect every installed tool
  setup <client>     register the MCP server globally for: antigravity, codex,
                     gemini, claude, cursor
  ui [--port 4777] [--no-open]
                     open the room panel in your browser
  api add <name> [--model m] [--url u]   connect a model by API key (asked, not typed on the line)
                     names: openai, anthropic, gemini-api, openrouter, xai, ollama, or your own
  api list | api models <name> | api remove <name>
  status             print members, tasks, locks and the project state
  say "text" [--to name]
                     post to the room as the user
  lead <name>        make a member the room lead
  mcp                run the MCP server (your AI clients start this themselves)
  version
`;

async function askLine(question, hidden = false) {
  const readline = await import('node:readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  return new Promise((resolve) => {
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer.trim()); });
    if (hidden) rl._writeToOutput = () => {}; // do not echo the key
  });
}
const askHidden = (q) => askLine(q, true);

async function main() {
  switch (cmd) {
    case 'init': {
      const { init } = await import('../src/init.js');
      return init({ force: flag('--force'), mcp: !flag('--no-mcp'), hooks: !flag('--no-hooks'), global: !flag('--no-global') });
    }
    case 'setup': {
      const { setup } = await import('../src/init.js');
      return setup(rest.find((a) => !a.startsWith('-')), { force: flag('--force') });
    }
    case 'api': {
      const p = await import('../src/providers.js');
      const [sub, name] = rest;
      if (sub === 'list') return console.log(p.providers().map((x) => `${x.name}  ${x.model}`).join('\n') || 'no API models yet: chattochat api add <name>');
      if (sub === 'remove') return console.log(p.removeProvider(name) ? `removed ${name}` : `no such provider: ${name}`);
      if (sub === 'models') return console.log((await p.listModels(name)).join('\n'));
      if (sub !== 'add' || !name) throw new Error('usage: chattochat api <add|list|models|remove> [name]');
      const preset = p.PRESETS[name] ?? p.PRESETS.custom;
      const baseUrl = opt('--url', '');
      const key = preset.noKey || (preset.keyEnv && process.env[preset.keyEnv]) ? '' : await askHidden(`API key for ${name} (hidden, Enter if none): `);
      let model = opt('--model', '');
      if (!model) {
        const models = await p.listModels(name, { key, baseUrl });
        console.log(models.join('\n'));
        model = await askLine('Model to use: ');
      }
      p.saveProvider(name, { model, key, baseUrl });
      process.stdin.destroy(); // a piped stdin would keep the process open
      return console.log(`saved ${name} (${model}) in ${p.configFile()}`);
    }
    case 'hook': {
      const { runHook } = await import('../src/hook.js');
      return runHook(rest[0] === 'antigravity' ? 'antigravity' : 'claude');
    }
    case 'lead': {
      const store = await import('../src/store.js');
      const root = requireRoot(store);
      if (!rest[0]) return console.log(`lead: ${store.getLead(root) || '(none)'}`);
      const who = store.setLead(root, rest[0], 'user');
      store.post(root, { from: 'user', to: ['all'], text: `${who} now leads the room.` });
      return console.log(`${who} now leads the room`);
    }
    case 'mcp': {
      const { runMcp } = await import('../src/mcp.js');
      return runMcp();
    }
    case 'ui': {
      const { startServer } = await import('../src/web.js');
      const root = requireRoot(await import('../src/store.js'));
      const { port } = await startServer(root, Number(opt('--port', 4777)));
      const url = `http://127.0.0.1:${port}/`;
      console.log(`chattochat panel for ${root}\n  ${url}\n  (Ctrl+C to stop)`);
      if (!flag('--no-open')) openBrowser(url);
      return;
    }
    case 'status': {
      const store = await import('../src/store.js');
      const root = requireRoot(store);
      const members = store.listMembers(root);
      const tasks = store.listTasks(root).filter((t) => t.status !== 'done');
      const locks = store.listLocks(root);
      console.log(`Room: ${root}\nLead: ${store.getLead(root) || '(none)'}\n`);
      console.log('Members:', members.length ? '' : '(none)');
      for (const m of members) console.log(`  ${m.active ? '\u25cf' : '\u25cb'} ${m.name}  ${[m.model, m.tool].filter(Boolean).join(' \u00b7 ')}`);
      console.log('\nOpen tasks:', tasks.length ? '' : '(none)');
      for (const t of tasks) console.log(`  #${t.id} [${t.status}${t.owner ? ' \u00b7 ' + t.owner : ''}] ${t.title}`);
      console.log('\nLocks:', locks.length ? '' : '(none)');
      for (const l of locks) console.log(`  ${l.path} \u00b7 ${l.owner}`);
      console.log('\nLast messages:');
      for (const m of store.readMessages(root).slice(-5)) console.log('  ' + store.formatMessage(m));
      console.log(`\n${store.readBrainFile(root, 'STATE.md', 4000)}`);
      return;
    }
    case 'say': {
      const store = await import('../src/store.js');
      const root = requireRoot(store);
      const to = opt('--to', '');
      const words = rest.filter((a, i) => a !== '--to' && rest[i - 1] !== '--to');
      const m = store.post(root, { from: 'user', to: to ? [to] : [], text: words.join(' ') });
      console.log(`sent #${m.n} to ${m.to.join(', ')}`);
      return;
    }
    case 'version': case '-v': case '--version':
      return console.log(VERSION);
    case 'help': case '-h': case '--help':
      return console.log(HELP);
    default:
      console.error(HELP);
      process.exitCode = 1;
  }
}

function requireRoot(store) {
  const root = store.findRoot();
  if (!root) { console.error('No .brain/ folder here or above. Run "chattochat init" in your project first.'); process.exit(1); }
  return root;
}

function openBrowser(url) {
  const [bin, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(bin, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* print-only */ }
}

main().catch((e) => { console.error(`chattochat: ${e.message}`); process.exitCode = 1; });
