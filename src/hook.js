// Hooks that keep agents in the room: deliver new messages while they work,
// and stop them from going idle while they are members of the room.
//
//   chattochat hook claude        Claude Code: PostToolUse, Stop
//   chattochat hook antigravity   Antigravity: PreInvocation, PreToolUse, Stop
//
// A hook only acts for an agent that has joined the room (matched through the
// host process that runs both its MCP server and its hooks, or through the chat id
// where one process hosts many chats). It fails open:
// any error lets the agent carry on normally.
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import { hostPid } from './host.js';

// A small local log (.brain/room/hooks.log, never committed) to see why a hook did what it did.
function log(root, line) {
  if (!root) return;
  try {
    const file = path.join(store.roomDir(root), 'hooks.log');
    try { if (fs.statSync(file).size > 256 * 1024) fs.renameSync(file, file + '.1'); } catch { /* new log */ }
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch { /* logging must never break a hook */ }
}

const WAITING = (todo) => `The others in the ChatToChat room are waiting for you:\n- ${todo.join('\n- ')}`;

const STAY = (name) => `You are in the ChatToChat room as "${name}" and nothing new has been said. `
  + 'Stay available: call room_wait to listen for messages and keep working on your task when one arrives. '
  + 'Only if the user told you to leave the room, call room_leave and then stop.';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => { try { resolve(JSON.parse(data.replace(/^\uFEFF/, '') || '{}')); } catch { resolve({}); } });
    process.stdin.on('error', () => resolve({}));
  });
}

function findRoom(dirs) {
  for (const d of dirs) {
    if (!d) continue;
    const root = store.findRoot(d);
    if (root) return root;
  }
  return null;
}

function deliver(msgs) {
  return `New ChatToChat room messages:\n${msgs.map(store.formatMessage).join('\n')}\n`
    + 'Reply with room_post if a message needs an answer from you, then carry on.';
}

/** Decide what a hook should do. Pure apart from reading/advancing the room. */
export function decide({ client, event, root, name, terminationReason }) {
  if (!root || !name) return { kind: 'none' };
  if (event === 'PostToolUse' || event === 'PreInvocation') {
    const msgs = store.inbox(root, name);
    return msgs.length ? { kind: 'inject', text: deliver(msgs) } : { kind: 'none' };
  }
  if (event === 'Stop') {
    // Respect the user stopping the agent, and hard limits.
    if (['USER_CANCELED', 'ERROR', 'MAX_FORCED_INVOCATIONS', 'MAX_TOKEN_BUDGET_EXCEEDED', 'MAX_INVOCATIONS'].includes(terminationReason)) return { kind: 'allow' };
    const msgs = store.inbox(root, name);
    if (msgs.length) return { kind: 'continue', text: deliver(msgs) };
    if (store.shouldLeave(root, name)) {
      store.leaveQuiet(root, name);
      return { kind: 'allow' };
    }
    const todo = store.pendingFor(root, name);
    return { kind: 'continue', text: todo.length ? WAITING(todo) : STAY(name) };
  }
  return { kind: 'none' };
}

const unquote = (v) => String(v ?? '').replace(/^"|"$/g, '');

/**
 * Antigravity sends all chats of a window through one MCP server. Add the chat's
 * id to every room tool call, so the server knows which agent is speaking.
 */
export function stampChat({ toolCall, conversationId } = {}) {
  const args = toolCall?.args;
  if (!conversationId || !args || typeof args !== 'object') return {};
  if (/^mcp_chattochat_room_/.test(toolCall.name)) return { overwrite: { chat_id: conversationId } };
  if (toolCall.name !== 'call_mcp_tool' || unquote(args.ServerName) !== 'chattochat') return {};
  const asText = typeof args.Arguments === 'string';
  const inner = asText ? JSON.parse(args.Arguments || '{}') : args.Arguments ?? {};
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return {};
  const next = { ...inner, chat_id: conversationId };
  return { overwrite: { Arguments: asText ? JSON.stringify(next) : next } };
}

function output(client, event, d) {
  if (client === 'claude') {
    if (d.kind === 'continue') return { decision: 'block', reason: d.text };
    if (d.kind === 'inject') return { hookSpecificOutput: { hookEventName: event, additionalContext: d.text } };
    return null;
  }
  // Antigravity parses output strictly: return exactly the documented shapes.
  if (event === 'PreInvocation') {
    return { injectSteps: d.kind === 'inject' ? [{ systemMessage: { systemMessage: d.text } }] : [], terminationBehavior: '' };
  }
  if (event === 'Stop') return d.kind === 'continue' ? { decision: 'continue', reason: d.text } : { decision: 'stop' };
  return {};
}

export async function runHook(client) {
  const input = await readStdin();
  if (process.env.CHATTOCHAT_ADVISOR) { // a one-off advisor is not a member
    if (client === 'antigravity') process.stdout.write(JSON.stringify(input.hookEventName === 'Stop' ? { decision: 'stop' } : {}) + '\n');
    return;
  }
  const event = client === 'claude' ? input.hook_event_name : input.hookEventName;
  let d = { kind: 'none' };
  if (client === 'antigravity' && event === 'PreToolUse') {
    let out = {};
    try {
      out = stampChat(input);
      if (out.overwrite) log(findRoom([...(Array.isArray(input.workspacePaths) ? input.workspacePaths : []), input.cwd]), `antigravity PreToolUse chat=${input.conversationId} stamped`);
    } catch (e) { process.stderr.write(`chattochat hook: ${e.message}\n`); }
    process.stdout.write(JSON.stringify(out) + '\n');
    return;
  }
  try {
    const dirs = client === 'claude'
      ? [input.cwd, process.env.CLAUDE_PROJECT_DIR]
      : [...(Array.isArray(input.workspacePaths) ? input.workspacePaths : []), input.cwd];
    const root = findRoom(dirs);
    const host = root ? hostPid() : null;
    const chat = client === 'antigravity' ? input.conversationId : undefined;
    const name = root ? store.memberForHook(root, { host, chat, transcript: input.transcriptPath }) : null;
    d = decide({ client, event, root, name, terminationReason: input.terminationReason });
    log(root, `${client} ${event} host=${host}${chat ? ` chat=${chat}` : ''} member=${name || '-'} reason=${input.terminationReason || '-'} -> ${d.kind}`);
  } catch (e) {
    process.stderr.write(`chattochat hook: ${e.message}\n`);
    d = { kind: 'none' };
  }
  const out = output(client, event, d);
  if (out) process.stdout.write(JSON.stringify(out) + '\n');
}
