// ChatToChat for VS Code-based IDEs (Antigravity, VS Code, Cursor, Windsurf…).
// Shows the room of the open workspace in the side bar. It reads and writes
// <project>/.brain/room directly: no local server, nothing to start.
'use strict';
const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const VIEW = 'chattochat.room';
const TICK_MS = 700;

let core; // { store, panel } loaded from the bundled CLI (ES modules)
let ctx;

async function loadCore() {
  if (!core) {
    const dir = path.join(ctx.extensionPath, 'lib', 'src');
    const load = (f) => import(pathToFileURL(path.join(dir, f)).href);
    const [store, panel, providers, update] = await Promise.all([load('store.js'), load('panel.js'), load('providers.js'), load('update.js')]);
    core = { store, panel, providers, update };
  }
  return core;
}

/** Project root: the first workspace folder that has (or sits inside) a .brain/. */
function currentRoot() {
  const folders = vscode.workspace.workspaceFolders || [];
  for (const f of folders) {
    const r = core.store.findRoot(f.uri.fsPath);
    if (r) return { root: r, ready: true };
  }
  return folders.length ? { root: folders[0].uri.fsPath, ready: false } : null;
}

function emptySnapshot(root) {
  return { root, project: path.basename(root || ''), ready: false, messages: [], members: [], lead: null, tasks: [], locks: [], state: '' };
}

// ---------- new versions ----------

const CHECK_MS = 6 * 60 * 60 * 1000;
let update = null; // the newer release, once found
let room = null;

async function lookForUpdate() {
  if (!vscode.workspace.getConfiguration('chattochat').get('checkForUpdates', true)) return;
  const found = await core.update.checkUpdate(ctx.extension.packageJSON.version).catch(() => null);
  if (!found || found.version === update?.version) return;
  update = found;
  room?.view?.webview.postMessage({ type: 'change' });
  if (ctx.globalState.get('offered') === found.version) return; // the banner stays, the pop-up comes once
  await ctx.globalState.update('offered', found.version);
  const now = vscode.l10n.t('Update now'), notes = vscode.l10n.t('What\'s new');
  const pick = await vscode.window.showInformationMessage(vscode.l10n.t('ChatToChat {0} is available.', found.version), now, notes);
  if (pick === now) installUpdate();
  else if (pick === notes) vscode.env.openExternal(vscode.Uri.parse(found.notes));
}

async function installUpdate() {
  const u = update;
  if (!u || u.busy) return;
  u.busy = true;
  room?.view?.webview.postMessage({ type: 'change' });
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Downloading ChatToChat {0}…', u.version) }, async () => {
      const data = await core.update.download(u);
      const dir = ctx.globalStorageUri.fsPath;
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `chattochat-${u.version}.vsix`);
      fs.writeFileSync(file, data);
      await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(file));
      fs.rmSync(file, { force: true });
    });
    update = null;
    const reload = vscode.l10n.t('Reload window');
    const pick = await vscode.window.showInformationMessage(vscode.l10n.t('ChatToChat {0} is installed. Reload the window, then start your agents again.', u.version), reload);
    if (pick === reload) vscode.commands.executeCommand('workbench.action.reloadWindow');
  } catch (e) {
    u.busy = false;
    room?.view?.webview.postMessage({ type: 'change' });
    vscode.window.showErrorMessage(vscode.l10n.t('Update failed: {0}', e.message));
  }
}

class Room {
  constructor() {
    this.view = null;
    this.where = null;
    this.print = '';
    this.timer = null;
  }

  // ---------- read state ----------

  seenKey() { return `seen:${this.where?.root}`; }
  lastN() {
    const all = core.store.readMessages(this.where.root, 0);
    return all.length ? all[all.length - 1].n : 0;
  }

  /** Called on every tick: notice changes, push them to the panel, update the badge. */
  tick() {
    const where = currentRoot();
    const moved = where?.root !== this.where?.root || where?.ready !== this.where?.ready;
    this.where = where;
    if (!where) return this.setBadge(0);
    const print = where.ready ? core.panel.fingerprint(where.root) : 'none';
    if (!moved && print === this.print) return;
    this.print = print;
    if (where.ready) this.onMessages(moved);
    this.view?.webview.postMessage({ type: 'change' });
  }

  onMessages(moved) {
    const { root } = this.where;
    const state = ctx.workspaceState;
    // First time in this project: don't flag the old history as new.
    if (state.get(this.seenKey()) === undefined) state.update(this.seenKey(), this.lastN());
    const seen = state.get(this.seenKey(), 0);
    const notified = Math.max(state.get(`notified:${root}`, 0), seen);
    const fresh = core.store.readMessages(root, seen).filter((m) => core.store.isFor(m, 'user'));

    if (this.view?.visible) { this.markSeen(); return; }
    this.setBadge(fresh.length);
    if (moved) return;
    // Pop up only what an agent addressed to the user directly.
    for (const m of fresh.filter((x) => x.n > notified && x.to.includes('user'))) {
      const open = vscode.l10n.t('Open room');
      vscode.window.showInformationMessage(`ChatToChat · ${m.from}: ${m.text.slice(0, 240)}`, open)
        .then((pick) => { if (pick === open) vscode.commands.executeCommand(`${VIEW}.focus`); });
    }
    if (fresh.length) state.update(`notified:${root}`, fresh[fresh.length - 1].n);
  }

  markSeen() {
    if (!this.where?.ready) return;
    ctx.workspaceState.update(this.seenKey(), this.lastN());
    this.setBadge(0);
  }

  setBadge(n) {
    if (!this.view) return;
    this.view.badge = n ? { value: n, tooltip: vscode.l10n.t('{0} new messages', n) } : undefined;
  }

  // ---------- the panel ----------

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((m) => this.onPanel(m));
    view.onDidChangeVisibility(() => { if (view.visible) this.markSeen(); });
    view.onDidDispose(() => { this.view = null; });
    this.markSeen();
  }

  html(webview) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const lang = (vscode.env.language || 'en').toLowerCase().split('-')[0].replace(/[^a-z]/g, '');
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:; font-src ${webview.cspSource};`;
    return fs.readFileSync(path.join(ctx.extensionPath, 'lib', 'src', 'ui.html'), 'utf8')
      .replace('<html lang="en">', `<html lang="en" data-host="vscode" data-lang="${lang}">`)
      .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">`)
      .replace('<script>', `<script nonce="${nonce}">`);
  }

  async onPanel(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'setup') return vscode.commands.executeCommand('chattochat.setup');
    if (m.type === 'update') return installUpdate();
    if (m.type === 'update-notes') return update && vscode.env.openExternal(vscode.Uri.parse(update.notes));
    const reply = (data, error) => this.view?.webview.postMessage({ type: 'reply', id: m.id, data, error });
    try {
      const where = currentRoot();
      if (m.type === 'snapshot') {
        const news = update && { version: update.version, busy: update.busy };
        if (!where?.ready) return reply({ ...emptySnapshot(where?.root), update: news });
        if (this.view?.visible) this.markSeen();
        return reply({ ...core.panel.snapshot(where.root, Number(m.after) || 0), update: news });
      }
      if (m.type === 'act') {
        if (!where?.ready) throw new Error(vscode.l10n.t('ChatToChat is not set up in this folder yet.'));
        return reply(core.panel.act(where.root, String(m.action), m.body || {}));
      }
    } catch (e) {
      reply(undefined, e.message || String(e));
    }
  }

  start() { this.timer = setInterval(() => { try { this.tick(); } catch { /* keep ticking */ } }, TICK_MS); }
  dispose() { clearInterval(this.timer); }
}

// ---------- stable copy of the CLI ----------

// MCP configs and hooks must not point into this extension's folder: its name
// carries the version and the folder is deleted on update. Keep a copy of the
// CLI at ~/.chattochat/lib and point everything there instead.
const STABLE = path.join(os.homedir(), '.chattochat', 'lib');
const STABLE_BIN = path.join(STABLE, 'bin', 'chattochat.js');

function treeHash(dir) {
  const h = crypto.createHash('sha1');
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name), r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p, r);
      else if (e.name !== '.hash') { h.update(r); h.update(fs.readFileSync(p)); }
    }
  })(dir, '');
  return h.digest('hex');
}

function installStableCopy() {
  const src = path.join(ctx.extensionPath, 'lib');
  const hash = treeHash(src);
  try { if (fs.readFileSync(path.join(STABLE, '.hash'), 'utf8') === hash) return; } catch { /* not there yet */ }
  const fresh = `${STABLE}.new`, old = `${STABLE}.old`;
  fs.rmSync(fresh, { recursive: true, force: true });
  fs.cpSync(src, fresh, { recursive: true });
  fs.writeFileSync(path.join(fresh, '.hash'), hash);
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(STABLE)) fs.renameSync(STABLE, old);
  fs.renameSync(fresh, STABLE);
  fs.rmSync(old, { recursive: true, force: true });
}

// ---------- commands ----------

function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

async function setupWorkspace() {
  const folders = vscode.workspace.workspaceFolders || [];
  if (!folders.length) return vscode.window.showWarningMessage(vscode.l10n.t('Open a project folder first.'));
  const folder = folders.length === 1 ? folders[0]
    : await vscode.window.showWorkspaceFolderPick({ placeHolder: vscode.l10n.t('Where should ChatToChat be set up?') });
  if (!folder) return;
  try { installStableCopy(); } catch (e) { return vscode.window.showErrorMessage(e.message); }
  // Runs with the user's own Node.js, so the agents' MCP server and hooks use it too.
  const steps = [`node ${shq(STABLE_BIN)} init`];
  if (/antigravity/i.test(vscode.env.appName)) steps.push(`node ${shq(STABLE_BIN)} setup antigravity`);
  const term = vscode.window.createTerminal({ name: 'ChatToChat', cwd: folder.uri.fsPath });
  term.show();
  const code = await runInTerminal(term, steps.join(' && '));
  if (code !== undefined && code !== 0) {
    return vscode.window.showErrorMessage(vscode.l10n.t('ChatToChat setup failed. See the ChatToChat terminal. Is Node.js 18 or newer installed?'));
  }
  vscode.window.showInformationMessage(
    vscode.l10n.t('ChatToChat is set up. Now restart your agents (close and reopen them, or start a new chat) so they get the room tools. Then tell the first agent: "join the room".'),
    { modal: true },
  );
}

/** Run a command in the terminal; resolves with its exit code when the IDE can tell, else undefined. */
function runInTerminal(term, command) {
  return new Promise((resolve) => {
    const run = (si) => {
      const exec = si.executeCommand(command);
      const sub = vscode.window.onDidEndTerminalShellExecution?.((e) => {
        if (e.execution === exec) { sub.dispose(); resolve(e.exitCode); }
      });
      if (!sub) resolve(undefined);
    };
    if (term.shellIntegration) return run(term.shellIntegration);
    if (!vscode.window.onDidChangeTerminalShellIntegration) { term.sendText(command); return resolve(undefined); }
    const wait = vscode.window.onDidChangeTerminalShellIntegration((e) => {
      if (e.terminal === term) { wait.dispose(); clearTimeout(timer); run(e.shellIntegration); }
    });
    // No shell integration (some shells): just type the command.
    const timer = setTimeout(() => { wait.dispose(); term.sendText(command); setTimeout(() => resolve(undefined), 4000); }, 4000);
  });
}

async function pickMember(placeHolder) {
  const where = currentRoot();
  if (!where?.ready) return vscode.window.showWarningMessage(vscode.l10n.t('ChatToChat is not set up in this folder yet.'));
  const lead = core.store.getLead(where.root);
  const items = core.store.listMembers(where.root).filter((m) => m.status !== 'left')
    .map((m) => ({ label: m.name, description: [m.name === lead ? vscode.l10n.t('lead') : '', m.model, m.tool].filter(Boolean).join(' · ') }));
  if (!items.length) return vscode.window.showInformationMessage(vscode.l10n.t('No agents have joined yet.'));
  const pick = await vscode.window.showQuickPick(items, { placeHolder });
  return pick && { root: where.root, name: pick.label };
}

async function chooseLead() {
  const pick = await pickMember(vscode.l10n.t('Who should lead the room?'));
  if (!pick) return;
  try { core.panel.act(pick.root, 'lead', { name: pick.name }); }
  catch (e) { vscode.window.showErrorMessage(e.message); }
}

async function messageAll() {
  const where = currentRoot();
  if (!where?.ready) return vscode.window.showWarningMessage(vscode.l10n.t('ChatToChat is not set up in this folder yet.'));
  const text = await vscode.window.showInputBox({ prompt: vscode.l10n.t('Message to every agent in the room'), placeHolder: '@name …' });
  if (!text?.trim()) return;
  try { core.panel.act(where.root, 'post', { text, to: [] }); }
  catch (e) { vscode.window.showErrorMessage(e.message); }
}

/** Connect or remove an API model. The key goes straight to the home-folder config, never through the chat. */
async function apiModels() {
  const p = core.providers;
  const t = (s, ...a) => vscode.l10n.t(s, ...a);
  const have = p.providers();
  const items = [
    ...Object.entries(p.PRESETS).map(([id, x]) => ({ id, label: x.label, description: have.find((h) => h.name === id)?.model || '' })),
    ...have.map((h) => ({ id: h.name, remove: true, label: t('Remove {0}', h.name), description: h.model })),
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: t('Which model service do you want to connect?') });
  if (!pick) return;
  try {
    if (pick.remove) { p.removeProvider(pick.id); return vscode.window.showInformationMessage(t('Removed {0}', pick.id)); }
    let name = pick.id, baseUrl = '', key = '';
    if (name === 'custom') {
      name = (await vscode.window.showInputBox({ prompt: t('A short name for this service'), ignoreFocusOut: true }))?.trim().toLowerCase();
      if (!name) return;
      baseUrl = await vscode.window.showInputBox({ prompt: t('Address (OpenAI-compatible base URL)'), placeHolder: 'https://…/v1', ignoreFocusOut: true });
      if (!baseUrl) return;
    }
    if (!p.PRESETS[pick.id].noKey) {
      key = await vscode.window.showInputBox({ prompt: t('API key (kept only on this computer)'), password: true, ignoreFocusOut: true });
      if (key === undefined) return;
    }
    let models = [];
    try { models = await p.listModels(name, { key, baseUrl }); }
    catch (e) { if (/HTTP 40[13]/.test(e.message)) throw e; }
    const model = models.length
      ? await vscode.window.showQuickPick(models, { placeHolder: t('Which model?'), ignoreFocusOut: true })
      : await vscode.window.showInputBox({ prompt: t('Model name'), ignoreFocusOut: true });
    if (!model) return;
    p.saveProvider(name, { model, key, baseUrl });
    vscode.window.showInformationMessage(t('{0} is ready. Agents can now call it as "{0}".', name));
  } catch (e) {
    vscode.window.showErrorMessage(e.message);
  }
}

async function activate(context) {
  ctx = context;
  await loadCore();
  try { installStableCopy(); } catch { /* retried by the setup command */ }
  room = new Room();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW, room, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('chattochat.setup', setupWorkspace),
    vscode.commands.registerCommand('chattochat.say', messageAll),
    vscode.commands.registerCommand('chattochat.setLead', chooseLead),
    vscode.commands.registerCommand('chattochat.apiModels', apiModels),
    room,
  );
  room.start();
  const first = setTimeout(lookForUpdate, 5000), again = setInterval(lookForUpdate, CHECK_MS);
  context.subscriptions.push({ dispose: () => { clearTimeout(first); clearInterval(again); } });
}

function deactivate() {}

module.exports = { activate, deactivate };
