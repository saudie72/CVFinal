// js/recordings-page.js: the Compare recordings page (Juno). ES module.
import { createInspector } from './worker-client.js';
import { compareRecordings } from './recording.js';

const $ = (id) => document.getElementById(id);
const files = { before: null, after: null };
let insp = null, busy = false, last = null;

function pill(state, text) { const p = $('status-pill'); p.dataset.state = state; $('status-text').textContent = text; }
function sync() { $('rec-compare').disabled = busy || !files.before || !files.after; $('rec-load-example').disabled = busy; }
const fmt = (t) => `${t.toFixed(1)} s`;

function toCanvas(canvas, img, maxW) {
  const k = Math.min(1, maxW / img.width);
  canvas.width = Math.round(img.width * k); canvas.height = Math.round(img.height * k);
  const tmp = document.createElement('canvas'); tmp.width = img.width; tmp.height = img.height;
  const d = img.data instanceof Uint8ClampedArray ? img.data : new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length);
  tmp.getContext('2d').putImageData(new ImageData(d, img.width, img.height), 0, 0);
  canvas.getContext('2d').drawImage(tmp, 0, 0, canvas.width, canvas.height);
}

function pick(side, file) {
  files[side] = file;
  $(`rec-${side}-name`).textContent = file ? `Chosen: ${file.name || side + ' recording'}` : 'Choose a video file.';
  sync();
}

async function run() {
  if (busy || !files.before || !files.after) return;
  busy = true; sync();
  $('rec-error').hidden = true; $('rec-result').hidden = true;
  try {
    await insp.ready;
    pill('working', 'Working…');
    const t0 = performance.now();
    last = await compareRecordings(insp, files.before, files.after, { onProgress: (s) => { $('rec-progress').textContent = s; } });
    $('rec-progress').textContent = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${last.A.frames} + ${last.B.frames} frames read, ${last.A.steps.length} and ${last.B.steps.length} steps found.`;
    render(last);
  } catch (e) {
    $('rec-error').textContent = String(e && e.message || e); $('rec-error').hidden = false;
    $('rec-progress').textContent = '';
  } finally {
    busy = false; sync(); pill('ready', 'Ready');
  }
}

function render(r) {
  const n = r.pairs.length, fails = r.pairs.filter((p) => p.status !== 'PASS').length;
  const sum = $('rec-summary');
  sum.textContent = r.firstDiff == null
    ? `PASS: all ${n} steps look the same in both recordings.`
    : `FAIL: the recordings first differ at step ${r.firstDiff} of ${n} (${fails} ${fails === 1 ? 'step differs' : 'steps differ'}).`;
  sum.dataset.state = r.firstDiff == null ? 'pass' : 'fail';
  const tpl = $('tpl-rec-step');
  const items = r.pairs.map((p, k) => {
    const li = tpl.content.firstElementChild.cloneNode(true);
    const a = p.a != null ? r.A.steps[p.a] : null, b = p.b != null ? r.B.steps[p.b] : null;
    li.dataset.status = p.status;
    if (k + 1 === r.firstDiff) li.dataset.first = 'true';
    li.querySelector('.rec-step-title').textContent = `Step ${k + 1}`;
    const word = { PASS: 'Looks the same', FAIL: `${p.result.regions.length} ${p.result.regions.length === 1 ? 'change' : 'changes'}`, MISSING: 'Missing from the After recording', EXTRA: 'Only in the After recording' }[p.status];
    li.querySelector('.rec-step-status').textContent = `${p.status === 'PASS' ? 'PASS' : 'FAIL'} · ${word}${k + 1 === r.firstDiff ? ' · first difference' : ''}`;
    li.querySelector('.rec-step-time').textContent = `Before ${a ? `${fmt(a.t0)}–${fmt(a.t1)}` : '—'} · After ${b ? `${fmt(b.t0)}–${fmt(b.t1)}` : '—'}`;
    const cb = li.querySelector('.rec-thumb-before'), ca = li.querySelector('.rec-thumb-after');
    if (a) toCanvas(cb, a.image, 320); else cb.hidden = true;
    if (b) toCanvas(ca, b.image, 320); else ca.hidden = true;
    cb.setAttribute('aria-label', `Step ${k + 1}, Before frame`); ca.setAttribute('aria-label', `Step ${k + 1}, After frame`);
    const show = li.querySelector('.rec-show');
    if (!p.result || !p.result.images) show.hidden = true;
    show.addEventListener('click', () => {
      toCanvas($('rec-detail-canvas'), p.result.images.boxes, 1366);
      $('h-rec-detail').textContent = `Step ${k + 1}: ${word}`;
      $('rec-detail-canvas').setAttribute('aria-label', `Step ${k + 1} After frame with ${p.result.regions.length} changes outlined`);
      $('rec-detail').hidden = false; $('rec-detail').scrollIntoView({ block: 'start' });
    });
    li.querySelector('.rec-save').hidden = !(a && b);
    li.querySelector('.rec-save').addEventListener('click', () => { [['before', a], ['after', b]].forEach(([side, s]) => save(s.image, `step${k + 1}_${side}.png`)); });
    return li;
  });
  $('rec-steps').replaceChildren(...items);
  $('rec-detail').hidden = true;
  $('rec-result').hidden = false;
  sum.focus();
}

function save(img, name) {
  const c = document.createElement('canvas'); toCanvas(c, img, img.width);
  c.toBlob((bl) => { const a = document.createElement('a'); a.href = URL.createObjectURL(bl); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }, 'image/png');
}

async function loadExample() {
  const id = $('rec-example').value;
  const truth = await (await fetch('eval/recordings/truth.json')).json();
  const t = truth.find((x) => x.id === id);
  // fetched to Blobs: a blob: URL can always be seeked frame by frame
  const blob = async (u) => { const r = await fetch('eval/recordings/' + u); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.blob(); };
  pick('before', new File([await blob(t.before)], t.before, { type: 'video/webm' }));
  pick('after', new File([await blob(t.after)], t.after, { type: 'video/webm' }));
  await run();
}

function init() {
  insp = createInspector({ onStatus: (s) => { if (!busy) pill(s.state === 'ready' ? 'ready' : s.state === 'error' ? 'error' : 'loading', s.state === 'ready' ? 'Ready' : s.label || ''); } });
  $('rec-before').addEventListener('change', (e) => pick('before', e.target.files[0] || null));
  $('rec-after').addEventListener('change', (e) => pick('after', e.target.files[0] || null));
  $('rec-compare').addEventListener('click', run);
  $('rec-load-example').addEventListener('click', () => loadExample().catch((e) => { $('rec-error').textContent = String(e.message || e); $('rec-error').hidden = false; }));
  for (const side of ['before', 'after']) {
    const drop = $(`rec-${side}`).closest('.drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); });
    drop.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) pick(side, f); });
  }
  sync();
}
init();
