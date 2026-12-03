// Shared client for viewer (/), stage screen (/#screen) and operator (/operator)
(() => {
const LBL = { ky: 'Кыргызча', ru: 'Русский', en: 'English' };
const EMPTY = { ky: 'Спикер сүйлөгөндө котормо ушул жерде чыгат', ru: 'Перевод появится здесь, когда спикер начнет говорить', en: 'Translation appears here when the speaker starts' };
// Viewer captions in the language the person reads
const ORIG = { ky: 'Сахнада · оригинал', ru: 'Со сцены · оригинал', en: 'On stage · original' };
const FOOT = { ky: 'AI-котормо · каталар болушу мүмкүн', ru: 'Перевод ИИ · возможны неточности', en: 'AI translation · may contain errors' };
const isOp = document.body.classList.contains('operator');
const isScreen = location.hash === '#screen';
document.body.classList.toggle('screen', isScreen);
// embed=1: shown inside another site (un.ololo.city), no big header brand, just the language triangle and the text
document.body.classList.toggle('embed', new URLSearchParams(location.search).get('embed') === '1');
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(k, d) { try { return localStorage.getItem(k) ?? d } catch { return d } }, set(k, v) { try { localStorage.setItem(k, v) } catch {} } };

let tgt = new URLSearchParams(location.search).get('lang') || store.get('tgt', 'ky'); if (!LBL[tgt]) tgt = 'ky';
const segs = new Map(); let partial = ''; let ws = null; let lat = [];

// Viewer language triangle: the languages translated from sit on the top vertices, the one translated into at the bottom.
// Each language is one button that glides between vertices when the target changes
const TO = { ky: 'Кыргызчага которуу', ru: 'Перевести на русский', en: 'Translate into English' };
function drawTri() {
  const tri = $('tri'); if (!tri) return;
  const [a, b] = Object.keys(LBL).filter(x => x !== tgt);
  tri.querySelectorAll('.vx').forEach(el => {
    const l = el.dataset.l, pos = l === tgt ? 't' : l === a ? 'a' : 'b';
    el.dataset.pos = pos;
    el.setAttribute('aria-pressed', String(pos === 't'));
    el.title = pos === 't' ? LBL[l] : TO[l];
  });
}
function setTgt(l) {
  tgt = l; store.set('tgt', l);
  document.querySelectorAll('.chip').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.l === l)));
  drawTri();
  $('botLbl').textContent = LBL[l];
  if (!isOp) { if ($('topLbl')) $('topLbl').textContent = ORIG[l]; if ($('foot')) $('foot').textContent = FOOT[l]; }
  render(true);
}
document.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => setTgt(b.dataset.l)));
document.querySelectorAll('#tri .vx').forEach(b => b.addEventListener('click', () => { if (b.dataset.l !== tgt) setTgt(b.dataset.l); }));

const nearBottom = el => el.scrollHeight - el.scrollTop - el.clientHeight < 80;
function render(force) {
  const top = $('top'), bot = $('bot'), stickT = force || nearBottom(top), stickB = force || nearBottom(bot);
  const list = [...segs.values()].sort((a, b) => a.t - b.t).slice(-80), n = list.length;
  $('topList').innerHTML = list.map((s, i) => `<p class="seg${i < n - 4 ? ' old' : ''}">${esc((s.st === 'done' && s[s.src]) || s.orig)}</p>`).join('')
    + (partial ? `<p class="seg part">${esc(partial)}</p>` : '') + (!n && !partial ? '<p class="empty">…</p>' : '');
  $('botList').innerHTML = n ? list.map((s, i) => {
    let txt = s[tgt] || (s.src === tgt && s.st === 'done' ? s.orig : '');
    const wait = !txt && s.st === 'pending';
    if (!txt) txt = wait ? '…' : s.orig;
    return `<p class="seg${i < n - 3 ? ' old' : ''}${wait ? ' wait' : ''}">${esc(txt)}</p>`;
  }).join('') : `<p class="empty">${esc(EMPTY[tgt])}</p>`;
  if (stickT) top.scrollTop = top.scrollHeight;
  if (stickB) bot.scrollTop = bot.scrollHeight;
  $('back').style.display = nearBottom(bot) ? 'none' : 'block';
}
$('bot').addEventListener('scroll', () => { $('back').style.display = nearBottom($('bot')) ? 'none' : 'block'; });
$('back').addEventListener('click', () => render(true));
function setLive(on, txt) { $('live').classList.toggle('on', on); $('tri')?.classList.toggle('flow', on); $('liveTxt').textContent = txt; }

function upsert(s) {
  if (!s || typeof s.id !== 'string') return;
  segs.set(s.id, s);
  if (s.st !== 'pending' && typeof s.ms === 'number') { lat.push(s.ms); if (lat.length > 30) lat.shift(); }
  if (segs.size > 120) [...segs.values()].sort((a, b) => a.t - b.t).slice(0, segs.size - 120).forEach(x => segs.delete(x.id));
}

// ---------- connection ----------
let retry = 0, drops = 0, replaced = false, role = '';
function connect() {
  const key = store.get('opkey', '');
  let vid = store.get('vid', ''); if (!/^[a-z0-9]{8,32}$/.test(vid)) { vid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); store.set('vid', vid); }
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws' + (isOp ? '?role=operator&key=' + encodeURIComponent(key) : '?v=' + vid);
  ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    retry = 0; setLive(true, isOp ? 'Связь есть' : 'Түз эфир');
    if (isOp) { sendConfig(); if (running) sendJSON({ type: 'start' }); }   // resume recognition after a reconnect
  };
  ws.onmessage = e => {
    let m; try { m = JSON.parse(e.data) } catch { return }
    if (m.type === 'init') { segs.clear(); (m.segs || []).forEach(upsert); partial = m.partial || ''; if (isOp) applyInit(m); render(true); }
    else if (m.type === 'seg') { upsert(m.seg); if (m.seg && m.seg.st === 'pending') partial = ''; render(); if (isOp) opStats(); }
    else if (m.type === 'partial') { partial = m.text || ''; render(); }
    else if (m.type === 'clear') { segs.clear(); partial = ''; render(true); }
    else if (m.type === 'role' && isOp) applyRole(m.role);
    else if (m.type === 'stats' && isOp) { if (m.role && m.role !== role) applyRole(m.role); opStats(m); }
    else if (m.type === 'error' && isOp) { if (m.error === 'bad_key') { document.body.classList.add('locked'); $('warn').textContent = 'Неверный ключ'; } else { replaced = true; $('warn').textContent = 'Пульт открыли на другом компьютере или в другой вкладке. Этот отключен — обновите страницу, чтобы забрать управление'; stop(true); } }
  };
  ws.onclose = ev => {
    setLive(false, isOp ? 'Нет связи, переподключаюсь' : 'Байланыш үзүлдү, кайра туташууда…');
    if (isOp && !replaced && ev.code !== 4001 && ev.code !== 4002) { drops++; $('warn').textContent = `Связь с сервером прерывалась ${drops} раз(а). Если часто — проверьте Wi-Fi или подключите ноутбук через телефон`; }
    if (isOp && (replaced || ev.code === 4001 || ev.code === 4002)) { setLive(false, replaced ? 'Пульт открыт в другом месте' : 'Неверный ключ'); return; }
    setTimeout(connect, Math.min(10000, 800 * 2 ** retry++));
  };
}

// ---------- operator ----------
let audioCtx = null, stream = null, node = null, running = false;
function applyRole(r) {
  role = r;
  const standby = r === 'standby';
  if (standby && running) stop(true);
  $('mic').disabled = standby;
  $('takeover').hidden = !standby;
  $('role').textContent = standby ? 'Резервный экран: смотрит, но не управляет' : 'Основной экран: управляет эфиром';
  $('role').className = 'role' + (standby ? ' standby' : '');
  if (standby) $('warn').textContent = 'Эфиром управляет другой экран. Нажмите «Основной экран», чтобы забрать управление';
  else if (/другой экран/.test($('warn').textContent)) $('warn').textContent = '';
}
function sendJSON(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
function sendConfig() { if (!isOp) return; sendJSON({ type: 'config', glossary: $('gloss').value, srcHint: $('srcHint').value, engine: $('engine').value }); }
function applyInit(m) { if (m.glossary && !$('gloss').value) $('gloss').value = m.glossary; }
function opStats(m) {
  if (m) {
    $('sV').textContent = m.viewers; $('sA').textContent = m.asr;
    if (typeof m.transcript === 'number') $('tCount').textContent = '· ' + m.transcript + ' фраз сохранено';
    if (m.audio) { const lv = m.audio.level; $('lvl').style.width = Math.min(100, lv) + '%'; $('lvl').style.background = !m.audio.flowing ? '#555' : lv < 3 ? '#ef4a23' : '#bcd858';
      $('lvlTxt').textContent = !m.audio.flowing ? (running ? 'звук не доходит до сервера' : 'звук выключен') : lv < 3 ? 'тишина: проверьте источник звука и громкость' : 'звук идет на сервер'; }
    const miss = Object.entries(m.keys || {}).filter(([, v]) => !v).map(([k]) => k);
    if (miss.length && !$('warn').dataset.k) { $('warn').textContent = 'Не заданы ключи: ' + miss.join(', '); $('warn').dataset.k = 1; }
  }
  if (m && m.cost) renderCost(m.cost);
  if (lat.length) $('sMs').textContent = (lat.reduce((a, b) => a + b, 0) / lat.length / 1000).toFixed(1) + ' с';
}
const plural = (n, a, b, c) => { const m = n % 100, d = n % 10; return m > 10 && m < 20 ? c : d === 1 ? a : d > 1 && d < 5 ? b : c; };
function renderCost(c) {
  const usd = v => '$' + (v < 10 ? v.toFixed(v < 1 ? 3 : 2) : v.toFixed(1));
  const mins = sec => sec < 60 ? Math.round(sec) + ' с звука' : (sec / 60).toFixed(1) + ' мин звука';
  const k = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
  $('cTotal').textContent = usd(c.total);
  const hrs = (Date.now() - c.since) / 3600000;
  $('cRate').textContent = hrs > 0.05 && c.total > 0 ? '≈ ' + usd(c.total / hrs) + ' в час' : '';
  $('cSince').textContent = 'Расходы с ' + new Date(c.since).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const parts = [c.claude, c.soniox, c.elevenlabs], sum = c.total || 1;
  $('cBar').querySelectorAll('i').forEach((el, i) => { el.style.width = (parts[i] / sum * 100).toFixed(1) + '%'; });
  const rows = [
    ['Claude', 'var(--orange)', c.calls ? `${c.calls} ${plural(c.calls, 'фраза', 'фразы', 'фраз')} · ${k(c.tok.in + c.tok.cw + c.tok.cr + c.tok.out)} токенов` : 'перевод', c.claude],
    ['Soniox', 'var(--sun)', c.sec.soniox ? mins(c.sec.soniox) : 'ru + en', c.soniox],
    ['ElevenLabs', 'var(--green)', c.sec.elevenlabs ? mins(c.sec.elevenlabs) : 'ky + ru + en', c.elevenlabs],
  ];
  $('cRows').innerHTML = rows.map(([n, col, d, v]) =>
    `<span class="c-name" style="--c:${col}">${esc(n)}</span><span class="c-det">${esc(d)}</span><span class="c-usd">${esc(usd(v))}</span>`).join('');
}
async function listDevices() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
    const cur = $('dev').value || store.get('dev', '');
    $('dev').innerHTML = '<option value="">По умолчанию</option>' + devs.map(d => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Микрофон')}</option>`).join('');
    $('dev').value = devs.some(d => d.deviceId === cur) ? cur : '';
  } catch {}
}
async function start() {
  $('warn').textContent = '';
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: $('dev').value ? { exact: $('dev').value } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 } });
    audioCtx = new AudioContext({ sampleRate: 16000 });
    await audioCtx.audioWorklet.addModule('/pcm-worklet.js');
    const src = audioCtx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(audioCtx, 'pcm-tap');
    node.port.onmessage = e => { if (ws && ws.readyState === 1 && ws.bufferedAmount < 512000) ws.send(e.data); };
    src.connect(node);
    sendConfig(); sendJSON({ type: 'start', force: true });
    running = true; $('mic').textContent = 'Стоп'; $('mic').classList.add('stop');
    listDevices();
  } catch (e) { $('warn').textContent = 'Микрофон не запустился: ' + (e.message || e); stop(); }
}
function stop(local) {
  if (!local) sendJSON({ type: 'stop' });
  try { node && node.disconnect(); } catch {}
  try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
  try { audioCtx && audioCtx.close(); } catch {}
  node = stream = audioCtx = null; running = false;
  if (isOp) { $('mic').textContent = 'Старт'; $('mic').classList.remove('stop'); }
}
if (isOp) {
  if (!store.get('opkey', '')) document.body.classList.add('locked');
  $('keyBox').addEventListener('submit', e => { e.preventDefault(); store.set('opkey', $('keyIn').value.trim()); document.body.classList.remove('locked'); $('warn').textContent = ''; if (ws) ws.close(); else connect(); });
  $('mic').addEventListener('click', () => running ? stop() : start());
  $('clear').addEventListener('click', () => sendJSON({ type: 'clear' }));
  $('takeover').addEventListener('click', () => sendJSON({ type: 'takeover' }));
  document.querySelectorAll('.dl a').forEach(el => el.addEventListener('click', e => { e.preventDefault(); location.href = '/transcript?lang=' + el.dataset.lang + '&key=' + encodeURIComponent(store.get('opkey', '')); }));
  $('costReset').addEventListener('click', () => sendJSON({ type: 'resetCost' }));
  $('typeForm').addEventListener('submit', e => { e.preventDefault(); const v = $('typeIn').value.trim(); $('typeIn').value = ''; if (v) sendJSON({ type: 'text', text: v }); });
  for (const id of ['srcHint', 'engine', 'dev']) { $(id).value = store.get(id, $(id).value) || $(id).value; $(id).addEventListener('change', () => { store.set(id, $(id).value); sendConfig(); if (running && id !== 'dev') sendJSON({ type: 'start', force: true }); if (running && id === 'dev') { stop(); start(); } }); }
  $('gloss').value = store.get('gloss', '');
  let gT; $('gloss').addEventListener('input', () => { store.set('gloss', $('gloss').value); clearTimeout(gT); gT = setTimeout(sendConfig, 600); });
  listDevices();
}

// ---------- QR for stage screen ----------
if (isScreen && window.QRCode) { try { new QRCode($('qr'), { text: location.origin + '/', width: 182, height: 182, correctLevel: QRCode.CorrectLevel.M }); } catch { $('qr').textContent = location.origin; } }
else if (isScreen) $('qr').textContent = location.origin;
// stage screen: the QR card always starts below the header (the language triangle makes the header taller)
function placeQr() { const h = document.querySelector('header'); if (h) $('qrbox').style.top = Math.round(h.getBoundingClientRect().bottom + 14) + 'px'; }
if (isScreen) { placeQr(); addEventListener('resize', placeQr); new ResizeObserver(placeQr).observe(document.querySelector('header')); }

setTgt(tgt);
connect();
})();
