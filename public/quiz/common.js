// Shared helpers for quiz host and player
window.Q = (() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = { get(k, d) { try { return localStorage.getItem(k) ?? d } catch { return d } }, set(k, v) { try { localStorage.setItem(k, v) } catch {} } };
  const SHAPES = [
    '<svg class="shape" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 22 20H2z"/></svg>',
    '<svg class="shape" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 22 12 12 22 2 12z"/></svg>',
    '<svg class="shape" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/></svg>',
    '<svg class="shape" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>',
  ];
  let offset = 0;
  const now = () => Date.now() + offset;
  function show(id) { document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id)); }
  function connect(query, onMsg, onOpen) {
    let ws, retry = 0;
    const open = () => {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/qws' + query);
      ws.onopen = () => { retry = 0; onOpen && onOpen(); };
      ws.onmessage = e => { let m; try { m = JSON.parse(e.data) } catch { return } if (m.now) offset = m.now - Date.now(); onMsg(m); };
      ws.onclose = ev => { if (ev.code === 4001) return onMsg({ type: 'error', error: 'bad_key' }); setTimeout(open, Math.min(8000, 600 * 2 ** retry++)); };
    };
    open();
    return { send: o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); } };
  }
  const plural = (n, a, b, c) => { const m = n % 100, d = n % 10; return m > 10 && m < 20 ? c : d === 1 ? a : d > 1 && d < 5 ? b : c; };
  const fmt = n => Number(n || 0).toLocaleString('ru-RU');
  return { $, esc, store, SHAPES, now, show, connect, plural, fmt };
})();
