(() => {
const { $, esc, store, SHAPES, now, show, connect, plural, fmt } = Q;
let state = null, names = [], conn = null, tick = null, finalRun = null;
const playUrl = /^creapark\./.test(location.host) ? location.origin + '/' : location.origin + '/quiz';
document.querySelectorAll('.js-url').forEach(el => el.textContent = playUrl.replace(/^https?:\/\//, '').replace(/\/$/, ''));
if (window.QRCode) {
  try { new QRCode($('qr'), { text: playUrl, width: 512, height: 512, correctLevel: QRCode.CorrectLevel.M }); } catch {}
  try { new QRCode($('qrMini'), { text: playUrl, width: 256, height: 256, correctLevel: QRCode.CorrectLevel.M }); } catch {}
}

function start() { conn = connect('?role=host&key=' + encodeURIComponent(store.get('opkey', '')), onMsg); $('controls').hidden = false; }
$('keyForm').addEventListener('submit', e => { e.preventDefault(); store.set('opkey', $('keyIn').value.trim()); location.reload(); });
if (store.get('opkey', '')) start(); else show('hKey');

function onMsg(m) {
  if (m.type === 'error' && m.error === 'bad_key') { store.set('opkey', ''); $('controls').hidden = true; show('hKey'); return; }
  if (m.type === 'lobby') { names = m.names || []; if (state && state.phase === 'lobby') renderLobby(); return; }
  if (m.type === 'state') { state = m; render(); }
}
function renderLobby() {
  $('howTxt').textContent = `${state.total} ${plural(state.total, 'вопрос', 'вопроса', 'вопросов')} по 30 секунд. Чем быстрее верный ответ, тем больше баллов`;
  $('lCount').textContent = state.players;
  $('lCountTxt').textContent = plural(state.players, 'участник', 'участника', 'участников');
  $('names').innerHTML = names.slice(-120).map(n => `<span>${esc(n)}</span>`).join('');
}
function tiles(q, reveal) {
  const max = reveal ? Math.max(1, ...reveal.counts) : 1;
  return q.a.map((a, i) => {
    const ok = reveal && i === reveal.correct;
    const extra = reveal ? `<span class="cnt">${reveal.counts[i]}</span>${ok ? '<span class="ok">✓</span>' : ''}<span class="bar" style="width:${(reveal.counts[i] / max * 100).toFixed(0)}%"></span>` : '';
    return `<div class="tile k${i}${reveal && !ok ? ' dim' : ''}">${SHAPES[i]}<span class="txt">${esc(a)}</span>${extra}</div>`;
  }).join('');
}
const row = p => `<li><span class="r">${p.rank}</span><span class="n">${esc(p.name)}</span><span class="s">${fmt(p.score)}</span></li>`;
const restRow = p => `<li><span class="r">${p.rank}.</span><span class="n">${esc(p.name)}</span><span class="s">${fmt(p.score)}</span></li>`;

function render() {
  clearInterval(tick);
  if (state.phase !== 'final') stopFinal();
  $('miniqr').hidden = state.phase === 'lobby';
  const last = state.q && state.q.i + 1 >= state.total;
  $('bNext').textContent = { lobby: 'Начать', question: 'Показать ответ', reveal: last ? 'Итоги' : 'Следующий вопрос', final: '' }[state.phase];
  $('bNext').hidden = state.phase === 'final';
  if (state.phase === 'lobby') { show('hLobby'); renderLobby(); return; }
  if (state.phase === 'question') {
    show('hQ');
    $('qNum').textContent = `Вопрос ${state.q.i + 1} / ${state.total}`;
    $('qText').textContent = state.q.text;
    if ($('qGrid').dataset.k !== String(state.q.i)) { $('qGrid').dataset.k = String(state.q.i); $('qGrid').innerHTML = tiles(state.q); }
    const upd = () => {
      const total = state.q.seconds * 1000, left = Math.max(0, state.q.endsAt - now());
      $('ringNum').textContent = Math.ceil(Math.min(left, total) / 1000);
      $('ringArc').style.strokeDashoffset = (276.5 * (1 - Math.min(1, left / total))).toFixed(1);
      $('ringArc').style.stroke = left < 5000 ? '#ef4a23' : left < 12000 ? '#f68623' : '#bcd858';
      $('qAns').textContent = `Ответили ${state.answered} из ${state.players}`;
    };
    upd(); tick = setInterval(upd, 200);
    return;
  }
  if (state.phase === 'reveal') {
    show('hR');
    $('rNum').textContent = `Вопрос ${state.q.i + 1} / ${state.total} · ответили ${state.answered} из ${state.players}`;
    $('rText').textContent = state.q.text;
    $('rGrid').innerHTML = tiles(state.q, state.reveal);
    $('rExp').textContent = state.reveal.explain;
    const all = state.all || [];
    $('rTop').innerHTML = all.slice(0, 10).map(row).join('') || '<li><span></span><span class="n">Пока никто не набрал баллов</span><span></span></li>';
    $('rRest').innerHTML = all.slice(10).map(restRow).join('');
    return;
  }
  if (state.phase === 'final') { show('hF'); runFinal(state.all || []); }
}

// ---------- ceremonial final: places 10 → 1, then everybody ----------
function stopFinal() {
  if (!finalRun) return;
  finalRun.timers.forEach(clearTimeout); cancelAnimationFrame(finalRun.raf); finalRun = null;
  $('fx').getContext('2d').clearRect(0, 0, $('fx').width, $('fx').height); $('confetti').innerHTML = '';
}
function runFinal(all) {
  const top = all.slice(0, 10), rest = all.slice(10);
  if (finalRun) {                       // already playing: just refresh the "everybody" list
    $('fRest').innerHTML = rest.map(restRow).join('');
    return;
  }
  finalRun = { timers: [], raf: 0 };
  const at = (ms, fn) => finalRun.timers.push(setTimeout(fn, ms));
  $('fMeta').textContent = `Итоги · ${all.length} ${plural(all.length, 'участник', 'участника', 'участников')}`;
  $('fTop').innerHTML = top.map(row).join('');
  $('fRest').innerHTML = rest.map(restRow).join('');
  $('fRest').classList.remove('in'); $('fRestH').classList.remove('in');
  const items = [...$('fTop').children];
  let t = 1000;
  for (let i = items.length - 1; i >= 0; i--) {
    const place = i + 1;
    at(t, () => { items[i].classList.add('in'); place === 1 ? fanfare() : blip(place); if (place === 1) celebrate(); });
    t += place <= 4 ? 1800 : 1100;     // slow down for the podium
  }
  at(t + 1500, () => { $('fRestH').classList.add('in'); $('fRest').classList.add('in'); });
}

// ---------- sound (Web Audio, unlocked by the host's clicks/keys) ----------
let ac = null;
const audio = () => { try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume(); } catch {} return ac; };
document.addEventListener('pointerdown', audio, { once: true });
document.addEventListener('keydown', audio, { once: true });
function note(freq, start, dur, type = 'sawtooth', vol = .16) {
  const a = audio(); if (!a) return;
  const o = a.createOscillator(), g = a.createGain(), f = a.createBiquadFilter();
  o.type = type; o.frequency.value = freq; f.type = 'lowpass'; f.frequency.value = 2400;
  const t0 = a.currentTime + start;
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(vol, t0 + .03); g.gain.setValueAtTime(vol, t0 + dur - .08); g.gain.linearRampToValueAtTime(0, t0 + dur);
  o.connect(f).connect(g).connect(a.destination); o.start(t0); o.stop(t0 + dur + .02);
}
function blip(place) { const f = 330 * Math.pow(2, (10 - place) / 12); note(f, 0, .18, 'triangle', .2); note(f * 1.5, .12, .22, 'triangle', .14); }
function fanfare() {
  // G C E G — E G C' (held), brass-ish
  const seq = [[392, 0, .16], [523, .16, .16], [659, .32, .16], [784, .48, .38], [659, .9, .16], [784, 1.06, .16], [1047, 1.22, 1.3]];
  for (const [f, s, d] of seq) { note(f, s, d); note(f / 2, s, d, 'square', .06); }
}

// ---------- fireworks + confetti ----------
function celebrate() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cols = ['#bcd858', '#f68623', '#ef4a23', '#0b7c46', '#ffffff'];
  $('confetti').innerHTML = Array.from({ length: 160 }, () =>
    `<i style="left:${(Math.random() * 100).toFixed(1)}%;background:${cols[Math.floor(Math.random() * 5)]};animation-duration:${(2.5 + Math.random() * 3).toFixed(2)}s;animation-delay:${(Math.random() * 1.2).toFixed(2)}s"></i>`).join('');
  const cv = $('fx'), ctx = cv.getContext('2d');
  const W = cv.width = innerWidth * devicePixelRatio, H = cv.height = innerHeight * devicePixelRatio;
  const sparks = [];
  const burst = () => {
    const x = W * (.15 + Math.random() * .7), y = H * (.12 + Math.random() * .35), c = cols[Math.floor(Math.random() * 4)];
    for (let i = 0; i < 90; i++) { const a = Math.random() * Math.PI * 2, v = (2 + Math.random() * 5) * devicePixelRatio; sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, c }); }
    note(140 + Math.random() * 60, 0, .25, 'triangle', .12);
  };
  let n = 0; const fire = () => { if (!finalRun) return; burst(); if (++n < 9) finalRun.timers.push(setTimeout(fire, 350 + Math.random() * 450)); };
  fire();
  const step = () => {
    if (!finalRun) return;
    ctx.clearRect(0, 0, W, H);
    for (const s of sparks) { s.x += s.vx; s.y += s.vy; s.vy += .06 * devicePixelRatio; s.vx *= .985; s.life -= .012;
      if (s.life > 0) { ctx.globalAlpha = s.life; ctx.fillStyle = s.c; ctx.beginPath(); ctx.arc(s.x, s.y, 2.6 * devicePixelRatio, 0, 7); ctx.fill(); } }
    ctx.globalAlpha = 1;
    if (sparks.some(s => s.life > 0) || n < 9) finalRun.raf = requestAnimationFrame(step); else ctx.clearRect(0, 0, W, H);
  };
  finalRun.raf = requestAnimationFrame(step);
}

$('bNext').addEventListener('click', () => conn && conn.send({ type: 'next' }));
let armed = 0;
$('bRestart').addEventListener('click', () => {   // two clicks within 3 s instead of a blocking dialog
  if (Date.now() - armed < 3000) { armed = 0; $('bRestart').textContent = 'Заново'; conn && conn.send({ type: 'restart' }); return; }
  armed = Date.now(); $('bRestart').textContent = 'Точно заново?'; setTimeout(() => { $('bRestart').textContent = 'Заново'; }, 3000);
});
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space' || e.code === 'ArrowRight' || e.code === 'Enter') { e.preventDefault(); conn && conn.send({ type: 'next' }); }
  if (e.code === 'KeyF') document.documentElement.requestFullscreen?.().catch(() => {});
});
})();
