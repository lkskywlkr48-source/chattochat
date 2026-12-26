// `chattochat init` (project files) and `chattochat setup <client>` (global MCP registration).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TPL = path.join(HERE, '..', 'templates');
const BIN = path.join(HERE, '..', 'bin', 'chattochat.js');
const START = '<!-- chattochat:start -->';
const END = '<!-- chattochat:end -->';

const ok = (m) => console.log(`  \u2713 ${m}`);
const skip = (m) => console.log(`  \u00b7 ${m}`);
const warn = (m) => console.log(`  ! ${m}`);
const tpl = (name) => fs.readFileSync(path.join(TPL, name), 'utf8');

// The GitHub repository this tool is published from ("owner/name"), read from
// package.json "repository". MCP clients launch the server from GitHub, which
// works whether or not the package is also published on npm.
function githubSpec() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'));
    const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
    const m = url.match(/github(?:\.com[/:]|:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
    return m ? m[1] : null;
  } catch { return null; }
}

/** How MCP clients should launch the server. */
export function serverCommand() {
  const spec = githubSpec();
  const fromNpxCache = /[\\/](node_modules|_npx)[\\/]/.test(BIN);
  if (spec && fromNpxCache) return { command: 'npx', args: ['-y', `github:${spec}`, 'mcp'], portable: true };
  return { command: process.execPath, args: [BIN, 'mcp'], portable: false };
}

function mcpEntry(extra = {}) {
  const { command, args } = serverCommand();
  return { ...extra, command, args };
}

/** The project is the folder you run in, not its git root or a parent. */
export function projectRoot(cwd = process.cwd()) {
  return path.resolve(cwd);
}

/** Create .brain/ (memory files and .gitignore) in `root`, keeping what is there. */
export function createBrain(root, report = true) {
  const say = report ? { ok, skip } : { ok: () => {}, skip: () => {} };
  const brain = path.join(root, '.brain');
  fs.mkdirSync(brain, { recursive: true });
  for (const f of ['STATE.md', 'LOG.md', 'DECISIONS.md', 'CONTEXT.md']) {
    const p = path.join(brain, f);
    if (fs.existsSync(p)) say.skip(`.brain/${f} kept`);
    else { fs.copyFileSync(path.join(TPL, 'brain', f), p); say.ok(`created .brain/${f}`); }
  }
  const gi = path.join(brain, '.gitignore');
  if (!fs.existsSync(gi)) { fs.writeFileSync(gi, '# Live chat, presence and locks are local; the memory files above are committed.\nroom/\n'); say.ok('created .brain/.gitignore (room/ stays local)'); }
}

/** Put `body` between markers in `file`: create, append, or update. */
export function putBlock(file, body, label, force = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const block = `${START}\n${body.trimEnd()}\n${END}\n`;
  if (!fs.existsSync(file)) { fs.writeFileSync(file, block); return ok(`created ${label}`); }
  const cur = fs.readFileSync(file, 'utf8');
  const s = cur.indexOf(START), e = cur.indexOf(END);
  if (s !== -1 && e > s) {
    // The text between the markers is ours: bring it up to date, leave the rest.
    const next = cur.slice(0, s) + block + cur.slice(e + END.length).replace(/^\n/, '');
    if (next === cur && !force) return skip(`${label} already set up`);
    fs.writeFileSync(file, next);
    return ok(`updated ${label}`);
  }
  fs.writeFileSync(file, cur.replace(/\n*$/, '\n\n') + block);
  ok(`appended to ${label}`);
}

// An entry of ours needs rewriting when it launches a chattochat.js that is
// gone, or one inside a versioned IDE extension folder (gone after an update).
const OUR_JS = /[^\s'"]*chattochat\.js/g;
export function isStale(text) {
  return (String(text).match(OUR_JS) || []).some((p) => /[\\/]extensions[\\/][^\\/]*chattochat-\d/.test(p) || (path.isAbsolute(p) && !fs.existsSync(p)));
}

function readJsonFile(file) {
  if (!fs.existsSync(file)) return {};
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
  if (!txt) return {};
  try { return JSON.parse(txt); }
  catch { throw new Error(`${file} is not valid JSON (comments are not supported); add chattochat by hand`); }
}

/** Add our server under `key` (mcpServers / servers) in a JSON config file. */
export function addJsonServer(file, key, label, entry = mcpEntry(), force = false) {
  let data;
  try { data = readJsonFile(file); } catch (e) { return warn(e.message); }
  data[key] ??= {};
  const cur = data[key]['chattochat'];
  const stale = cur && isStale(JSON.stringify(cur));
  if (cur && !force && !stale) return skip(`${label} already lists chattochat`);
  data[key]['chattochat'] = entry;
  if (stale) { fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n'); return ok(`${label}: updated the chattochat path`); }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  ok(`${label}: registered the chattochat MCP server`);
}

/** Remove our server from a JSON config; delete the file if nothing else is left in it. */
function removeJsonServer(file, key) {
  let data;
  try { data = readJsonFile(file); } catch { return; }
  if (!data[key]?.chattochat) return;
  delete data[key].chattochat;
  if (!Object.keys(data[key]).length) delete data[key];
  if (!Object.keys(data).length) fs.rmSync(file);
  else fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

/**
 * Register the server for Claude Code in this project through its own CLI
 * ("local" scope, kept in ~/.claude.json). Unlike a .mcp.json entry, it needs
 * no approval click, which the IDE panels often never show. Returns false
 * when the claude CLI is not available.
 */
/**
 * Register the room for Claude Code in every folder (user scope). A per-folder
 * entry leaves the tools out when Claude Code starts in a subfolder.
 */
function addClaudeUser(root) {
  if (process.env.CHATTOCHAT_NO_CLAUDE_CLI) return false;
  const { command, args } = serverCommand();
  const run = (a) => execFileSync('claude', a, { cwd: root, stdio: 'ignore', timeout: 30_000 });
  try { run(['--version']); } catch { return false; }
  try { run(['mcp', 'remove', '--scope', 'local', 'chattochat']); } catch { /* was not there */ }
  try { run(['mcp', 'remove', '--scope', 'user', 'chattochat']); } catch { /* was not there */ }
  try { run(['mcp', 'add', '--scope', 'user', 'chattochat', '--', command, ...args]); }
  catch { warn('could not register chattochat with the claude CLI; using .mcp.json instead'); return false; }
  removeJsonServer(path.join(root, '.mcp.json'), 'mcpServers');
  ok('Claude Code: registered chattochat for every folder (no approval needed)');
  return true;
}

const SESSION_HOOK = 'd="${CLAUDE_PROJECT_DIR:-.}"; [ -f "$d/.brain/STATE.md" ] || exit 0; '
  + 'echo "# chattochat: shared memory. Follow the protocol in AGENTS.md."; cat "$d/.brain/STATE.md"; '
  + 'echo; echo "# Last LOG entries"; tail -n 40 "$d/.brain/LOG.md" 2>/dev/null; exit 0';

const shq = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

/** Shell command that runs `chattochat hook <client>`. */
function hookCommand(client) {
  const { command, args } = serverCommand();
  return [command, ...args.slice(0, -1), 'hook', client].map(shq).join(' ');
}

/** Replace our handlers (recognised by "chattochat") in a hook list, keeping everyone else's. */
function upsert(list, entry, isOurs) {
  const kept = list.filter((x) => !isOurs(x));
  kept.push(entry);
  return kept;
}

function addClaudeHooks(root, force) {
  const file = path.join(root, '.claude', 'settings.json');
  let data;
  try { data = readJsonFile(file); } catch (e) { return warn(e.message); }
  const hooks = (data.hooks ??= {});
  const ours = (g) => (g.hooks || []).some((h) => String(h.command || '').includes('chattochat'));
  const already = ['SessionStart', 'PostToolUse', 'Stop'].every((ev) => (hooks[ev] || []).some(ours));
  if (already && !force && !isStale(JSON.stringify(hooks))) return skip('.claude/settings.json hooks already set up');
  const live = serverCommand().portable === false;
  hooks.SessionStart = upsert(hooks.SessionStart || [], { hooks: [{ type: 'command', command: SESSION_HOOK, timeout: 10 }] }, ours);
  hooks.Stop = upsert(hooks.Stop || [], { hooks: [{ type: 'command', command: hookCommand('claude'), timeout: 30 }] }, ours);
  // Delivering messages after every tool call needs a fast local command.
  if (live) hooks.PostToolUse = upsert(hooks.PostToolUse || [], { hooks: [{ type: 'command', command: hookCommand('claude'), timeout: 10 }] }, ours);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  ok('.claude/settings.json: Claude Code loads the state, gets room messages and stays in the room');
}

function addAntigravityHooks(root, force) {
  const file = path.join(root, '.agents', 'hooks.json');
  let data;
  try { data = readJsonFile(file); } catch (e) { return warn(e.message); }
  const live = serverCommand().portable === false;
  const complete = data.chattochat && (!live || data.chattochat.PreToolUse);
  if (complete && !force && !isStale(JSON.stringify(data.chattochat))) return skip('.agents/hooks.json already set up');
  data.chattochat = {
    Stop: [{ type: 'command', command: hookCommand('antigravity'), timeout: 30 }],
    ...(live ? {
      PreInvocation: [{ type: 'command', command: hookCommand('antigravity'), timeout: 10 }],
      // Tells the room which chat of the window is speaking.
      PreToolUse: [{ matcher: 'call_mcp_tool|mcp_chattochat_.*', hooks: [{ type: 'command', command: hookCommand('antigravity'), timeout: 10 }] }],
    } : {}),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  ok('.agents/hooks.json: Antigravity gets room messages and stays in the room');
}

export function init({ cwd = process.cwd(), force = false, mcp = true, hooks = true, global = true } = {}) {
  const root = projectRoot(cwd);
  console.log(`chattochat init \u2192 ${root}\n`);

  // 1. memory
  createBrain(root);

  // 2. instructions
  const protocol = tpl('protocol.md');
  const agents = path.join(root, 'AGENTS.md');
  if (!fs.existsSync(agents)) {
    fs.writeFileSync(agents, `${tpl('AGENTS.md').trimEnd()}\n\n${START}\n${protocol.trimEnd()}\n${END}\n`);
    ok('created AGENTS.md (Codex, Cursor, Copilot, Antigravity, others)');
  } else putBlock(agents, protocol, 'AGENTS.md', force);

  const pointer = tpl('pointer.md');
  putBlock(path.join(root, 'CLAUDE.md'), `@AGENTS.md\n\n${pointer}`, 'CLAUDE.md (Claude Code)', force);
  putBlock(path.join(root, 'GEMINI.md'), pointer, 'GEMINI.md (Gemini CLI, Antigravity)', force);
  putBlock(path.join(root, '.agent', 'rules', 'chattochat.md'), pointer, '.agent/rules/chattochat.md (Antigravity)', force);
  putBlock(path.join(root, '.github', 'copilot-instructions.md'), pointer, '.github/copilot-instructions.md (GitHub Copilot)', force);
  putBlock(path.join(root, '.windsurfrules'), pointer, '.windsurfrules (Windsurf)', force);
  const cline = path.join(root, '.clinerules');
  putBlock(fs.existsSync(cline) && fs.statSync(cline).isDirectory() ? path.join(cline, 'chattochat.md') : cline, pointer, '.clinerules (Cline)', force);
  const mdc = path.join(root, '.cursor', 'rules', 'chattochat.mdc');
  if (fs.existsSync(mdc) && !force) skip('.cursor/rules/chattochat.mdc already set up');
  else {
    fs.mkdirSync(path.dirname(mdc), { recursive: true });
    fs.writeFileSync(mdc, `---\ndescription: Shared memory and agent room (chattochat)\nalwaysApply: true\n---\n\n${pointer}`);
    ok('wrote .cursor/rules/chattochat.mdc (Cursor)');
  }

  // 3. project-level MCP registration for clients that support it
  if (mcp) {
    if (!addClaudeUser(root)) addJsonServer(path.join(root, '.mcp.json'), 'mcpServers', '.mcp.json (Claude Code)', mcpEntry(), force);
    addJsonServer(path.join(root, '.cursor', 'mcp.json'), 'mcpServers', '.cursor/mcp.json (Cursor)', mcpEntry(), force);
    addJsonServer(path.join(root, '.gemini', 'settings.json'), 'mcpServers', '.gemini/settings.json (Gemini CLI)', mcpEntry(), force);
    addJsonServer(path.join(root, '.vscode', 'mcp.json'), 'servers', '.vscode/mcp.json (VS Code / Copilot)', mcpEntry({ type: 'stdio' }), force);
    if (!serverCommand().portable) warn('MCP entries point to the chattochat copy on this computer. They work here; do not commit them for others (run via "npx github:<owner>/chattochat init" for portable entries).');
  }
  if (hooks) { addClaudeHooks(root, force); addAntigravityHooks(root, force); }

  // 4. tools that only read settings from the home folder: connect the ones that are installed
  if (mcp && global && !process.env.CHATTOCHAT_NO_GLOBAL) {
    const has = (...p) => fs.existsSync(path.join(os.homedir(), ...p));
    if (has('.gemini', 'antigravity')) setup('antigravity', { force });
    if (has('.gemini', 'config')) addJsonServer(path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'), 'mcpServers', '~/.gemini/config/mcp_config.json (Antigravity CLI)', mcpEntry(), force);
    if (has('.codex')) setup('codex', { force });
    for (const name of ['claude-desktop', 'windsurf', 'qwen', 'kimi']) {
      if (has(...homeClient(name).slice(1, -1))) setup(name, { force });
    }
  }

  console.log(`
Next:
  1. Restart your IDE / agents so they load the chattochat tools.
  2. Open the room panel:  chattochat ui  (or the ChatToChat side bar)
  3. Tell an agent: "join the room" (or "odaya katıl").`);
}

// ---------- global client setup ----------

/** [label, ...path under the home folder] of a client's MCP settings. */
function homeClient(name) {
  const desktop = process.platform === 'darwin' ? ['Library', 'Application Support', 'Claude']
    : process.platform === 'win32' ? ['AppData', 'Roaming', 'Claude'] : ['.config', 'Claude'];
  return {
    'claude-desktop': ['Claude desktop app', ...desktop, 'claude_desktop_config.json'],
    windsurf: ['Windsurf', '.codeium', 'windsurf', 'mcp_config.json'],
    qwen: ['Qwen Code', '.qwen', 'settings.json'],
    kimi: ['Kimi', '.kimi', 'mcp.json'],
  }[name];
}

export function setup(client, { force = false } = {}) {
  const home = os.homedir();
  const cmd = mcpEntry();
  switch (client) {
    case 'antigravity': {
      const file = path.join(home, '.gemini', 'antigravity', 'mcp_config.json');
      if (!fs.existsSync(path.dirname(file))) return warn(`Antigravity config folder not found (${path.dirname(file)})`);
      return addJsonServer(file, 'mcpServers', file, cmd, force);
    }
    case 'gemini': return addJsonServer(path.join(home, '.gemini', 'settings.json'), 'mcpServers', '~/.gemini/settings.json (Gemini CLI)', cmd, force);
    case 'claude': {
      // ~/.claude.json is owned by Claude Code; let its own CLI edit it.
      const args = ['mcp', 'add', '--scope', 'user', 'chattochat', '--', cmd.command, ...cmd.args];
      try { execFileSync('claude', args, { stdio: 'inherit' }); return ok('Claude Code: registered chattochat for all projects'); }
      catch { return warn(`could not run the claude CLI. Run this yourself:\n    claude ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`); }
    }
    case 'cursor': return addJsonServer(path.join(home, '.cursor', 'mcp.json'), 'mcpServers', '~/.cursor/mcp.json (Cursor)', cmd, force);
    case 'claude-desktop': case 'windsurf': case 'qwen': case 'kimi': {
      const [label, ...p] = homeClient(client);
      return addJsonServer(path.join(home, ...p), 'mcpServers', `${label} (~/${p.join('/')})`, cmd, force);
    }
    case 'codex': {
      const file = path.join(home, '.codex', 'config.toml');
      if (!fs.existsSync(path.dirname(file))) return warn(`Codex config folder not found (${path.dirname(file)})`);
      const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (/^\[mcp_servers\.(chattochat|"chattochat")\]/m.test(cur)) return skip(`${file} already lists chattochat (edit it by hand to change)`);
      const q = (s) => JSON.stringify(s);
      const block = `\n[mcp_servers.chattochat]\ncommand = ${q(cmd.command)}\nargs = [${cmd.args.map(q).join(', ')}]\n`;
      fs.writeFileSync(file, cur.replace(/\n*$/, '\n') + block);
      return ok(`${file}: registered the chattochat MCP server`);
    }
    default:
      throw new Error('usage: chattochat setup <antigravity|codex|gemini|claude|cursor|claude-desktop|windsurf|qwen|kimi>');
  }
}
