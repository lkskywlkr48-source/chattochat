// What the room panel shows and what it can do, shared by the browser panel
// (web.js) and the IDE extension. Everything here acts as "user".
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import { askFromUser, available } from './advisor.js';

/** Fingerprint of everything the panel shows; changes when it should refresh. */
export function fingerprint(root) {
  const parts = [];
  for (const name of ['messages.jsonl', 'members.json', 'tasks.json', 'locks.json', 'room.json', 'discussions.json', 'run.json']) {
    try { const s = fs.statSync(path.join(store.roomDir(root), name)); parts.push(`${s.size}:${s.mtimeMs}`); } catch { parts.push('-'); }
  }
  try { parts.push(String(fs.statSync(path.join(store.brainDir(root), 'STATE.md')).mtimeMs)); } catch { parts.push('-'); }
  return parts.join('|');
}

/** Panel data. `after` = last message number the panel already has. */
export function snapshot(root, after = 0) {
  let messages = store.readMessages(root, after);
  if (!after && messages.length > 300) messages = messages.slice(-300);
  return {
    root, project: path.basename(root), ready: fs.existsSync(store.brainDir(root)), messages,
    members: store.listMembers(root), lead: store.getLead(root),
    tasks: store.listTasks(root), locks: store.listLocks(root),
    run: { ...store.getRun(root), max: store.MAX_ROUNDS },
    state: store.readBrainFile(root, 'STATE.md', 20000),
    advisors: available(),
  };
}

/** Run a panel action. Throws with a readable message on bad input. */
export function act(root, action, body = {}) {
  switch (action) {
    case 'post':
      if (askFromUser(root, body.text)) return { asked: true };
      return store.post(root, { from: 'user', to: body.to, text: body.text });
    case 'task':
      return store.addTask(root, 'user', body);
    case 'task/update':
      return store.updateTask(root, 'user', body.id, body);
    case 'resume':
      return store.resumeRun(root, 'user', body);
    case 'clear':
      return store.clearRoom(root);
    case 'lead': {
      const who = store.setLead(root, body.name, 'user');
      store.post(root, { from: 'user', to: ['all'], text: `${who} now leads the room.` });
      return { lead: who };
    }
    default:
      throw new Error(`unknown action: ${action}`);
  }
}
