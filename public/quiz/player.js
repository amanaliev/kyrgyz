(() => {
const { $, esc, store, SHAPES, now, show, connect, plural, fmt } = Q;
let id = store.get('quizId', '');
if (!/^[a-z0-9]{8,24}$/.test(id)) { id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); store.set('quizId', id); }
let state = null, me = null, joined = false, tick = null;

const conn = connect('', onMsg, () => conn.send({ type: 'hello', id }));
$('nameIn').value = store.get('quizName', '');
$('joinForm').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('nameIn').value.trim().slice(0, 20); if (!name) return;
  store.set('quizName', name); conn.send({ type: 'join', id, name });
});

function onMsg(m) {
  if (m.type === 'state') { state = m; render(); }
  else if (m.type === 'me') { me = m; joined = !!m.name; render(); }
  else if (m.type === 'kicked') { joined = false; me = null; show('sJoin'); }
}
function topLine() {
  if (!me) return '';
  return `${esc(me.name)} · <b>${fmt(me.score)}</b>`;
}
function render() {
  if (!state) return;
  ['meTop1', 'meTop2', 'meTop3', 'meTop4'].forEach(k => $(k).innerHTML = topLine());
  if (!joined) { show('sJoin'); return; }
  const qn = state.q ? `Вопрос ${state.q.i + 1} из ${state.total}` : '';
  ['qNum', 'qNum2', 'qNum3'].forEach(k => $(k).textContent = qn);
  clearInterval(tick);
  if (state.phase === 'lobby') {
    $('waitH').textContent = `Вы в игре, ${me.name}!`;
    $('waitP').textContent = `Уже ${state.players} ${plural(state.players, 'участник', 'участника', 'участников')}. Смотрите на экран, скоро начнем`;
    show('sWait');
  } else if (state.phase === 'question') {
    if (me.answered !== null && me.answered !== undefined) {
      const i = me.answered;
      $('sentTile').innerHTML = `<div class="tile k${i}" style="margin-top:8px">${SHAPES[i]}<span class="txt">${esc(state.q.a[i])}</span></div>`;
      $('sentP').textContent = `Ответили ${state.answered} из ${state.players}`;
      show('sSent');
    } else {
      $('pq').textContent = state.q.text;
      const key = state.q.i + ':' + state.q.a.join('|');
      if ($('pgrid').dataset.k !== key) {
        $('pgrid').dataset.k = key;
        $('pgrid').innerHTML = state.q.a.map((a, i) => `<button class="tile k${i}" data-i="${i}">${SHAPES[i]}<span class="txt">${esc(a)}</span></button>`).join('');
      }
      show('sQ');
      const upd = () => { const left = Math.max(0, state.q.endsAt - now()); $('tbar').style.transform = `scaleX(${Math.min(1, left / (state.q.seconds * 1000))})`; };
      upd(); tick = setInterval(upd, 250);
    }
  } else if (state.phase === 'reveal') {
    const l = me.last;
    const ok = l && l.correct;
    $('badge').textContent = !l || l.choice === null ? 'Время вышло' : ok ? 'Верно!' : 'Мимо';
    $('badge').className = 'badge ' + (ok ? 'good' : 'bad');
    $('plus').textContent = ok ? `+${fmt(l.points)}` + (l.streak >= 3 ? ` · серия ${l.streak} подряд` : '') : `Правильно: ${state.q.a[state.reveal.correct]}`;
    $('pexp').textContent = state.reveal.explain;
    $('rankLine').innerHTML = `Вы на <b>${me.rank}</b> месте из ${me.of} · <b>${fmt(me.score)}</b> ${plural(me.score, 'балл', 'балла', 'баллов')}`;
    show('sRes');
  } else if (state.phase === 'final') {
    $('fRank').textContent = me.rank || '–';
    $('fOf').textContent = `из ${me.of}`;
    $('fScore').textContent = `${fmt(me.score)} ${plural(me.score, 'балл', 'балла', 'баллов')}`;
    show('sFinal');
  }
}
$('pgrid').addEventListener('click', e => {
  const b = e.target.closest('.tile'); if (!b || !state || state.phase !== 'question') return;
  const i = +b.dataset.i;
  conn.send({ type: 'answer', q: state.q.i, choice: i });
  if (navigator.vibrate) try { navigator.vibrate(30); } catch {}
  me = { ...me, answered: i }; render();
});
})();
