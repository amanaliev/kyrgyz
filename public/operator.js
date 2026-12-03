// Operator console: live monitor, recognition controls, usage, transcript
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(k, d) { try { return localStorage.getItem(k) ?? d } catch { return d } }, set(k, v) { try { localStorage.setItem(k, v) } catch {} } };
const plural = (n, a, b, c) => { const m = n % 100, d = n % 10; return m > 10 && m < 20 ? c : d === 1 ? a : d > 1 && d < 5 ? b : c; };
const LBL = { ky: 'Перевод · кыргызский', ru: 'Перевод · русский', en: 'Перевод · английский' };
const key = () => store.get('opkey', '');

// ---------- alerts ----------
const alerts = new Map();   // id -> {text, err}
function alert(id, text, err) {
  if (text) alerts.set(id, { text, err }); else alerts.delete(id);
  const a = [...alerts.values()].pop();
  $('alert').hidden = !a; if (a) { $('alert').textContent = a.text; $('alert').className = 'alert' + (a.err ? ' err' : ''); }
}

// ---------- live monitor ----------
let tgt = store.get('tgt', 'ky'); if (!LBL[tgt]) tgt = 'ky';
const segs = new Map(); let partial = '', lat = [];
function setTgt(l) {
  tgt = l; store.set('tgt', l);
  document.querySelectorAll('.chip').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.l === l)));
  $('botLbl').textContent = LBL[l]; render(true);
}
document.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => setTgt(b.dataset.l)));
const nearBottom = el => el.scrollHeight - el.scrollTop - el.clientHeight < 80;
function render(force) {
  const top = $('top'), bot = $('bot'), stickT = force || nearBottom(top), stickB = force || nearBottom(bot);
  const list = [...segs.values()].sort((a, b) => a.t - b.t).slice(-80), n = list.length;
  $('topList').innerHTML = list.map((s, i) => `<p class="seg${i < n - 4 ? ' old' : ''}">${esc((s.st === 'done' && s[s.src]) || s.orig)}</p>`).join('')
    + (partial ? `<p class="seg part">${esc(partial)}</p>` : '') + (!n && !partial ? '<p class="empty">Здесь появится речь со сцены</p>' : '');
  $('botList').innerHTML = n ? list.map((s, i) => {
    let txt = s[tgt] || (s.src === tgt && s.st === 'done' ? s.orig : '');
    const wait = !txt && s.st === 'pending';
    if (!txt) txt = wait ? '…' : s.orig;
    return `<p class="seg${i < n - 3 ? ' old' : ''}${wait ? ' wait' : ''}">${esc(txt)}</p>`;
  }).join('') : '<p class="empty">Здесь появится перевод</p>';
  if (stickT) top.scrollTop = top.scrollHeight;
  if (stickB) bot.scrollTop = bot.scrollHeight;
  $('back').hidden = nearBottom(bot);
}
$('bot').addEventListener('scroll', () => { $('back').hidden = nearBottom($('bot')); });
$('back').addEventListener('click', () => render(true));
function upsert(s) {
  if (!s || typeof s.id !== 'string') return;
  segs.set(s.id, s);
  if (s.st !== 'pending' && typeof s.ms === 'number') { lat.push(s.ms); if (lat.length > 30) lat.shift(); }
  if (segs.size > 120) [...segs.values()].sort((a, b) => a.t - b.t).slice(0, segs.size - 120).forEach(x => segs.delete(x.id));
}

// ---------- connection ----------
let ws = null, retry = 0, drops = 0, role = '';
function setLive(state, txt) { $('live').className = 'pill ' + state; $('liveTxt').textContent = txt; }
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?role=operator&key=' + encodeURIComponent(key()));
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => { retry = 0; setLive('on', 'Связь есть'); alert('net'); sendConfig(); if (running) sendJSON({ type: 'start' }); };
  ws.onmessage = e => {
    let m; try { m = JSON.parse(e.data) } catch { return }
    if (m.type === 'init' && m.profile && $('profile')) $('profile').value = m.profile;
    if (m.type === 'init') { segs.clear(); (m.segs || []).forEach(upsert); partial = m.partial || ''; syncGloss(m.glossary || ''); render(true); }
    else if (m.type === 'seg') { upsert(m.seg); if (m.seg && m.seg.st === 'pending') partial = ''; render(); showLatency(); }
    else if (m.type === 'partial') { partial = m.text || ''; render(); }
    else if (m.type === 'clear') { segs.clear(); partial = ''; render(true); }
    else if (m.type === 'role') applyRole(m.role);
    else if (m.type === 'gl') glShow(m);
    else if (m.type === 'gl.suggest') glSuggestShow(m);
    else if (m.type === 'gl.error') { $('glMsg').textContent = '⚠ ' + m.error; $('glSuggest').disabled = false; $('glSug').hidden = false; $('glSug').textContent = '⚠ ' + m.error; }
    else if (m.type === 'stats') { if (m.role && m.role !== role) applyRole(m.role); stats(m); }
    else if (m.type === 'error' && m.error === 'bad_key') { store.set('opkey', ''); showLogin('Неверный пароль'); }
  };
  ws.onclose = ev => {
    if (ev.code === 4001) return;
    setLive('off', 'Нет связи, переподключаюсь');
    drops++; if (drops > 1) alert('net', `Связь с сервером прерывалась ${drops} ${plural(drops, 'раз', 'раза', 'раз')}. Если часто — проверьте интернет ноутбука`);
    setTimeout(connect, Math.min(10000, 800 * 2 ** retry++));
  };
}
function sendJSON(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
// the event glossary lives on the server: a laptop only sends it after it has seen the server copy, so an empty laptop never wipes it
let glSynced = false;
function sendConfig() { const c = { type: 'config', srcHint: $('srcHint').value, engine: $('engine').value, profile: $('profile').value }; if (glSynced) c.glossary = $('gloss').value; sendJSON(c); }
function syncGloss(server) {
  if (server) { $('gloss').value = server; store.set('gloss', server); }
  glSynced = true;
  if (!server && $('gloss').value) sendConfig();   // first run: move what this laptop had to the server
}
function applyRole(r) {
  role = r;
  const standby = r === 'standby';
  if (standby && running) stop(true);
  $('mic').disabled = standby; $('takeover').hidden = !standby;
  $('role').textContent = standby ? 'Резервный экран' : 'Основной экран';
  $('role').className = 'pill ' + (standby ? 'standby' : 'main');
  alert('role', standby ? 'Эфиром управляет другой экран. Нажмите «Основной экран», чтобы забрать управление' : '');
}
const ASR = { off: 'выкл', listening: 'слушает', connecting: 'подключается' };
function glStatus(g) {
  if (!g) return;
  const when = g.savedAt ? new Date(g.savedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
  const name = $('profile')?.selectedOptions[0]?.textContent || g.key;
  const el = $('glStatus');
  el.className = 'gl-status ' + (g.asrStale ? 'warn' : 'ok');
  el.innerHTML = (g.asrStale ? '<b>⚠ Словарь изменился после старта распознавания</b>, перевод уже на новом, распознавание на старом' : '<b>✓ Словарь работает</b>')
    + `<br>Постоянный «${esc(name)}»: ${g.lines} ${plural(g.lines, 'строка', 'строки', 'строк')}, сохранен ${when}${g.by ? ' (' + esc(g.by) + ')' : ''}`
    + `<br>Добавки эфира: ${g.eventLines} ${plural(g.eventLines, 'строка', 'строки', 'строк')} · подсказок в распознавание: ${g.asrTerms}`;
  $('glRestart').hidden = !g.asrStale;
}
function stats(m) {
  if (m.gl) GL_LAST = m.gl;
  glStatus(m.gl);
  $('sV').textContent = m.viewers;
  if (m.audience) {
    const a = m.audience; $('aNow').textContent = a.now; $('aPeak').textContent = a.peakToday; $('aToday').textContent = a.today; $('aAll').textContent = a.all;
    const max = Math.max(1, ...a.days.map(d => d.unique)), today = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);
    $('aDays').innerHTML = a.days.map(d => `<i class="${d.day === today ? 'today' : ''}" style="height:${Math.max(4, d.unique / max * 100)}%" title="${esc(d.day)}: ${d.unique} уникальных, пик ${d.peak}"></i>`).join('');
  }
  $('sA').textContent = ASR[m.asr] || m.asr;
  if (typeof m.transcript === 'number') $('tCount').textContent = `${m.transcript} ${plural(m.transcript, 'фраза', 'фразы', 'фраз')}`;
  if (m.audio) {
    const lv = m.audio.level, flowing = m.audio.flowing;
    $('lvl').style.width = (flowing ? Math.min(100, Math.max(4, lv)) : 0) + '%';
    $('lvl').style.background = !flowing ? '#555' : lv < 3 ? 'var(--red)' : 'var(--lime)';
    $('lvlTxt').textContent = !flowing ? (running ? 'звук не доходит' : 'звук выключен') : lv < 3 ? 'тишина' : 'звук идет';
    alert('audio', running && flowing && lv < 3 ? 'Сервер получает тишину: проверьте источник звука и громкость на пульте' : running && !flowing ? 'Звук не доходит до сервера' : '');
  }
  const miss = Object.entries(m.keys || {}).filter(([, v]) => !v).map(([k]) => k);
  alert('keys', miss.length ? 'На сервере не заданы ключи: ' + miss.join(', ') : '', true);
}
function showLatency() { if (lat.length) $('sMs').textContent = (lat.reduce((a, b) => a + b, 0) / lat.length / 1000).toFixed(1) + ' с'; }

// ---------- audio ----------
let audioCtx = null, stream = null, node = null, running = false;
async function listDevices() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
    const cur = $('dev').value || store.get('dev', '');
    $('dev').innerHTML = '<option value="">По умолчанию</option>' + devs.map(d => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Микрофон')}</option>`).join('');
    $('dev').value = devs.some(d => d.deviceId === cur) ? cur : '';
  } catch {}
}
function micUI() { $('mic').textContent = running ? 'Остановить эфир' : 'Начать эфир'; $('mic').classList.toggle('live', running); }
async function start() {
  alert('mic');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: $('dev').value ? { exact: $('dev').value } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 } });
    audioCtx = new AudioContext({ sampleRate: 16000 });
    await audioCtx.audioWorklet.addModule('/pcm-worklet.js');
    const src = audioCtx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(audioCtx, 'pcm-tap');
    node.port.onmessage = e => { if (ws && ws.readyState === 1 && ws.bufferedAmount < 512000) ws.send(e.data); };
    src.connect(node);
    sendConfig(); sendJSON({ type: 'start', force: true });
    running = true; micUI(); listDevices();
  } catch (e) { alert('mic', 'Микрофон не запустился: ' + (e.message || e), true); stop(); }
}
function stop(local) {
  if (!local) sendJSON({ type: 'stop' });
  try { node && node.disconnect(); } catch {}
  try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
  try { audioCtx && audioCtx.close(); } catch {}
  node = stream = audioCtx = null; running = false; micUI();
}

// ---------- usage for a chosen period ----------
const day0 = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
function period() {
  const now = Date.now(), p = $('cPeriod').value;
  if (p === 'today') return [day0(now), now, 'сегодня'];
  if (p === 'yesterday') return [day0(now) - 864e5, day0(now) - 1, 'вчера'];
  if (p === '7d') return [day0(now) - 6 * 864e5, now, 'за 7 дней'];
  if (p === '30d') return [day0(now) - 29 * 864e5, now, 'за 30 дней'];
  if (p === 'custom') {
    const f = $('cFrom').valueAsNumber, t = $('cTo').valueAsNumber;
    const tz = new Date().getTimezoneOffset() * 60000;
    return [isNaN(f) ? 0 : f + tz, isNaN(t) ? now : t + tz + 864e5 - 1, 'за период'];
  }
  return [0, now, 'за все время'];
}
async function loadUsage() {
  if (!key()) return;
  const [from, to] = period();
  try {
    const r = await fetch(`/usage?key=${encodeURIComponent(key())}&from=${from}&to=${Math.round(to)}`, { cache: 'no-store' });
    if (r.ok) renderCost(await r.json());
  } catch {}
}
function renderCost(c) {
  const usd = v => '$' + (v < 10 ? v.toFixed(v < 1 ? 3 : 2) : v.toFixed(1));
  const mins = sec => sec < 60 ? Math.round(sec) + ' с' : sec < 3600 ? Math.round(sec / 60) + ' мин' : (sec / 3600).toFixed(1) + ' ч';
  const k = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
  $('cTotal').textContent = usd(c.total);
  const airHours = (c.sec.soniox + c.sec.elevenlabs) / 3600;
  $('cRate').textContent = airHours > 0.1 ? `≈ ${usd(c.total / airHours)} за час эфира` : '';
  const parts = [c.claude, c.soniox, c.elevenlabs], sum = c.total || 1;
  $('cBar').querySelectorAll('i').forEach((el, i) => { el.style.width = (parts[i] / sum * 100).toFixed(1) + '%'; });
  const rows = [
    ['Claude', 'var(--orange)', c.calls ? `перевод · ${c.calls} ${plural(c.calls, 'фраза', 'фразы', 'фраз')} · ${k(c.tok.in + c.tok.cw + c.tok.cr + c.tok.out)} ток.` : 'перевод', c.claude],
    ['Soniox', 'var(--lime)', c.src && c.src.soniox === 'actual' ? 'распознавание · факт по счету Soniox' : c.sec.soniox ? 'распознавание · ' + mins(c.sec.soniox) : 'распознавание ru + en', c.soniox],
    ['ElevenLabs', 'var(--green)', c.sec.elevenlabs ? 'распознавание · ' + mins(c.sec.elevenlabs) : 'распознавание ky + ru + en', c.elevenlabs],
  ];
  $('cRows').innerHTML = rows.map(([n, col, d, v]) => `<span class="c-name" style="--c:${col}">${esc(n)}</span><span class="c-det">${esc(d)}</span><span class="c-usd">${esc(usd(v))}</span>`).join('');
  const dt = t => new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const parts2 = [];
  if (c.src && c.src.soniox === 'actual') parts2.push('Soniox — фактические суммы из его кабинета' + (c.sonioxSince ? ` с ${new Date(c.sonioxSince).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}` : ''));
  if (c.src && c.src.claude === 'mixed') parts2.push('Claude за 28 ноября — факт из Console, дальше — точный учет токенов по тарифу');
  parts2.push(`${c.src && c.src.claude === 'mixed' ? 'ElevenLabs' : 'Claude и ElevenLabs'} — оценка по тарифам с ${dt(c.recordingSince)}`);
  parts2.push(`Render $${c.renderMonth} в месяц отдельно`);
  $('cNote').textContent = parts2.join(' · ');
}
$('cPeriod').value = store.get('cPeriod', 'all');
$('cRange').hidden = $('cPeriod').value !== 'custom';
$('cFrom').value = store.get('cFrom', ''); $('cTo').value = store.get('cTo', '');
$('cPeriod').addEventListener('change', () => { store.set('cPeriod', $('cPeriod').value); $('cRange').hidden = $('cPeriod').value !== 'custom'; loadUsage(); });
for (const id of ['cFrom', 'cTo']) $(id).addEventListener('change', () => { store.set(id, $(id).value); loadUsage(); });
setInterval(loadUsage, 10000);

// ---------- controls ----------
$('mic').addEventListener('click', () => running ? stop() : start());
$('takeover').addEventListener('click', () => sendJSON({ type: 'takeover' }));
$('typeForm').addEventListener('submit', e => { e.preventDefault(); const v = $('typeIn').value.trim(); $('typeIn').value = ''; if (v) sendJSON({ type: 'text', text: v }); });
let armT = null;
$('clear').addEventListener('click', () => {   // two clicks within 3 s instead of a blocking dialog
  const b = $('clear');
  if (b.classList.contains('armed')) { clearTimeout(armT); b.classList.remove('armed'); b.textContent = 'Очистить экраны зрителей'; sendJSON({ type: 'clear' }); return; }
  b.classList.add('armed'); b.textContent = 'Нажмите еще раз, чтобы очистить';
  armT = setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Очистить экраны зрителей'; }, 3000);
});
document.querySelectorAll('.dl a').forEach(el => el.addEventListener('click', e => { e.preventDefault(); location.href = '/transcript?lang=' + el.dataset.lang + '&key=' + encodeURIComponent(key()); }));
$('profile').addEventListener('change', () => { sendConfig(); setTimeout(() => location.reload(), 400); });
for (const id of ['srcHint', 'engine', 'dev']) {
  const sk = id === 'engine' ? 'engine_v2' : id;   // v2: earlier saved Soniox choices are ignored, ElevenLabs is the default
  $(id).value = store.get(sk, $(id).value) || $(id).value;
  $(id).addEventListener('change', () => {
    store.set(sk, $(id).value); sendConfig();
    if (running && id !== 'dev') sendJSON({ type: 'start', force: true });
    if (running && id === 'dev') { stop(); start(); }
  });
}
$('gloss').value = store.get('gloss', '');

// ---------- permanent glossary: on the server disk, edited here, grows after every event ----------
let glDirty = false;
$('glOpen').addEventListener('click', () => { const open = $('glPanel').hidden; $('glPanel').hidden = !open; if (open) sendJSON({ type: 'gl.get', key: $('profile').value }); });
$('glText').addEventListener('input', () => { glDirty = true; $('glMsg').textContent = 'не сохранено'; });
$('glSave').addEventListener('click', () => { sendJSON({ type: 'gl.save', key: $('profile').value, text: $('glText').value }); $('glMsg').textContent = 'сохраняю…'; });
$('glHist').addEventListener('change', () => {
  const id = $('glHist').value; if (!id) return;
  if (confirm('Вернуть эту версию? Текущая сохранится в истории')) sendJSON({ type: 'gl.restore', key: $('profile').value, id });
  $('glHist').value = '';
});
$('glDl').addEventListener('click', e => { e.preventDefault(); location.href = '/glossary.txt?event=1&p=' + $('profile').value + '&key=' + encodeURIComponent(key()); });
$('glRestart').addEventListener('click', () => sendJSON({ type: 'start', force: true }));
$('glSuggest').addEventListener('click', () => { $('glSuggest').disabled = true; $('glSug').hidden = false; $('glSug').textContent = 'Читаю эфир и ищу, чего не хватает в словаре… до минуты'; sendJSON({ type: 'gl.suggest', key: $('profile').value }); });
function glShow(m) {
  if (!glDirty || m.saved || m.restored || m.added !== undefined) { $('glText').value = m.text; glDirty = false; }
  $('glMsg').textContent = m.saved ? '✓ сохранено' : m.restored ? '✓ версия возвращена' : m.added !== undefined ? `✓ добавлено строк: ${m.added}` : '';
  $('glHist').innerHTML = '<option value="">Вернуть версию…</option>' + (m.history || []).map(h => `<option value="${esc(h.id)}">${esc(h.at.slice(0, 16).replace('T', ' '))} · ${h.lines} строк</option>`).join('');
  glStatus({ ...m.info, eventLines: GL_LAST.eventLines ?? 0, asrTerms: GL_LAST.asrTerms ?? 0, asrStale: GL_LAST.asrStale });
}
let GL_LAST = {};
function glSuggestShow(m) {
  if (m.busy) return;
  $('glSuggest').disabled = false;
  const items = m.items || [];
  if (!items.length) { $('glSug').textContent = 'Новых слов не нашлось: словарь уже покрывает этот эфир'; return; }
  $('glSug').innerHTML = `<b>Предложения из эфира (${items.length})</b><div>` + items.map((x, i) => `<label><input type="checkbox" data-i="${i}" checked><span><code>${esc(x.line)}</code><small>${esc(x.why)}</small></span></label>`).join('')
    + `</div><div class="gl-btns"><button type="button" class="btn sm go" id="glAdd">Добавить отмеченные в постоянный словарь</button><button type="button" class="btn sm sec" id="glSugClose">Закрыть</button></div>`;
  $('glAdd').onclick = () => {
    const lines = [...$('glSug').querySelectorAll('input:checked')].map(c => items[+c.dataset.i].line);
    sendJSON({ type: 'gl.add', key: $('profile').value, lines }); $('glSug').hidden = true;
  };
  $('glSugClose').onclick = () => { $('glSug').hidden = true; };
}
let gT; $('gloss').addEventListener('input', () => { store.set('gloss', $('gloss').value); clearTimeout(gT); gT = setTimeout(sendConfig, 600); });

// ---------- login ----------
function showLogin(msg) { document.body.classList.add('locked'); $('keyBox').hidden = false; if (msg) $('keyBox').querySelector('p').textContent = msg; $('keyIn').focus(); }
$('keyBox').addEventListener('submit', e => { e.preventDefault(); store.set('opkey', $('keyIn').value.trim()); location.reload(); });

setTgt(tgt); micUI();
if (!key()) showLogin(); else { connect(); listDevices(); loadUsage(); }
})();
