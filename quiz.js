// CreaPark live quiz — Kahoot-style: host screen + players on phones, speed-based scoring
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';

export function attachQuiz(server, { dir, operatorKey }) {
  const QUIZ = JSON.parse(fs.readFileSync(path.join(dir, 'quiz-questions.json'), 'utf8'));
  const SECONDS = QUIZ.seconds || 30;
  const MAX_POINTS = 1000;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

  const st = { phase: 'lobby', qi: -1, startAt: 0, endsAt: 0, answers: new Map(), timer: null };
  const players = new Map();   // id -> {id, name, score, last: {q, correct, points, choice}, sockets:Set}
  const hosts = new Set();

  const send = (ws, o) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); };
  const ranked = () => [...players.values()].filter(p => p.name).sort((a, b) => b.score - a.score || a.joinedAt - b.joinedAt);
  const top = n => ranked().slice(0, n).map((p, i) => ({ rank: i + 1, name: p.name, score: p.score }));
  const all = () => ranked().slice(0, 1000).map((p, i) => ({ rank: i + 1, name: p.name, score: p.score }));

  const lobbyNames = () => ranked().filter(p => p.sockets.size).slice(0, 200).map(p => p.name);
  function publicState() {
    const q = QUIZ.questions[st.qi];
    const s = { type: 'state', phase: st.phase, now: Date.now(), total: QUIZ.questions.length, players: [...players.values()].filter(p => p.name && (st.phase !== 'lobby' || p.sockets.size)).length, title: QUIZ.title };
    if (q && (st.phase === 'question' || st.phase === 'reveal')) {
      s.q = { i: st.qi, text: q.q, a: q.a, endsAt: st.endsAt, seconds: SECONDS };
      s.answered = st.answers.size;
    }
    if (st.phase === 'reveal') {
      const counts = [0, 0, 0, 0];
      for (const a of st.answers.values()) counts[a.choice]++;
      s.reveal = { correct: q.correct, explain: q.explain, counts };
      s.all = all();
    }
    if (st.phase === 'final') s.all = all();
    return s;
  }
  function personal(p) {
    const r = ranked(); const rank = r.indexOf(p) + 1;
    return { type: 'me', id: p.id, name: p.name, score: p.score, rank, of: r.length, last: p.last && p.last.q === st.qi ? p.last : null,
      answered: st.answers.has(p.id) ? st.answers.get(p.id).choice : null };
  }
  function broadcast() {
    const s = JSON.stringify(publicState());
    for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(s);
    for (const p of players.values()) { const me = personal(p); for (const ws of p.sockets) send(ws, me); }
    for (const h of hosts) send(h, { type: 'lobby', names: lobbyNames() });
  }
  // throttle lobby/answer-count updates when many people join at once
  let pending = null;
  const soon = () => { if (!pending) pending = setTimeout(() => { pending = null; broadcast(); }, 250); };

  function startQuestion(i) {
    clearTimeout(st.timer);
    st.qi = i; st.phase = 'question'; st.answers = new Map();
    st.startAt = Date.now() + 1500;           // 1.5 s to read the options before the clock starts counting points
    st.endsAt = st.startAt + SECONDS * 1000;
    st.timer = setTimeout(reveal, st.endsAt - Date.now() + 300);
    broadcast();
  }
  function reveal() {
    if (st.phase !== 'question') return;
    clearTimeout(st.timer);
    const q = QUIZ.questions[st.qi];
    for (const p of players.values()) {
      const a = st.answers.get(p.id);
      if (!a) { p.last = { q: st.qi, correct: false, points: 0, choice: null }; p.streak = 0; continue; }
      const ok = a.choice === q.correct;
      const frac = Math.min(1, Math.max(0, (a.at - st.startAt) / (SECONDS * 1000)));
      const points = ok ? Math.round(MAX_POINTS * (1 - frac / 2)) : 0;   // 1000 instantly, 500 at the buzzer
      p.score += points; p.streak = ok ? (p.streak || 0) + 1 : 0;
      p.last = { q: st.qi, correct: ok, points, choice: a.choice, streak: p.streak };
    }
    st.phase = 'reveal';
    broadcast();
  }
  function next() {
    if (st.phase === 'lobby' || st.phase === 'reveal') {
      if (st.qi + 1 < QUIZ.questions.length) startQuestion(st.qi + 1);
      else { st.phase = 'final'; broadcast(); }
    } else if (st.phase === 'question') reveal();
  }
  function reset(keepPlayers) {
    clearTimeout(st.timer);
    Object.assign(st, { phase: 'lobby', qi: -1, startAt: 0, endsAt: 0, answers: new Map() });
    if (!keepPlayers) { for (const p of players.values()) for (const ws of p.sockets) send(ws, { type: 'kicked' }); players.clear(); }
    else for (const p of players.values()) { p.score = 0; p.last = null; p.streak = 0; }
    broadcast();
  }

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/qws') return;   // other upgrades are handled by the captions hub
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, url));
  });

  wss.on('connection', (ws, req, url) => {
    ws.alive = true; ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    const isHost = url.searchParams.get('role') === 'host';
    if (isHost) {
      if (operatorKey && url.searchParams.get('key') !== operatorKey) { send(ws, { type: 'error', error: 'bad_key' }); return ws.close(4001); }
      hosts.add(ws); ws.on('close', () => hosts.delete(ws));
    }
    let me = null;
    send(ws, publicState());
    if (isHost) send(ws, { type: 'lobby', names: lobbyNames() });
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (isHost) {
        if (m.type === 'next') next();
        else if (m.type === 'reveal') reveal();
        else if (m.type === 'restart') reset(true);
        else if (m.type === 'reset') reset(false);
        return;
      }
      if (m.type === 'hello' && typeof m.id === 'string' && /^[a-z0-9]{8,24}$/.test(m.id)) {
        me = players.get(m.id);
        if (me) { me.sockets.add(ws); send(ws, personal(me)); }
        else me = null;
      } else if (m.type === 'join' && typeof m.id === 'string' && /^[a-z0-9]{8,24}$/.test(m.id)) {
        const name = String(m.name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
        if (!name) return;
        if (players.size >= 2000 && !players.has(m.id)) return send(ws, { type: 'error', error: 'full' });
        me = players.get(m.id) || { id: m.id, score: 0, last: null, streak: 0, joinedAt: Date.now(), sockets: new Set() };
        me.name = name; me.sockets.add(ws); players.set(me.id, me);
        send(ws, personal(me)); soon();
      } else if (m.type === 'answer' && me && st.phase === 'question' && m.q === st.qi && Number.isInteger(m.choice) && m.choice >= 0 && m.choice < 4) {
        if (st.answers.has(me.id) || Date.now() > st.endsAt + 500) return;
        st.answers.set(me.id, { choice: m.choice, at: Math.max(Date.now(), st.startAt) });
        send(ws, personal(me));
        const active = [...players.values()].filter(p => p.name && p.sockets.size).length;
        if (st.answers.size >= active) setTimeout(reveal, 600); else soon();
      }
    });
    ws.on('close', () => { if (me) { me.sockets.delete(ws); if (st.phase === 'lobby') soon(); } });
  });
  setInterval(() => { for (const ws of wss.clients) { if (ws.alive === false) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 25000);
}
