// ChatToChat for VS Code-based IDEs (Antigravity, VS Code, Cursor, Windsurf…).
// Shows the room of the open workspace in the side bar. It reads and writes
// <project>/.brain/room directly: no local server, nothing to start.
'use strict';
const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs');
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
    const [store, panel] = await Promise.all([load('store.js'), load('panel.js')]);
    core = { store, panel };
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
    const reply = (data, error) => this.view?.webview.postMessage({ type: 'reply', id: m.id, data, error });
    try {
      const where = currentRoot();
      if (m.type === 'snapshot') {
        if (!where?.ready) return reply(emptySnapshot(where?.root));
        if (this.view?.visible) this.markSeen();
        return reply(core.panel.snapshot(where.root, Number(m.after) || 0));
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

// ---------- commands ----------

function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

async function setupWorkspace() {
  const folders = vscode.workspace.workspaceFolders || [];
  if (!folders.length) return vscode.window.showWarningMessage(vscode.l10n.t('Open a project folder first.'));
  const folder = folders.length === 1 ? folders[0]
    : await vscode.window.showWorkspaceFolderPick({ placeHolder: vscode.l10n.t('Where should ChatToChat be set up?') });
  if (!folder) return;
  const bin = path.join(ctx.extensionPath, 'lib', 'bin', 'chattochat.js');
  // Runs with the user's own Node.js, so the agents' MCP server and hooks use it too.
  const steps = [`node ${shq(bin)} init`];
  if (/antigravity/i.test(vscode.env.appName)) steps.push(`node ${shq(bin)} setup antigravity`);
  const term = vscode.window.createTerminal({ name: 'ChatToChat', cwd: folder.uri.fsPath });
  term.show();
  term.sendText(steps.join(' && '));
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

async function activate(context) {
  ctx = context;
  await loadCore();
  const room = new Room();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW, room, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('chattochat.setup', setupWorkspace),
    vscode.commands.registerCommand('chattochat.say', messageAll),
    vscode.commands.registerCommand('chattochat.setLead', chooseLead),
    room,
  );
  room.start();
}

function deactivate() {}

module.exports = { activate, deactivate };
