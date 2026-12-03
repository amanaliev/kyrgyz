// The translator's living glossary.
// Master copy lives on the Render disk (DATA/glossary/<profile>.txt): it survives restarts and redeploys,
// is edited from the operator panel and grows after every event. The *.txt files in the repo are only the first seed.
// Every save keeps the previous version in DATA/glossary/history, so nothing is ever lost.
import fs from 'node:fs';
import path from 'node:path';

const MAX = 60000;          // characters per glossary
const KEEP_HISTORY = 60;    // versions per glossary

export default function makeGlossary({ DATA, dir, seeds, ev = () => {} }) {
  const DIR = path.join(DATA, 'glossary');
  const HIST = path.join(DIR, 'history');
  try { fs.mkdirSync(HIST, { recursive: true }); } catch (e) { console.error('glossary dir', e.message); }
  const file = key => path.join(DIR, key + '.txt');
  const meta = {};      // key -> { savedAt, by }
  const cache = {};     // key -> raw text
  const META_FILE = path.join(DIR, 'meta.json');
  try { Object.assign(meta, JSON.parse(fs.readFileSync(META_FILE, 'utf8'))); } catch {}
  const writeMeta = () => fs.writeFile(META_FILE, JSON.stringify(meta, null, 1), () => {});

  function seedText(key) {
    return (seeds[key] || []).map(f => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } }).filter(Boolean).join('\n\n');
  }
  function raw(key) {
    if (cache[key] !== undefined) return cache[key];
    let t = null;
    try { t = fs.readFileSync(file(key), 'utf8'); } catch {}
    if (t === null) {   // first run on this disk: copy the seed from the repo
      t = seedText(key);
      try { fs.writeFileSync(file(key), t); meta[key] = { savedAt: Date.now(), by: 'seed from repo' }; writeMeta(); ev('glossary seeded', key); } catch (e) { console.error('glossary seed', e.message); }
    }
    return (cache[key] = t);
  }
  const parse = t => t.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).join('\n');
  const lines = t => parse(t).split('\n').filter(Boolean).length;

  function save(key, text, by = 'operator') {
    text = String(text).replace(/\r/g, '').slice(0, MAX);
    const prev = raw(key);
    if (prev === text) return info(key);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try { fs.writeFileSync(path.join(HIST, `${key}--${stamp}.txt`), prev); } catch (e) { console.error('glossary history', e.message); }
    fs.writeFileSync(file(key) + '.tmp', text); fs.renameSync(file(key) + '.tmp', file(key));   // atomic on the same disk
    cache[key] = text; meta[key] = { savedAt: Date.now(), by }; writeMeta();
    ev('glossary saved', key, lines(text) + ' lines', by);
    prune(key);
    return info(key);
  }
  function prune(key) {
    try {
      const fsx = fs.readdirSync(HIST).filter(f => f.startsWith(key + '--')).sort();
      for (const f of fsx.slice(0, Math.max(0, fsx.length - KEEP_HISTORY))) fs.unlinkSync(path.join(HIST, f));
    } catch {}
  }
  function history(key) {
    try {
      return fs.readdirSync(HIST).filter(f => f.startsWith(key + '--')).sort().reverse().slice(0, 30).map(f => {
        const t = fs.readFileSync(path.join(HIST, f), 'utf8');
        return { id: f, at: f.slice(key.length + 2, -4), lines: lines(t) };
      });
    } catch { return []; }
  }
  function restore(key, id) {
    if (!/^[\w-]+--[\w-]+\.txt$/.test(id) || !id.startsWith(key + '--')) throw new Error('bad version');
    return save(key, fs.readFileSync(path.join(HIST, id), 'utf8'), 'restore ' + id);
  }
  function append(key, newLines, by) {
    const t = raw(key).replace(/\s+$/, '');
    const have = new Set(parse(t).split('\n').map(l => l.split('=')[0].trim().toLowerCase()));
    const add = newLines.map(l => String(l).trim()).filter(l => l && !have.has(l.split('=')[0].trim().toLowerCase()));
    if (!add.length) return { ...info(key), added: 0 };
    const day = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);
    return { ...save(key, `${t}\n\n## Добавлено ${day}\n${add.join('\n')}\n`, by), added: add.length };
  }
  function info(key) { const t = raw(key); return { key, lines: lines(t), chars: t.length, savedAt: meta[key]?.savedAt || null, by: meta[key]?.by || '' }; }

  return { raw, active: key => parse(raw(key)), save, history, restore, append, info, parse };
}
