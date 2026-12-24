// What a one-off advisor gets to read. Models called over an API cannot open
// files themselves, so the files asked for are put into the prompt. Nothing
// outside the project and nothing that looks like a secret is ever included.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAX_TOTAL = 200_000;
const SECRET = /(^|\/)(\.git|\.ssh|\.aws|node_modules)(\/|$)|(^|\/)\.(env|npmrc|netrc|pypirc)[^/]*$|\.(pem|key|p12|pfx|keystore|jks)$|(^|\/)[^/]*(secret|credential|service-?account|id_rsa|id_ed25519)[^/]*$/i;

export const isSecret = (rel) => SECRET.test(rel.split(path.sep).join('/'));

// Keys pasted into ordinary files. Masked before anything leaves the computer.
const KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|xai-[A-Za-z0-9]{20,})/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];
// password = "…", api_key: '…', and the password in scheme://user:password@host
const ASSIGNED = /((?:api[_-]?key|secret|token|passw(?:or)?d)["']?\s*[:=]\s*)(["'])[^"'\n]{8,}\2/gi;
const IN_URL = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]{3,}@/gi;

export function redact(text) {
  let out = String(text);
  for (const re of KEYS) out = out.replace(re, '[hidden secret]');
  return out.replace(ASSIGNED, '$1$2[hidden secret]$2').replace(IN_URL, '$1[hidden secret]@');
}

const SKIP_DIRS = /^(\..*|node_modules|dist|build|out|coverage|vendor|target|__pycache__)$/;
const BINARY = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|vsix|mp4|mov|mp3|woff2?|ttf|so|dylib|exe|bin|lock)$/i;
const MAX_FILES = 40;

/** Files inside a folder, without dependencies, build output or links. */
function walk(dir, found = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (found.length > MAX_FILES) break;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) walk(p, found); }
    else if (e.isFile() && !BINARY.test(e.name)) found.push(p);
  }
  return found;
}

/** The requested project files and folders as text. Anything left out is named, never silently dropped. */
export function readFiles(root, files = []) {
  const real = fs.realpathSync(root);
  const out = [], skipped = [], names = [];
  let total = 0, count = 0;
  const inside = (full) => { const rel = path.relative(real, full); return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel; };
  const add = (full, label) => {
    const rel = inside(full);
    if (rel === null) return skipped.push(`${label} (outside the project)`);
    if (isSecret(rel)) return skipped.push(`${label} (looks like a secret)`);
    if (count >= MAX_FILES) return skipped.push(`${label} (at most ${MAX_FILES} files per call)`);
    const st = fs.statSync(full);
    if (!st.isFile()) return skipped.push(`${label} (not a file)`);
    if (total + st.size > MAX_TOTAL) return skipped.push(`${label} (too big: at most ${MAX_TOTAL / 1000} KB per call)`);
    const text = fs.readFileSync(full, 'utf8');
    if (text.includes('\0')) return skipped.push(`${label} (not text)`);
    total += st.size; count += 1; names.push(rel);
    return out.push(`--- ${rel} ---\n${text}`);
  };
  for (const f of (Array.isArray(files) ? files : [files]).slice(0, MAX_FILES)) {
    try {
      const full = fs.realpathSync(path.resolve(real, String(f)));
      if (!fs.statSync(full).isDirectory()) { add(full, f); continue; }
      const rel = inside(full);
      if (rel === null) { skipped.push(`${f} (outside the project)`); continue; }
      if (rel && isSecret(rel)) { skipped.push(`${f} (looks like a secret)`); continue; }
      for (const p of walk(full)) add(p, path.relative(real, p));
    } catch { skipped.push(`${f} (not found)`); }
  }
  return { text: out.join('\n'), skipped, names };
}

/** Uncommitted changes, for a check before commit. Secret files are left out. */
export function gitDiff(root) {
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 });
  try {
    const names = [...new Set([...git('diff', '--name-only', '--relative', 'HEAD').split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')])].filter((n) => n && !isSecret(n));
    if (!names.length) return '';
    const tracked = new Set(git('ls-files').split('\n'));
    const old = names.filter((n) => tracked.has(n)), fresh = names.filter((n) => !tracked.has(n));
    const diff = old.length ? git('diff', '--no-ext-diff', '--relative', 'HEAD', '--', ...old) : '';
    const added = fresh.length ? readFiles(root, fresh).text : '';
    const all = `${diff}\n${added}`.trim();
    return all.length > MAX_TOTAL ? `${all.slice(0, MAX_TOTAL)}\n(cut: the changes are bigger than ${MAX_TOTAL / 1000} KB)` : all;
  } catch { return ''; }
}
