(() => {
const { $, esc, store, SHAPES, now, show, connect, plural, fmt } = Q;
let state = null, names = [], conn = null, tick = null, lastConfetti = '';
const playUrl = /^creapark\./.test(location.host) ? location.origin + '/' : location.origin + '/quiz';
$('url').textContent = playUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
if (window.QRCode) try { new QRCode($('qr'), { text: playUrl, width: 512, height: 512, correctLevel: QRCode.CorrectLevel.M }); } catch {}

function start() {
  conn = connect('?role=host&key=' + encodeURIComponent(store.get('opkey', '')), onMsg);
  $('controls').hidden = false;
}
$('keyForm').addEventListener('submit', e => { e.preventDefault(); store.set('opkey', $('keyIn').value.trim()); location.reload(); });
if (store.get('opkey', '')) start(); else show('hKey');

function onMsg(m) {
  if (m.type === 'error' && m.error === 'bad_key') { store.set('opkey', ''); $('controls').hidden = true; show('hKey'); return; }
  if (m.type === 'lobby') { names = m.names || []; if (state && state.phase === 'lobby') renderLobby(); return; }
  if (m.type === 'state') { state = m; render(); }
}
function renderLobby() {
  $('lCount').textContent = state.players;
  $('lCountTxt').textContent = plural(state.players, 'участник', 'участника', 'участников');
  $('names').innerHTML = names.slice(-120).map(n => `<span>${esc(n)}</span>`).join('');
}
function tiles(q, reveal) {
  const max = reveal ? Math.max(1, ...reveal.counts) : 1;
  return q.a.map((a, i) => {
    const ok = reveal && i === reveal.correct;
    const dim = reveal && !ok ? ' dim' : '';
    const extra = reveal ? `<span class="cnt">${reveal.counts[i]}</span>${ok ? '<span class="ok">✓</span>' : ''}<span class="bar" style="width:${(reveal.counts[i] / max * 100).toFixed(0)}%"></span>` : '';
    return `<div class="tile k${i}${dim}">${SHAPES[i]}<span class="txt">${esc(a)}</span>${extra}</div>`;
  }).join('');
}
function lb(list) {
  return list.map(p => `<li><span class="r">${p.rank}</span><span class="n">${esc(p.name)}</span><span class="s">${fmt(p.score)}</span></li>`).join('');
}
function render() {
  clearInterval(tick);
  const label = { lobby: 'Начать', question: 'Показать ответ', reveal: state.q && state.q.i + 1 >= state.total ? 'Итоги' : 'Следующий вопрос', final: 'Итоги' }[state.phase];
  $('bNext').textContent = label; $('bNext').hidden = state.phase === 'final';
  if (state.phase === 'lobby') { show('hLobby'); renderLobby(); return; }
  if (state.phase === 'question') {
    show('hQ');
    $('qNum').textContent = `Вопрос ${state.q.i + 1} / ${state.total}`;
    $('qText').textContent = state.q.text;
    const key = String(state.q.i);
    if ($('qGrid').dataset.k !== key) { $('qGrid').dataset.k = key; $('qGrid').innerHTML = tiles(state.q); }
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
    $('rTop').innerHTML = lb(state.top || []) || '<li><span></span><span class="n">Пока никто не набрал баллов</span><span></span></li>';
    return;
  }
  if (state.phase === 'final') {
    show('hF');
    const t = state.top || [];
    const step = (p, cls, place) => p ? `<div class="step ${cls}"><div class="place">${place}</div><div class="who">${esc(p.name)}</div><div class="pts">${fmt(p.score)}</div></div>` : `<div class="step ${cls}" style="opacity:.25"><div class="place">${place}</div></div>`;
    $('podium').innerHTML = step(t[1], 'p2', 2) + step(t[0], 'p1', 1) + step(t[2], 'p3', 3);
    $('fTop').innerHTML = lb(t);
    const sig = t.map(p => p.name + p.score).join();
    if (sig !== lastConfetti && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      lastConfetti = sig;
      const cols = ['#bcd858', '#f68623', '#ef4a23', '#0b7c46', '#ffffff'];
      $('confetti').innerHTML = Array.from({ length: 140 }, () =>
        `<i style="left:${(Math.random() * 100).toFixed(1)}%;background:${cols[Math.floor(Math.random() * 5)]};animation-duration:${(2.5 + Math.random() * 3).toFixed(2)}s;animation-delay:${(Math.random() * 1.5).toFixed(2)}s"></i>`).join('');
    }
  }
}
$('bNext').addEventListener('click', () => conn && conn.send({ type: 'next' }));
$('bRestart').addEventListener('click', () => { if (conn && confirmRestart()) conn.send({ type: 'restart' }); });
let armed = 0;
function confirmRestart() { // two clicks within 3 s instead of a blocking dialog
  if (Date.now() - armed < 3000) { armed = 0; $('bRestart').textContent = 'Заново'; return true; }
  armed = Date.now(); $('bRestart').textContent = 'Точно заново?'; setTimeout(() => { $('bRestart').textContent = 'Заново'; }, 3000); return false;
}
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space' || e.code === 'ArrowRight' || e.code === 'Enter') { e.preventDefault(); conn && conn.send({ type: 'next' }); }
  if (e.code === 'KeyF') document.documentElement.requestFullscreen?.().catch(() => {});
});
})();
