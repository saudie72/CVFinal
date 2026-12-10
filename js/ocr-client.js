// js/ocr-client.js: main-thread client for ocr.worker.js (Iris/Volt). ES module.
//
//   import { createReader } from './ocr-client.js';
//   const reader = createReader();          // starts the worker (and its 8 MB download) at once
//   const texts = await reader.read(crops); // crops from result.crops; resolves [{id, before, after}]
//
// The reader is started a few seconds after OpenCV is ready (js/app.js), so its files are cached by the
// time the first change is shown and the Network tab is quiet afterwards. Jobs run one at a time.
const URL_ = new URL('../ocr.worker.js', import.meta.url);

export function createReader({ onStatus = () => {} } = {}) {
  let worker = null, ready = null, fatal = null, nextId = 1;
  const waiting = new Map();
  let chain = Promise.resolve();

  function start() {
    if (worker) return ready;
    worker = new Worker(URL_);
    onStatus({ state: 'loading' });
    ready = new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === 'ready') { onStatus({ state: 'ready', ms: m.ms }); resolve(m); }
        else if (m.type === 'fatal') { fatal = m.message; onStatus({ state: 'error', message: m.message }); reject(new Error(m.message)); waiting.forEach((w) => w.reject(new Error(m.message))); waiting.clear(); }
        else if (m.type === 'ocr-result' || m.type === 'error') {
          const w = waiting.get(m.id); if (!w) return; waiting.delete(m.id);
          if (m.type === 'error') w.reject(new Error(m.message)); else w.resolve(m.texts);
        }
      };
      worker.onerror = (ev) => { ev.preventDefault?.(); fatal = ev.message || 'OCR worker failed'; reject(new Error(fatal)); };
    });
    ready.catch(() => {});
    return ready;
  }

  function send(items) {
    if (fatal) return Promise.reject(new Error(fatal));
    start();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      worker.postMessage({ type: 'ocr', id, items });
    });
  }

  // crops: [{id, before:{w,h,data}, after:{w,h,data}} | {id, skipped}]
  function read(crops) {
    const items = [];
    (crops || []).forEach((c) => {
      if (!c || c.skipped) return;
      for (const side of ['before', 'after']) {
        const g = c[side]; if (!g) continue;
        const buf = g.data.slice().buffer, clean = g.clean ? g.clean.slice().buffer : null;
        items.push({ key: `${c.id}:${side}`, w: g.w, h: g.h, buf, clean });
      }
    });
    const job = chain.then(() => (items.length ? send(items) : [])).then((texts) => {
      const by = new Map();
      texts.forEach((t) => { const [id, side] = t.key.split(':'); const o = by.get(id) || { id: Number(id) }; o[side] = t; by.set(id, o); });
      return [...by.values()];
    });
    chain = job.catch(() => {});
    return job;
  }

  return { start, read, get failed() { return fatal; } };
}

// Plain-words summary of what the text did inside one change.
// kind: none | same (the words did not change: colour, font or position did) | added | removed | changed.
// For 'changed', gone/added are the words that differ (multiset difference), so a long block that only
// lost "Reported Hours" says just that.
const words = (s) => String(s || '').replace(/[|\[\]{}()_—~=*;\\]/g, ' ').split(/[\s/]+/)
  .map((w) => w.replace(/^[^A-Za-z0-9$]+|[^A-Za-z0-9%]+$/g, '')).filter((w) => w.length >= 3 || /^[A-Z]{2}$/.test(w) || /\d/.test(w));
const key = (w) => w.toLowerCase();
export function describeText(t) {
  const b = (t.before && t.before.conf >= 30) ? t.before.text : '';
  const a = (t.after && t.after.conf >= 30) ? t.after.text : '';
  if (!b && !a) return { kind: 'none' };
  if (b && !words(a).length) return words(b).length ? { kind: 'removed', before: b, words: words(b).join(' ') } : { kind: 'none' };
  if (!words(b).length && a) return words(a).length ? { kind: 'added', after: a, words: words(a).join(' ') } : { kind: 'none' };
  const wb = words(b), wa = words(a);
  const left = new Map(); wa.forEach((w) => left.set(key(w), (left.get(key(w)) || 0) + 1));
  const gone = [];
  wb.forEach((w) => { const n = left.get(key(w)) || 0; if (n > 0) left.set(key(w), n - 1); else gone.push(w); });
  const right = new Map(); wb.forEach((w) => right.set(key(w), (right.get(key(w)) || 0) + 1));
  const added = [];
  wa.forEach((w) => { const n = right.get(key(w)) || 0; if (n > 0) right.set(key(w), n - 1); else added.push(w); });
  if (!gone.length && !added.length) return { kind: 'same', text: a };
  const tidy = (t) => t.replace(/\s*[|\[\]{}]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return { kind: 'changed', before: tidy(b), after: tidy(a), gone, added, short: b.length <= 40 && a.length <= 40 };
}
