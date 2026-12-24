// External models over their HTTP APIs, for advisors. Keys live only in the
// user's home folder (~/.chattochat/config.json, never in a project) or in
// environment variables. A project can never change where a key is sent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const configFile = () => process.env.CHATTOCHAT_CONFIG || path.join(os.homedir(), '.chattochat', 'config.json');

export const PRESETS = {
  openai: { label: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY' },
  anthropic: { label: 'Anthropic (Claude)', type: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', keyEnv: 'ANTHROPIC_API_KEY' },
  'gemini-api': { label: 'Google Gemini', type: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyEnv: 'GEMINI_API_KEY' },
  openrouter: { label: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY' },
  xai: { label: 'xAI (Grok)', type: 'openai', baseUrl: 'https://api.x.ai/v1', keyEnv: 'XAI_API_KEY' },
  ollama: { label: 'Ollama (local, free)', type: 'openai', baseUrl: 'http://localhost:11434/v1', noKey: true },
  custom: { label: 'Other (OpenAI-compatible)', type: 'openai' },
};

export function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return {}; throw new Error(`cannot read ${configFile()}: ${e.message}`); }
}

function writeConfig(data) {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

/** A key must not travel unencrypted, except to this computer. */
function checkUrl(baseUrl) {
  const u = new URL(baseUrl);
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) throw new Error('the address must start with https://');
  return baseUrl.replace(/\/+$/, '');
}

const resolve = (name, cfg = {}) => ({ ...(PRESETS[name] ?? PRESETS.custom), ...cfg });
const keyOf = (p) => p.key || (p.keyEnv ? process.env[p.keyEnv] : '') || '';

export function saveProvider(name, { model, key = '', baseUrl = '' }) {
  if (!/^[a-z0-9][a-z0-9-]{0,20}$/.test(name) || ['claude', 'gemini', 'codex', 'cli'].includes(name)) throw new Error('name: lower-case letters, digits and -, and not claude, gemini or codex');
  const data = readConfig();
  const entry = { ...data.providers?.[name], model: String(model ?? '').trim(), ...(key && { key: key.trim() }), ...(baseUrl && { baseUrl: checkUrl(baseUrl.trim()) }) };
  const p = resolve(name, entry);
  if (!entry.model) throw new Error('choose a model');
  if (!p.baseUrl) throw new Error('this provider needs an address (base URL)');
  if (!p.noKey && !keyOf(p) && name !== 'custom' && PRESETS[name]) throw new Error('this provider needs an API key');
  data.providers = { ...data.providers, [name]: entry };
  writeConfig(data);
}

export function removeProvider(name) {
  const data = readConfig();
  if (!data.providers?.[name]) return false;
  delete data.providers[name];
  writeConfig(data);
  return true;
}

/** Providers ready to use: configured by the user. */
export function providers() {
  let all;
  try { all = readConfig().providers ?? {}; } catch { return []; }
  return Object.entries(all).filter(([name, cfg]) => { const p = resolve(name, cfg); return p.model && p.baseUrl; }).map(([name, cfg]) => ({ name, model: cfg.model }));
}

async function call(p, url, body, timeoutMs) {
  const key = keyOf(p);
  const headers = { 'content-type': 'application/json' };
  if (p.type === 'anthropic') Object.assign(headers, { 'x-api-key': key, 'anthropic-version': '2026-10-21' });
  else if (key) headers.authorization = `Bearer ${key}`;
  const hide = (s) => (key ? String(s).split(key).join('***') : String(s));
  let res, data;
  try {
    res = await fetch(`${checkUrl(p.baseUrl)}${url}`, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    data = await res.json().catch(() => ({}));
  } catch (e) { throw new Error(hide(e.name === 'TimeoutError' ? 'no answer in time' : `cannot reach ${p.baseUrl}: ${e.cause?.message || e.message}`)); }
  if (!res.ok) throw new Error(hide(`HTTP ${res.status}: ${data.error?.message || data.message || res.statusText}`).slice(0, 400));
  return data;
}

/** The models a provider offers, so the user can pick one. */
export async function listModels(name, { key = '', baseUrl = '' } = {}) {
  const p = resolve(name, { ...readConfig().providers?.[name], ...(key && { key }), ...(baseUrl && { baseUrl }) });
  if (!p.baseUrl) throw new Error('this provider needs an address (base URL)');
  const data = await call(p, p.type === 'anthropic' ? '/models?limit=100' : '/models', null, 30_000);
  return (data.data ?? []).map((m) => String(m.id).replace(/^models\//, ''));
}

/** Ask for a thinking depth; models that do not know the setting are asked again without it. */
async function post(p, url, body, extra, timeoutMs) {
  try { return await call(p, url, { ...body, ...extra }, timeoutMs); }
  catch (e) {
    if (!extra || !/^HTTP 400/.test(e.message) || !/effort|reasoning|output_config|unknown|unrecogni|unsupported|not supported/i.test(e.message)) throw e;
    return call(p, url, body, timeoutMs);
  }
}

/** One question, one answer. */
export async function chat(name, prompt, timeoutMs, { model, effort } = {}) {
  const cfg = readConfig().providers?.[name];
  if (!cfg) throw new Error(`provider "${name}" is not set up`);
  const p = resolve(name, cfg);
  const messages = [{ role: 'user', content: prompt }];
  const id = model || p.model;
  if (p.type === 'anthropic') {
    const data = await post(p, '/messages', { model: id, max_tokens: 16000, messages }, effort && { output_config: { effort } }, timeoutMs);
    if (data.stop_reason === 'refusal') throw new Error('the model declined to answer');
    const text = (data.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
    if (!text) throw new Error('empty answer');
    return text;
  }
  const data = await post(p, '/chat/completions', { model: id, messages }, effort && { reasoning_effort: effort }, timeoutMs);
  const text = String(data.choices?.[0]?.message?.content ?? '').trim();
  if (!text) throw new Error('empty answer');
  return text;
}
