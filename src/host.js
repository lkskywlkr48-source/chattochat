// Finds the IDE / agent process that hosts the current process, skipping
// shells and launchers. An agent's MCP server and its hooks are both started
// by the same host (the `claude` process, Antigravity's `agy`, Codex, …), so
// comparing host pids tells a hook which room member it belongs to.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const WRAPPERS = new Set(['node', 'npm', 'npx', 'npm-cli', 'sh', 'bash', 'zsh', 'dash', 'fish', 'env', 'timeout', 'login', 'sudo', 'nice']);

function parentOf(pid) {
  const out = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const m = out.match(/^(\d+)\s+(.*)$/);
  return m ? { ppid: Number(m[1]), comm: path.basename(m[2].trim()).replace(/^-/, '') } : null;
}

function commOf(pid) {
  return path.basename(execFileSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()).replace(/^-/, '');
}

/** The pid of the nearest ancestor that is not a shell or launcher, or null. */
export function hostPid() {
  if (process.env.CHATTOCHAT_HOST_PID) return Number(process.env.CHATTOCHAT_HOST_PID) || null; // tests
  if (process.platform === 'win32') return null;
  try {
    let pid = process.ppid;
    for (let i = 0; i < 12 && pid > 1; i++) {
      if (!WRAPPERS.has(commOf(pid))) return pid;
      const p = parentOf(pid);
      if (!p) return null;
      pid = p.ppid;
    }
  } catch { /* ps unavailable */ }
  return null;
}
