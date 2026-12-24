// Is there a newer release? Asked from GitHub, which learns nothing but that
// somebody asked. Nothing is installed unless the user presses the button, and
// only a file whose checksum matches the one GitHub lists for the release.
import crypto from 'node:crypto';

export const REPO = 'lkskywlkr48-source/chattochat';
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOADS = `https://github.com/${REPO}/releases/download/`;
const MAX_BYTES = 20 * 1024 * 1024;
const HEADERS = { 'user-agent': 'chattochat-update-check', accept: 'application/vnd.github+json' };

/** True when version `a` ("1.2.3") is higher than `b`. */
export function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/** The newer release, or null. Releases without a verifiable file are ignored. */
export async function checkUpdate(current, get = fetch) {
  const res = await get(LATEST, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return null;
  const r = await res.json();
  const version = /^v?(\d+\.\d+\.\d+)$/.exec(r.tag_name ?? '')?.[1];
  if (!version || r.draft || r.prerelease || !isNewer(version, current)) return null;
  const asset = (r.assets ?? []).find((a) => a.name === `chattochat-${version}.vsix`);
  if (!asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest ?? '') || !String(asset.browser_download_url).startsWith(DOWNLOADS)) return null;
  return { version, url: asset.browser_download_url, sha256: asset.digest.slice(7), notes: `https://github.com/${REPO}/releases/tag/v${version}` };
}

/** Download the release file and prove it is the one listed. */
export async function download(update, get = fetch) {
  if (!String(update.url).startsWith(DOWNLOADS)) throw new Error('unexpected download address');
  const res = await get(update.url, { headers: { 'user-agent': HEADERS['user-agent'] }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_BYTES) throw new Error('the file is unexpectedly large');
  if (crypto.createHash('sha256').update(data).digest('hex') !== update.sha256) throw new Error('the downloaded file does not match its checksum, so it was not installed');
  return data;
}
