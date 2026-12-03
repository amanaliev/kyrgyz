// ololo live котормо — stage speech -> ASR -> Claude translation (ky/ru/en) -> WebSocket -> phones
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { attachQuiz } from './quiz.js';
import makeGlossary from './glossary.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const OPERATOR_KEY = process.env.OPERATOR_KEY || '';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const SONIOX_API_KEY = process.env.SONIOX_API_KEY || '';
const SONIOX_MODEL = process.env.SONIOX_MODEL || 'stt-rt-v6';
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || '';
const ELEVENLABS_MODEL = process.env.ELEVENLABS_MODEL || 'scribe_v3_live';
// Glossaries live on the Render disk (see glossary.js); the repo .txt files only seed them on the first run
const GL_SEEDS = { un: ['glossary-un.txt'], creapark: ['glossary.txt', 'glossary-residents.txt'] };
// Event profiles: branding of the viewer and operator pages plus the glossary that goes with the event
const PROFILES = {
  un: { title: 'UN Kyrgyzstan · котормо', event: 'UN Kyrgyzstan · CSO consultation', logo: '/brand/un/logo.png', mark: '/brand/un/mark.png', alt: 'United Nations Kyrgyzstan', asr: () => GL.active('un'), full: () => GL.active('un') },
  creapark: { title: 'CreaPark 2026 · котормо', event: '', logo: '/brand/logo.png', mark: '/brand/mark.png', alt: 'CreaPark', asr: () => GL.active('creapark'), full: () => GL.active('creapark') },
};
const prof = () => PROFILES[state.profile] || PROFILES.un;
const asrGlossary = () => [state.glossary, prof().asr()].filter(Boolean).join('\n');
const fullGlossary = () => [state.glossary, prof().full()].filter(Boolean).join('\n');
const escAttr = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function brandHtml(html) {
  const p = prof(), name = state.profile in PROFILES ? state.profile : 'un';
  if (name === 'creapark') return html;
  return html
    .replace('<title>CreaPark 2026 · котормо</title>', '<title>' + escAttr(p.title) + '</title>')
    .replace(/\/brand\/logo\.png/g, p.logo).replace(/\/brand\/mark\.png/g, p.mark)
    .replace(/alt="CreaPark"/g, 'alt="' + escAttr(p.alt) + '"')
    .replace(/(<img id="logo"[^>]*>)/, '$1<span class="event">' + escAttr(p.event) + '</span>')
    .replace(/(<img class="logo"[^>]*>)/, '$1<span class="event">' + escAttr(p.event) + '</span>')
    .replace(/<img ([^>]*src="\/brand\/un\/[^"]+"[^>]*)>/g, (m, a) => a.includes('onerror') ? m : '<img ' + a + ' onerror="this.remove()">')
    .replace('<body', '<body data-profile="' + name + '"');
}

process.on('uncaughtException', e => console.error('uncaught', e && e.stack || e));
process.on('unhandledRejection', e => console.error('unhandled', e && e.stack || e));
const BOOT = Date.now();
const events = [];
const ev = (...a) => { const line = new Date().toISOString().slice(11, 19) + ' ' + a.join(' '); events.push(line); if (events.length > 80) events.shift(); console.log(line); };
const audioIn = { bytes: 0, peak: 0, lastAt: 0 };
let opReconnects = 0;
if (!OPERATOR_KEY) console.warn('WARNING: OPERATOR_KEY is empty, operator page is open to anyone');

// ---------- cost tracking (estimates from public tariffs, USD) ----------
const num = (v, d) => (v !== undefined && v !== '' && !isNaN(+v)) ? +v : d;
const PRICE = {
  sonioxHour: num(process.env.SONIOX_USD_PER_HOUR, 0.12),
  elevenHour: num(process.env.ELEVENLABS_USD_PER_HOUR, 0.27),   // Scribe v3 Live 0.22 + keyterms 0.05
  claudeIn: num(process.env.CLAUDE_USD_IN_MTOK, 2), claudeOut: num(process.env.CLAUDE_USD_OUT_MTOK, 10),
  claudeCacheWrite: num(process.env.CLAUDE_USD_CACHE_WRITE_MTOK, 2.5), claudeCacheRead: num(process.env.CLAUDE_USD_CACHE_READ_MTOK, 0.1),
  renderMonth: num(process.env.RENDER_USD_PER_MONTH, 7),
};
// Usage is kept as one bucket per minute so any period can be priced later
const dataErrors = [];
function writableDir(d) {
  if (!d) return null;
  try { fs.mkdirSync(d, { recursive: true }); const probe = path.join(d, '.probe'); fs.writeFileSync(probe, String(Date.now())); fs.unlinkSync(probe); return d; }
  catch (e) { dataErrors.push(d + ': ' + e.code); return null; }
}
const DATA = writableDir(process.env.DATA_DIR || '') || writableDir(path.join(__dir, 'data')) || '/tmp';
console.log('data dir', DATA, process.env.DATA_DIR && DATA !== process.env.DATA_DIR ? '(DATA_DIR not writable, using fallback: attach a Render disk)' : '');
const USAGE_DIR = DATA;
const USAGE_FILE = path.join(USAGE_DIR, 'usage.jsonl');
const usage = new Map();            // minute (ms) -> {ss, es, ti, to, cw, cr, calls}
const flushed = new Set();
const blank = () => ({ ss: 0, es: 0, ti: 0, to: 0, cw: 0, cr: 0, calls: 0 });
try {
  for (const line of fs.readFileSync(USAGE_FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); const b = usage.get(r.m) || blank(); for (const k in b) b[k] += r[k] || 0; usage.set(r.m, b); flushed.add(r.m); } catch {}
  }
  console.log('usage restored', usage.size, 'minutes');
} catch {}
function addUsage(k, v) { const m = Math.floor(Date.now() / 60000) * 60000; const b = usage.get(m) || blank(); b[k] += v; usage.set(m, b); }
function flushUsage(all) {
  const cur = Math.floor(Date.now() / 60000) * 60000; const lines = [];
  for (const [m, b] of usage) if (!flushed.has(m) && (all || m < cur)) { lines.push(JSON.stringify({ m, ...b })); flushed.add(m); }
  if (lines.length) try { fs.appendFileSync(USAGE_FILE, lines.join('\n') + '\n'); } catch (e) { console.error('usage write', e.message); }
}
setInterval(() => flushUsage(false), 30000);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { flushUsage(true); process.exit(0); });
function priceOf(t) {
  const soniox = t.ss / 3600 * PRICE.sonioxHour, elevenlabs = t.es / 3600 * PRICE.elevenHour;
  const claude = (t.ti * PRICE.claudeIn + t.to * PRICE.claudeOut + t.cw * PRICE.claudeCacheWrite + t.cr * PRICE.claudeCacheRead) / 1e6;
  return { soniox, elevenlabs, claude, total: soniox + elevenlabs + claude };
}
// Actual Soniox spend per UTC day, straight from Soniox (covers days before our own ledger existed)
const sonioxActual = { days: new Map(), at: 0 };
async function refreshSoniox() {
  if (!SONIOX_API_KEY) return;
  try {
    const end = new Date().toISOString().slice(0, 19) + 'Z', start = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 19) + 'Z';
    const r = await fetch(`https://api.soniox.com/v1/usage/summary?start_time=${start}&end_time=${end}`, { headers: { Authorization: `Bearer ${SONIOX_API_KEY}` } });
    if (!r.ok) return;
    const t = (await r.json()).total || {};
    const m = new Map(); (t.days || []).forEach((d, i) => { const v = Number((t.cost_usd || [])[i]) || 0; if (v) m.set(d, v); });
    sonioxActual.days = m; sonioxActual.at = Date.now();
  } catch (e) { console.error('soniox usage', e.message); }
}
refreshSoniox(); setInterval(refreshSoniox, 5 * 60000);
function sonioxFor(from, to) {
  let sum = 0, first = 0;
  for (const [d, v] of sonioxActual.days) {
    const start = Date.parse(d + 'T00:00:00Z');   // a Soniox UTC day starts at 06:00 Bishkek of the same date: count it there
    if (start < from || start > to) continue;
    sum += v; if (!first || start < first) first = start;
  }
  return { sum, first };
}
// Past spend entered by hand from provider dashboards (days before our ledger existed)
let manualUsage = [];
try { manualUsage = JSON.parse(fs.readFileSync(path.join(__dir, 'usage-manual.json'), 'utf8')).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.day) && ['claude', 'soniox', 'elevenlabs'].includes(r.provider) && Number(r.usd) >= 0); } catch {}
function manualFor(provider, from, to) {
  let sum = 0, first = 0;
  for (const r of manualUsage) {
    if (r.provider !== provider) continue;
    const start = Date.parse(r.day + 'T00:00:00+06:00'), end = start + 864e5 - 1;
    if (end < from || start > to) continue;
    sum += Number(r.usd); if (!first || start < first) first = start;
  }
  return { sum, first };
}
function usageReport(from, to) {
  const t = blank(); let first = 0, last = 0; const byDay = new Map();
  for (const [m, b] of usage) {
    if (m < from || m > to) continue;
    for (const k in t) t[k] += b[k];
    if (!first || m < first) first = m; if (m > last) last = m;
    const d = new Date(m + 6 * 3600e3).toISOString().slice(0, 10);
    const day = byDay.get(d) || blank(); for (const k in day) day[k] += b[k]; byDay.set(d, day);
  }
  const allFirst = Math.min(...usage.keys(), Date.now());
  const p = priceOf(t), src = { soniox: 'estimate', claude: 'estimate', elevenlabs: 'estimate' };
  if (sonioxActual.at) { const a = sonioxFor(from, to); p.total += a.sum - p.soniox; p.soniox = a.sum; src.soniox = 'actual'; }
  for (const prov of ['claude', 'elevenlabs']) { const mm = manualFor(prov, from, to); if (mm.sum) { p[prov] += mm.sum; p.total += mm.sum; src[prov] = 'mixed'; } }
  const manualSince = manualUsage.length ? Math.min(...manualUsage.map(r => Date.parse(r.day + 'T00:00:00+06:00'))) : 0;
  const sonioxSince = sonioxActual.at && sonioxActual.days.size ? Math.min(...[...sonioxActual.days.keys()].map(d => Date.parse(d + 'T00:00:00Z'))) : 0;
  return { from, to, first, last, recordingSince: allFirst, sonioxSince, manualSince, src, ...p, sec: { soniox: t.ss, elevenlabs: t.es }, tok: { in: t.ti, out: t.to, cw: t.cw, cr: t.cr }, calls: t.calls,
    days: [...byDay].sort().map(([day, b]) => ({ day, ...priceOf(b) })), renderMonth: PRICE.renderMonth };
}
// ---------- state ----------
const state = {
  segs: [],            // last 200 segments
  partial: '',
  glossary: '',
  profile: 'un',
  srcHint: 'auto',
  engine: ELEVENLABS_API_KEY ? 'elevenlabs' : 'soniox',   // ElevenLabs first: it hears Kyrgyz, Soniox does not
};
const PROFILE_FILE = path.join(DATA, 'profile.json');
const GL = makeGlossary({ DATA, dir: __dir, seeds: GL_SEEDS, ev: (...a) => ev(...a) });
for (const k of Object.keys(GL_SEEDS)) GL.raw(k);   // seed the disk copies on the first boot
// this event's additions (speaker and participant names): kept on the disk too, never in the public repo
const EVENT_GL_FILE = path.join(DATA, 'glossary', 'event.txt');
try { state.glossary = fs.readFileSync(EVENT_GL_FILE, 'utf8').slice(0, 8000); } catch {}
const glHash = t => { let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return h; };
const asrTerms = () => glossaryTerms().filter(t => t.length <= 20).slice(0, 50);
try { const pf = JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf8')); if (PROFILES[pf.profile]) state.profile = pf.profile; } catch { if (PROFILES[process.env.PROFILE]) state.profile = process.env.PROFILE; }
const viewers = new Set();
let operator = null, opGrace = null;
const ops = new Set();   // every authenticated operator screen; `operator` is the main one
let asr = null;

// ---------- static ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, uptimeSec: Math.round((Date.now() - BOOT) / 1000), operator: !!operator, asr: asr ? asr.status : 'off', engine: state.engine, viewers: viewers.size, opReconnects, transcript: transcript.length, dataDir: DATA, dataEnv: process.env.DATA_DIR || null, dataErrors, audio: audioStat(), events: url.searchParams.has('debug') ? events : undefined })); }
  if (url.pathname === '/usage') {
    if (OPERATOR_KEY && url.searchParams.get('key') !== OPERATOR_KEY) { res.writeHead(403); return res.end('forbidden'); }
    const from = Number(url.searchParams.get('from')) || 0, to = Number(url.searchParams.get('to')) || Date.now();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(usageReport(from, to)));
  }
  if (url.pathname === '/glossary.txt') {
    if (OPERATOR_KEY && url.searchParams.get('key') !== OPERATOR_KEY) { res.writeHead(403); return res.end('operator key needed'); }
    const k = PROFILES[url.searchParams.get('p')] ? url.searchParams.get('p') : state.profile;
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="glossary-${k}-${dayKey()}.txt"`, 'cache-control': 'no-store' });
    return res.end(GL.raw(k) + (url.searchParams.has('event') ? '\n\n## Добавки эфира\n' + state.glossary : ''));
  }
  if (url.pathname === '/transcript') {
    if (OPERATOR_KEY && url.searchParams.get('key') !== OPERATOR_KEY) { res.writeHead(403); return res.end('forbidden'); }
    const fmt = url.searchParams.get('format') === 'json' ? 'json' : 'txt';
    const lang = ['all', 'orig', 'ky', 'ru', 'en'].includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : 'all';
    const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('day') || '') ? url.searchParams.get('day') : '';
    const x = transcriptExport(fmt, lang, day);
    res.writeHead(200, { 'content-type': x.type, 'content-disposition': `attachment; filename="transcript${day ? '-' + day : ''}-${lang}.${fmt}"`, 'cache-control': 'no-store' });
    return res.end(x.body);
  }
  const isQuizHost = /^creapark\./.test(req.headers.host || '');
  let p = url.pathname;
  if (isQuizHost && p === '/') p = '/quiz/index.html';
  else if (p === '/quiz' || p === '/quiz/') p = '/quiz/index.html';
  else if (p === '/host' || p === '/quiz/host') p = '/quiz/host.html';
  else if (p === '/') p = '/index.html';
  else if (p === '/operator') p = '/operator.html';
  const file = path.join(__dir, 'public', path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(path.join(__dir, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    if (p === '/index.html' || p === '/operator.html') return res.end(brandHtml(data.toString('utf8')));
    res.end(data);
  });
});

// ---------- websocket hub ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
server.on('upgrade', (req, socket, head) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/ws') wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  else if (p !== '/qws') socket.destroy();
});
attachQuiz(server, { dir: __dir, operatorKey: OPERATOR_KEY });
function send(ws, obj) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const ws of viewers) if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 1 << 20) ws.send(msg);
  for (const o of ops) if (o.readyState === WebSocket.OPEN) o.send(msg);
}
function stats() {
  for (const o of ops) send(o, { type: 'stats', role: o === operator ? 'main' : 'standby', screens: ops.size, viewers: viewers.size, engine: state.engine, asr: asr ? asr.status : 'off', audio: audioStat(), transcript: transcript.length, audience: audience(),
    keys: { anthropic: !!ANTHROPIC_API_KEY, soniox: !!SONIOX_API_KEY, elevenlabs: !!ELEVENLABS_API_KEY },
    gl: { ...GL.info(state.profile), eventLines: GL.parse(state.glossary).split('\n').filter(Boolean).length, asrTerms: asrTerms().length,
      asrStale: !!(asr && !asr.closed && asr.glHash !== undefined && asr.glHash !== glHash(asrGlossary())) } });
}
setInterval(stats, 3000);
setInterval(() => { for (const ws of wss.clients) { if (ws.alive === false) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 25000);

wss.on('connection', (ws, req) => {
  ws.alive = true; ws.on('pong', () => { ws.alive = true; });
  ws.on('error', e => console.error('ws error', e.message));
  const url = new URL(req.url, 'http://x');
  const isOp = url.searchParams.get('role') === 'operator';
  if (isOp) {
    if (OPERATOR_KEY && url.searchParams.get('key') !== OPERATOR_KEY) { send(ws, { type: 'error', error: 'bad_key' }); return ws.close(4001, 'bad key'); }
    ws.who = (req.headers['x-forwarded-for'] || '').split(',')[0] + ' ' + (req.headers['user-agent'] || '').slice(0, 40);
    ops.add(ws);
    send(ws, { type: 'init', segs: state.segs.slice(-80), partial: state.partial, glossary: state.glossary, srcHint: state.srcHint, engine: state.engine, profile: state.profile });
    if (!operator) makeMain(ws, 'connected'); else { send(ws, { type: 'role', role: 'standby' }); ev('standby screen connected', ws.who); }
    ws.on('message', (data, isBinary) => {
      if (operator === ws) return onOperator(data, isBinary);
      if (isBinary) return;   // standby screens never send audio to the recogniser
      let m; try { m = JSON.parse(data.toString()); } catch { return; }
      if (m.type === 'takeover') makeMain(ws, 'took over');
    });
    ws.on('close', (code) => {
      ops.delete(ws);
      ev('operator screen closed', code, operator === ws ? '(main)' : '(standby)');
      if (operator !== ws) return stats();
      operator = null;
      // keep recognition alive for a short network blip; stop only if the operator is really gone
      clearTimeout(opGrace); opGrace = setTimeout(() => { opGrace = null; if (!operator) stopAsr(); }, 20000);
    });
    stats();
  } else {
    viewers.add(ws);
    let vid = url.searchParams.get('v') || '';
    if (!/^[a-z0-9]{8,32}$/.test(vid)) vid = 'ip' + Buffer.from(((req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || '') + (req.headers['user-agent'] || '')).toString('base64').replace(/[^a-z0-9]/gi, '').slice(0, 24).toLowerCase();
    seeViewer(vid);
    send(ws, { type: 'init', segs: state.segs.slice(-80), partial: state.partial });
    ws.on('message', () => {}); // viewers are read-only
    ws.on('close', () => viewers.delete(ws));
  }
});

function audioStat() {
  const fresh = Date.now() - audioIn.lastAt < 3000;
  return { flowing: fresh, kbps: fresh ? Math.round(audioIn.rate / 1000 * 8) : 0, level: fresh ? audioIn.level : 0 };
}
setInterval(() => { audioIn.rate = audioIn.bytes / 2; audioIn.level = Math.round(audioIn.peak / 327.67); audioIn.bytes = 0; audioIn.peak = 0; }, 2000);
function makeMain(ws, why) {
  const old = operator;
  if (opGrace) { clearTimeout(opGrace); opGrace = null; opReconnects++; }
  operator = ws;
  if (old && old !== ws) send(old, { type: 'role', role: 'standby' });
  send(ws, { type: 'role', role: 'main' });
  ev('main screen ' + why, ws.who);
  stats();
}
function onOperator(data, isBinary) {
  if (isBinary) {
    audioIn.bytes += data.length; audioIn.lastAt = Date.now();
    for (let i = 0; i + 1 < data.length; i += 64) { const v = Math.abs(data.readInt16LE(i)); if (v > audioIn.peak) audioIn.peak = v; }
    if (asr) asr.audio(data); return;
  }
  let m; try { m = JSON.parse(data.toString()); } catch { return; }
  if (m.type === 'config') {
    if (typeof m.glossary === 'string' && m.glossary.slice(0, 8000) !== state.glossary) {
      state.glossary = m.glossary.slice(0, 8000);
      fs.writeFile(EVENT_GL_FILE, state.glossary, e => { if (e) console.error('event glossary', e.message); });
    }
    if (['auto', 'ru', 'en', 'ky'].includes(m.srcHint)) state.srcHint = m.srcHint;
    if (['soniox', 'elevenlabs'].includes(m.engine)) state.engine = m.engine;
    if (PROFILES[m.profile] && m.profile !== state.profile) { state.profile = m.profile; ev('profile', m.profile); fs.writeFile(PROFILE_FILE, JSON.stringify({ profile: m.profile }), () => {}); }
  } else if (m.type === 'start') {
    const healthy = asr && !asr.closed && asr.engine === state.engine && /listening|connecting/.test(asr.status);
    if (m.force || !healthy) startAsr();
  }
  else if (m.type === 'stop') { stopAsr(); }
  else if (m.type === 'text' && typeof m.text === 'string') { commitSegment(m.text, state.srcHint === 'auto' ? '' : state.srcHint); }
  else if (m.type === 'clear') { state.segs = []; state.partial = ''; broadcast({ type: 'clear' }); }
  else if (m.type && m.type.startsWith('gl.')) { onGlossary(m).catch(e => send(operator, { type: 'gl.error', error: String(e.message || e).slice(0, 300) })); }
  stats();
}

// ---------- glossary from the operator panel ----------
async function onGlossary(m) {
  const key = PROFILES[m.key] ? m.key : state.profile;
  const reply = extra => send(operator, { type: 'gl', key, text: GL.raw(key), info: GL.info(key), history: GL.history(key), ...extra });
  if (m.type === 'gl.get') return reply();
  if (m.type === 'gl.save' && typeof m.text === 'string') { GL.save(key, m.text, 'operator'); return reply({ saved: true }); }
  if (m.type === 'gl.restore') { GL.restore(key, String(m.id || '')); return reply({ restored: true }); }
  if (m.type === 'gl.add' && Array.isArray(m.lines)) { const r = GL.append(key, m.lines.slice(0, 100), 'from event'); return reply({ added: r.added }); }
  if (m.type === 'gl.suggest') { send(operator, { type: 'gl.suggest', busy: true }); const items = await suggestTerms(key); return send(operator, { type: 'gl.suggest', key, items }); }
}
// After an event: look at what was said and how the model had to correct recognition, propose new glossary lines
async function suggestTerms(key) {
  if (!ANTHROPIC_API_KEY) throw new Error('no ANTHROPIC_API_KEY');
  const today = dayKey();
  let rows = transcript.filter(r => new Date(r.t + 6 * 3600e3).toISOString().slice(0, 10) === today);
  if (rows.length < 20) rows = transcript.slice(-400);
  rows = rows.slice(-400);
  if (!rows.length) throw new Error('В этом эфире пока нет текста');
  const norm = t => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const fixes = rows.filter(r => r[r.src] && norm(r[r.src]) !== norm(r.orig)).slice(-80).map(r => `heard: ${r.orig}\nfixed: ${r[r.src]}`);
  const sample = rows.map(r => `- ${r.ru || r.orig}`).join('\n').slice(-30000);
  const user = `Current glossary:\n${(GL.active(key) + '\n' + state.glossary).trim().slice(0, 20000)}\n\nRecognition fixes the translator had to make (raw speech recognition, then corrected source text):\n${fixes.join('\n\n').slice(0, 20000) || '(none)'}\n\nWhat was said (Russian version):\n${sample}`;
  const sys = `You maintain the glossary of a live Kyrgyz/Russian/English stage translator used at UN and civil society events in Kyrgyzstan.
Propose at most 30 NEW glossary lines that would make the next event better: names, organisations, programmes and terms that came up and are missing, misrecognitions worth fixing ("heard = written"), and terms whose Kyrgyz or English rendering should be fixed ("term = ky: X; en: Y"). Do not repeat what the glossary already covers. Do not include private persons' contact details. Prefer recurring, event-independent terminology over one-off words. Never use the letter ё.
Line formats: "Name" | "heard = written" | "term = KEEP" | "term = ky: X; en: Y".
Reply with JSON only: {"items":[{"line":"...","why":"short reason in Russian"}]}`;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: 4000, system: sys, messages: [{ role: 'user', content: user }] }),
  });
  const j = await r.json();
  const u = j.usage || {}; addUsage('calls', 1); addUsage('ti', u.input_tokens || 0); addUsage('to', u.output_tokens || 0);
  if (!r.ok) throw new Error(`anthropic ${r.status}: ${j.error?.message || ''}`);
  const out = firstJson((j.content || []).map(c => c.text || '').join(''));
  return (out.items || []).filter(x => x && typeof x.line === 'string' && x.line.trim()).slice(0, 30)
    .map(x => ({ line: x.line.replace(/ё/g, 'е').replace(/Ё/g, 'Е').trim().slice(0, 300), why: String(x.why || '').slice(0, 200) }));
}

// ---------- audience: unique devices per Bishkek day, peak concurrency ----------
const AUD_FILE = path.join(DATA, 'audience.jsonl');
const audDays = new Map();     // day -> Set(deviceId)
const audAll = new Set();
const peaks = new Map();       // day -> max concurrent viewers
const bDay = (t = Date.now()) => new Date(t + 6 * 3600e3).toISOString().slice(0, 10);
try {
  for (const line of fs.readFileSync(AUD_FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line);
      if (r.id) { audAll.add(r.id); if (!audDays.has(r.d)) audDays.set(r.d, new Set()); audDays.get(r.d).add(r.id); }
      if (r.peak) peaks.set(r.d, Math.max(peaks.get(r.d) || 0, r.peak)); } catch {}
  }
  console.log('audience restored', audAll.size, 'devices');
} catch {}
function seeViewer(id) {
  const d = bDay();
  if (!audDays.has(d)) audDays.set(d, new Set());
  const set = audDays.get(d);
  if (!set.has(id)) { set.add(id); audAll.add(id); fs.appendFile(AUD_FILE, JSON.stringify({ d, id, t: Date.now() }) + '\n', () => {}); }
  const n = viewers.size;
  if (n > (peaks.get(d) || 0)) { peaks.set(d, n); clearTimeout(seeViewer.pt); seeViewer.pt = setTimeout(() => fs.appendFile(AUD_FILE, JSON.stringify({ d, peak: peaks.get(d) }) + '\n', () => {}), 5000); }
}
function audience() {
  const d = bDay();
  return { now: viewers.size, today: (audDays.get(d) || new Set()).size, peakToday: peaks.get(d) || 0, all: audAll.size,
    days: [...audDays.keys()].sort().slice(-14).map(k => ({ day: k, unique: audDays.get(k).size, peak: peaks.get(k) || 0 })) };
}

// ---------- full transcript of the event (kept separately from the on-screen window) ----------
const DATA_DIR = DATA;
const dayKey = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);   // Bishkek date
const transcriptFile = d => path.join(DATA_DIR, `transcript-${d}.jsonl`);
const transcript = [];
try {   // reload what was saved before a restart (survives redeploys only if DATA_DIR is a Render disk)
  for (const f of fs.readdirSync(DATA_DIR).filter(f => /^transcript-.*\.jsonl$/.test(f)).sort())
    for (const line of fs.readFileSync(path.join(DATA_DIR, f), 'utf8').split('\n')) { if (line.trim()) try { transcript.push(JSON.parse(line)); } catch {} }
  if (transcript.length) console.log('transcript restored', transcript.length);
} catch {}
function saveToTranscript(seg) {
  const row = { id: seg.id, t: seg.t, src: seg.src, orig: seg.orig, ky: seg.ky || '', ru: seg.ru || '', en: seg.en || '' };
  transcript.push(row); if (transcript.length > 50000) transcript.shift();
  fs.appendFile(transcriptFile(dayKey()), JSON.stringify(row) + '\n', () => {});
}
function transcriptExport(fmt, lang, day) {
  const rows = transcript.filter(r => !day || new Date(r.t + 6 * 3600e3).toISOString().slice(0, 10) === day).sort((a, b) => a.t - b.t);
  if (fmt === 'json') return { type: 'application/json', body: JSON.stringify(rows, null, 1) };
  const hhmm = t => new Date(t + 6 * 3600e3).toISOString().slice(11, 16);
  const L = { ky: 'KY', ru: 'RU', en: 'EN' };
  const langs = lang === 'all' ? ['ky', 'ru', 'en'] : [lang];
  const n = rows.length, m10 = n % 10, m100 = n % 100;
  const word = m100 > 10 && m100 < 20 ? 'фраз' : m10 === 1 ? 'фраза' : m10 > 1 && m10 < 5 ? 'фразы' : 'фраз';
  const out = [`Текст эфира${day ? ' ' + day : ''} · ${n} ${word}`, ''];
  for (const r of rows) {
    if (lang === 'orig') { out.push(`[${hhmm(r.t)}] ${r.orig}`); continue; }
    out.push(`[${hhmm(r.t)}] ${r.orig}`);
    for (const l of langs) if (l !== r.src && r[l]) out.push(`   ${L[l]}: ${r[l]}`);
    out.push('');
  }
  return { type: 'text/plain; charset=utf-8', body: out.join('\n') };
}

// ---------- partial throttle ----------
let lastPartialAt = 0, partialTimer = null;
function setPartial(text) {
  state.partial = text.slice(-500);
  const fire = () => { lastPartialAt = Date.now(); broadcast({ type: 'partial', text: state.partial }); };
  clearTimeout(partialTimer);
  if (Date.now() - lastPartialAt > 250) fire(); else partialTimer = setTimeout(fire, 250);
}

// ---------- ASR engines ----------
function glossaryTerms() {
  const terms = new Set();
  for (const l of asrGlossary().split('\n')) {
    const [a, b = ''] = l.split('=').map(x => x.trim());
    if (b && b !== 'KEEP' && !/^(ky|ru|en):/.test(b)) terms.add(b);
    else if (a) terms.add(a);
  }
  return [...terms].filter(t => t.length <= 50).slice(0, 100);
}
let asrFails = [];
function stopAsr() { if (asr) { asr.close(); asr = null; } setPartial(''); }
function asrDropped(a, why) {
  if (a.closed || asr !== a) return;
  ev('asr dropped', a.engine, why);
  asrFails = asrFails.filter(t => Date.now() - t < 60000); asrFails.push(Date.now());
  if (asrFails.length > 6) { a.status = 'остановлено: ' + why + ' (много ошибок подряд)'; return; }
  a.closed = true;
  setTimeout(() => { if (asr === a && (operator || opGrace)) { asr = a.engine === 'elevenlabs' ? elevenAsr() : sonioxAsr(true); } }, 800);
}
function startAsr() {
  stopAsr();
  asr = state.engine === 'elevenlabs' ? elevenAsr() : sonioxAsr(true);
}

function sonioxAsr(withContext) {
  const a = { status: 'connecting', closed: false, engine: 'soniox' };
  if (!SONIOX_API_KEY) { a.status = 'no SONIOX_API_KEY'; a.audio = () => {}; a.close = () => {}; return a; }
  const ws = new WebSocket('wss://stt-rt.soniox.com/transcribe-websocket', { headers: { Authorization: `Bearer ${SONIOX_API_KEY}` } });
  let finalBuf = '', langCount = {}, pending = [];
  const hints = state.srcHint === 'auto' ? ['ru', 'en'] : state.srcHint === 'ky' ? ['ru', 'en'] : [state.srcHint, state.srcHint === 'ru' ? 'en' : 'ru'];
  ws.on('open', () => {
    const cfg = { api_key: SONIOX_API_KEY, model: SONIOX_MODEL, audio_format: 'pcm_s16le', sample_rate: 16000, num_channels: 1,
      language_hints: hints, enable_language_identification: true, enable_endpoint_detection: true };
    const terms = glossaryTerms();
    if (withContext && terms.length) cfg.context = { terms };
    a.glHash = glHash(asrGlossary());
    ws.send(JSON.stringify(cfg));
    a.status = 'listening';
    for (const p of pending) ws.send(p); pending = [];
  });
  const flush = () => {
    const text = finalBuf.trim(); finalBuf = '';
    const lang = Object.entries(langCount).sort((x, y) => y[1] - x[1])[0]?.[0] || '';
    langCount = {};
    if (text) commitSegment(text, ['ru', 'en', 'ky'].includes(lang) ? lang : '', lang);
  };
  ws.on('message', raw => {
    let r; try { r = JSON.parse(raw.toString()); } catch { return; }
    if (r.error_code) {
      console.error('soniox error', r.error_code, r.error_message);
      a.status = 'error ' + r.error_code + ': ' + (r.error_message || '');
      a.failed = true;
      if (withContext && r.error_code === 400 && !a.closed) { a.closed = true; ws.close(); asr = sonioxAsr(false); }
      else if (!a.closed && ELEVENLABS_API_KEY && asr === a) {
        a.closed = true; ws.close(); state.engine = 'elevenlabs'; asr = elevenAsr();
        asr.status = 'Soniox ' + r.error_code + ', переключено на ElevenLabs'; setTimeout(() => { if (asr && asr.status.startsWith('Soniox')) asr.status = 'listening'; }, 8000);
      }
      return;
    }
    let nonFinal = '', endpoint = false;
    for (const t of r.tokens || []) {
      if (t.text === '<end>' || t.text === '<fin>') { endpoint = true; continue; }
      if (t.is_final) { finalBuf += t.text; if (t.language) langCount[t.language] = (langCount[t.language] || 0) + t.text.length; }
      else nonFinal += t.text;
    }
    const long = finalBuf.length > 420 || (finalBuf.length > 220 && /[.!?…]\s*$/.test(finalBuf));
    if (endpoint || long) flush();
    setPartial((finalBuf + nonFinal).trim());
    if (r.finished) a.status = 'finished';
  });
  ws.on('close', (code) => { if (!a.closed) { if (!a.failed) a.status = 'closed ' + code; flush(); if (!a.failed) asrDropped(a, 'soniox closed ' + code); } });
  ws.on('error', e => { a.status = 'error ' + e.message; console.error('soniox ws', e.message); });
  a.audio = buf => { if (ws.readyState === WebSocket.OPEN) { ws.send(buf); addUsage('ss', buf.length / 32000); } else if (ws.readyState === WebSocket.CONNECTING && pending.length < 50) { pending.push(buf); addUsage('ss', buf.length / 32000); } };
  a.close = () => { a.closed = true; try { if (ws.readyState === WebSocket.OPEN) ws.send(''); setTimeout(() => ws.close(), 1500); } catch {} flush(); };
  return a;
}

let elevenNoMulti = false;
function elevenAsr() {
  const a = { status: 'connecting', closed: false, engine: 'elevenlabs' };
  if (!ELEVENLABS_API_KEY) { a.status = 'no ELEVENLABS_API_KEY'; a.audio = () => {}; a.close = () => {}; return a; }
  const q = new URLSearchParams({ model_id: ELEVENLABS_MODEL, audio_format: 'pcm_16000', commit_strategy: 'vad', include_language_detection: 'true' });
  // Only three languages are ever recognised: Kyrgyz, Russian, English. Auto = Kyrgyz main + the other two
  const main = state.srcHint === 'auto' ? 'ky' : state.srcHint;
  q.set('language_code', main); for (const l of ['ky', 'ru', 'en']) if (l !== main) q.append('secondary_languages', l);
  const multi = state.srcHint === 'auto' && ELEVENLABS_MODEL !== 'scribe_v2_realtime' && !elevenNoMulti;
  if (multi) q.set('multilang_mode', 'true');
  a.multi = multi;
  for (const t of asrTerms()) q.append('keyterms', t);   // realtime keyterms: up to 50, 20 chars each
  a.glHash = glHash(asrGlossary());
  const ws = new WebSocket('wss://api.elevenlabs.io/v1/speech-to-text/realtime?' + q, { headers: { 'xi-api-key': ELEVENLABS_API_KEY } });
  let pending = [];
  const sendAudio = buf => {
    const msg = { message_type: 'input_audio_chunk', audio_base_64: Buffer.from(buf).toString('base64'), commit: false, sample_rate: 16000 };
    ws.send(JSON.stringify(msg));
  };
  ws.on('open', () => { a.status = 'listening'; for (const p of pending) sendAudio(p); pending = []; });
  ws.on('message', raw => {
    let r; try { r = JSON.parse(raw.toString()); } catch { return; }
    if (r.message_type === 'partial_transcript') setPartial(r.text || '');
    else if (r.message_type === 'committed_transcript') {
      setPartial('');
      const lc = String(r.language_code || r.language || '').slice(0, 2);
      commitSegment(r.text || '', ['ky', 'ru', 'en'].includes(lc) ? lc : state.srcHint === 'auto' ? '' : state.srcHint);
    }
    else if (r.error) {
      a.status = r.message_type + ': ' + r.error; console.error('elevenlabs', r.message_type, r.error);
      // if multilingual mode with a fixed language set is refused, reconnect without it (language set stays)
      if (a.multi && /param|invalid|multilang|language|reject/i.test(r.message_type + ' ' + r.error)) { elevenNoMulti = true; ev('elevenlabs: multilang off', r.error); }
    }
  });
  ws.on('close', code => { if (!a.closed) { a.status = 'closed ' + code; asrDropped(a, 'elevenlabs closed ' + code); } });
  ws.on('error', e => { a.status = 'error ' + e.message; });
  a.audio = buf => { if (ws.readyState === WebSocket.OPEN) { sendAudio(buf); addUsage('es', buf.length / 32000); } else if (ws.readyState === WebSocket.CONNECTING && pending.length < 50) { pending.push(buf); addUsage('es', buf.length / 32000); } };
  a.close = () => { a.closed = true; try { ws.close(); } catch {} };
  return a;
}

// ---------- segments + translation ----------
let inFlight = 0; const queue = [];
function commitSegment(text, src, asrLang = '') {
  text = String(text || '').replace(/ё/g, 'е').replace(/Ё/g, 'Е').trim();
  if (!text) return;
  // skip filler-only segments: "Э-э.", "Ммм", "Uh", "Ну..."
  if (/^[\s.,!?…-]*((э+|ээ+|м+|ммм*|а+|ну|uh+|um+|hmm+|ah+|oh+)[\s.,!?…-]*)+$/iu.test(text)) return;
  const seg = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t: Date.now(), src, asrLang, orig: text.slice(0, 3000), st: 'pending' };
  state.segs.push(seg); if (state.segs.length > 200) state.segs.shift();
  broadcast({ type: 'seg', seg });
  queue.push(seg); pump();
}
function pump() {
  while (inFlight < 4 && queue.length) {
    const seg = queue.shift(); inFlight++;
    translate(seg).catch(e => { seg.st = 'error'; seg.err = String(e.message || e).slice(0, 200); console.error('translate', seg.err); })
      .finally(() => { inFlight--; seg.ms = Date.now() - seg.t; saveToTranscript(seg); broadcast({ type: 'seg', seg }); pump(); });
  }
}
const SYSTEM = `You are the live text interpreter at a conference in Kyrgyzstan. Languages: Kyrgyz (ky), Russian (ru), English (en).
You receive one speech-recognition segment from the stage. It may contain recognition errors and may mix Russian and English.
Task: detect the source language, fix obvious recognition errors using context, and translate into the other two languages. For the source language field return the cleaned, corrected original.
Kazakh is never spoken here. Speech recognition sometimes writes Kyrgyz speech with Kazakh spelling and words (қ, ғ, ә, і, ұ, «мен», «жоқ», «бар ма» and similar). Treat any Kazakh-looking text as Kyrgyz speech: set src to "ky" and write the ky field as correct literary Kyrgyz restored from what was said.
Always fill all three fields with correct text in that language, including the source one. The ky field must never contain Kazakh.
Rules:
- Kyrgyz: natural literary Kyrgyz in Cyrillic with ң ө ү, verb-final word order, no Kazakh or Turkish words or suffixes, no calques from Russian.
- Keep in Latin script exactly as said, in all three languages: brand, company and product names, and English business or tech terms (startup, pitch, venture, AI, demo day, product-market fit, cash cow, lean, deadline and similar), unless the glossary gives a translation.
- The glossary below always wins. A line with no "=" is the correct spelling of a name or term: use it in ru and ky, transliterate it to Latin in en. "term = KEEP" means leave the term exactly as written in all three languages. "heard = written" means the left side is how it may sound or be misrecognised and the right side is the correct spelling. "term = ky: X; en: Y" gives the variant to use in that language only. Names may be misrecognised: match them to the closest glossary entry.
- If the segment is a fragment, translate the fragment. Never add commentary, never summarise, never answer questions from the speech.
- Never use the letter ё, write е.
Reply with JSON only, no markdown: {"src":"ru|en|ky","ru":"...","en":"...","ky":"..."}`;

// a word that mixes Cyrillic and Latin letters is a model glitch ("Бүгün"): map the Latin letters back to Kyrgyz Cyrillic
const LAT2CYR = { 'ü': 'ү', 'Ü': 'Ү', 'ö': 'ө', 'Ö': 'Ө', 'ñ': 'ң', 'Ñ': 'Ң', 'ŋ': 'ң', 'Ŋ': 'Ң', 'a': 'а', 'A': 'А', 'b': 'б', 'B': 'Б', 'c': 'с', 'C': 'С', 'd': 'д', 'D': 'Д',
  'e': 'е', 'E': 'Е', 'g': 'г', 'G': 'Г', 'h': 'х', 'H': 'Х', 'i': 'и', 'I': 'И', 'j': 'ж', 'J': 'Ж', 'k': 'к', 'K': 'К', 'l': 'л', 'L': 'Л', 'm': 'м', 'M': 'М', 'n': 'н', 'N': 'Н',
  'o': 'о', 'O': 'О', 'p': 'п', 'P': 'П', 'r': 'р', 'R': 'Р', 's': 'с', 'S': 'С', 't': 'т', 'T': 'Т', 'u': 'у', 'U': 'У', 'v': 'в', 'V': 'В', 'y': 'ы', 'Y': 'Ы', 'z': 'з', 'Z': 'З' };
function fixMixedScript(text) {
  // "CreaParkтын" (Latin brand + Kyrgyz suffix) is fine; only fix words where Latin letters show up after Cyrillic ones ("Бүгün")
  return text.replace(/\p{L}+/gu, w => /\p{Script=Cyrillic}/u.test(w) && /\p{Script=Latin}/u.test(w) && !/^\p{Script=Latin}+\p{Script=Cyrillic}+$/u.test(w)
    ? w.replace(/\p{Script=Latin}/gu, ch => LAT2CYR[ch] || ch) : w);
}
// take the first complete {...} object, even if the model added a second one or text around it
function firstJson(txt) {
  const start = txt.indexOf('{'); if (start < 0) throw new Error('no json');
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < txt.length; i++) {
    const c = txt[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) return JSON.parse(txt.slice(start, i + 1));
  }
  throw new Error('unterminated json');
}
async function translate(seg) {
  if (!ANTHROPIC_API_KEY) throw new Error('no ANTHROPIC_API_KEY');
  const idx = state.segs.indexOf(seg);
  const prev = state.segs.slice(Math.max(0, idx - 3), Math.max(0, idx)).map(s => '- ' + s.orig).join('\n') || '(none)';
  const asrNote = seg.asrLang === 'kk' ? '\nNote: the recogniser labelled this as Kazakh, so it is almost certainly Kyrgyz speech.' : '';
  const user = `Previous segments, context only, do not translate:\n${prev}\n\nSource language hint: ${seg.src || state.srcHint}${asrNote}\n\nSegment to translate:\n<<<${seg.orig}>>>`;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: 2000,
      system: [{ type: 'text', text: SYSTEM + '\n\nGlossary:\n' + (fullGlossary().trim() || '(empty)'), cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: user }] }),
  });
  const j = await r.json();
  const u = j.usage || {};
  addUsage('calls', 1); addUsage('ti', u.input_tokens || 0); addUsage('to', u.output_tokens || 0);
  addUsage('cw', u.cache_creation_input_tokens || 0); addUsage('cr', u.cache_read_input_tokens || 0);
  if (!r.ok) throw new Error(`anthropic ${r.status}: ${j.error?.message || ''}`);
  const txt = (j.content || []).map(c => c.text || '').join('');
  const out = firstJson(txt);
  if (['ru', 'en', 'ky'].includes(out.src)) seg.src = out.src;
  for (const l of ['ru', 'en', 'ky']) if (typeof out[l] === 'string') seg[l] = out[l].replace(/ё/g, 'е').replace(/Ё/g, 'Е');
  if (seg.ky) seg.ky = fixMixedScript(seg.ky);
  seg.st = 'done';
}

server.listen(PORT, () => console.log(`ololo-live on :${PORT}, model ${ANTHROPIC_MODEL}, engine ${state.engine}`));
