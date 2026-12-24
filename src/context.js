// What a one-off advisor gets to read. Models called over an API cannot open
// files themselves, so the files asked for are put into the prompt. Nothing
// outside the project and nothing that looks like a secret is ever included.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAX_TOTAL = 200_000;
const SECRET = /(^|\/)(\.git|\.ssh|\.aws|node_modules)(\/|$)|(^|\/)\.(env|npmrc|netrc|pypirc)[^/]*$|\.(pem|key|p12|pfx|keystore|jks)$|(^|\/)[^/]*(secret|credential|service-?account|id_rsa|id_ed25519)[^/]*$/i;

export const isSecret = (rel) => SECRET.test(rel.split(path.sep).join('/'));

/** The requested project files as text. Anything left out is named, never silently dropped. */
export function readFiles(root, files = []) {
  const real = fs.realpathSync(root);
  const out = [], skipped = [];
  let total = 0;
  for (const f of (Array.isArray(files) ? files : [files]).slice(0, 40)) {
    try {
      const full = fs.realpathSync(path.resolve(real, String(f)));
      const rel = path.relative(real, full);
      if (rel.startsWith('..') || path.isAbsolute(rel)) { skipped.push(`${f} (outside the project)`); continue; }
      if (isSecret(rel)) { skipped.push(`${f} (looks like a secret)`); continue; }
      const st = fs.statSync(full);
      if (!st.isFile()) { skipped.push(`${f} (not a file)`); continue; }
      if (total + st.size > MAX_TOTAL) { skipped.push(`${f} (too big: at most ${MAX_TOTAL / 1000} KB per call)`); continue; }
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('\0')) { skipped.push(`${f} (not text)`); continue; }
      total += st.size;
      out.push(`--- ${rel} ---\n${text}`);
    } catch { skipped.push(`${f} (not found)`); }
  }
  return { text: out.join('\n'), skipped };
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
