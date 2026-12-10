/* ocr.worker.js: reads the text inside each changed area (owner: Iris, with Volt for the runtime).
 *
 * Course technique: text recognition with a deep network (CAI 2840 Lab 19). Tesseract's LSTM
 * recogniser, compiled to WebAssembly (tesseract.js-core 7.0.0, Apache-2.0), with the
 * tessdata_fast English model (Apache-2.0). Both files are self-hosted in vendor/tesseract/7.0.0/,
 * so nothing is fetched from another site and no image leaves the device.
 *
 * CLASSIC worker (importScripts), like inspector.worker.js. It is a separate worker so OCR never
 * blocks a comparison, and so a page that never shows a change never pays for the 8 MB download.
 *
 * page -> worker
 *   {type:'ocr', id, items:[{key, w, h, buf, clean?}]}   buf/clean = ArrayBuffers of w*h grayscale bytes
 * worker -> page
 *   {type:'ready', ms}
 *   {type:'fatal', message}
 *   {type:'ocr-result', id, texts:[{key, text, conf, ms}]}
 *   {type:'error', id, message}
 *
 * The crops come from the OpenCV worker (js/cv/pipeline.js, ErpCV.textCrops): grey, padded and
 * scaled up so a 13 px label is about 40 px tall, which is where the LSTM model reads best.
 */
'use strict';

var CORE_URL = 'vendor/tesseract/7.0.0/tesseract-core-lstm.wasm.js';
var MODEL_URL = 'vendor/tesseract/7.0.0/eng.traineddata';

var state = { api: null, mod: null, fatal: null };
var pending = [];

function post(m) { self.postMessage(m); }

function pgm(w, h, gray) {           // Leptonica reads binary PGM ("P5") from the virtual file system
  var head = 'P5\n' + w + ' ' + h + '\n255\n';
  var out = new Uint8Array(head.length + w * h);
  for (var i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out.set(gray, head.length);
  return out;
}

function clean(t) {
  return String(t || '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[ \t]+/g, ' ').split('\n').map(function (l) { return l.trim(); }).filter(Boolean).join(' / ');
}

// Read the plain crop; when that is unsure (confidence < 70) also read the cleaned crop and keep the
// more confident answer.
function read(item) {
  var t0 = performance.now();
  var a = readOne(item, item.buf);
  if (item.clean && (a.conf < 70 || !a.text)) {
    var b = readOne(item, item.clean);
    if (b.text && (b.conf > a.conf || !a.text)) { b.variant = 'cleaned'; a = b; }
  }
  a.ms = Math.round(performance.now() - t0);
  return a;
}

function readOne(item, buffer) {
  var t0 = performance.now();
  var w = item.w | 0, h = item.h | 0;
  var gray = new Uint8Array(buffer);
  if (w <= 0 || h <= 0 || gray.length !== w * h) throw new Error('crop ' + item.key + ': bad size');
  // A blank crop (the area is empty on this side) has no text; Tesseract on an empty page can leave the
  // engine in a state where the next reads come back empty, so it is never sent one.
  var lo = 255, hi = 0;
  for (var i = 0; i < gray.length; i += 3) { var v = gray[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  if (hi - lo < 40) return { key: item.key, text: '', conf: 100, blank: true, ms: 0 };
  state.mod.FS.writeFile('/input', pgm(w, h, gray));
  // One line of text (a label, a button, a cell) reads best as PSM 7; a taller block as PSM 6.
  state.api.SetVariable('tessedit_pageseg_mode', String(item.psm || (h <= 120 ? 7 : 6)));
  state.api.SetImageFile();
  var text = clean(state.api.GetUTF8Text());
  var conf = state.api.MeanTextConf();
  state.api.Clear();
  if (!text && conf === 0) restartEngine();     // defensive: a fresh engine for the next crop
  try { state.mod.FS.unlink('/input'); } catch (_) { /* already gone */ }
  return { key: item.key, text: text, conf: conf, ms: Math.round(performance.now() - t0) };
}

function restartEngine() {
  try { state.api.End(); state.mod.destroy(state.api); } catch (_) { /* best effort */ }
  var api = new state.mod.TessBaseAPI();
  api.Init(null, 'eng');
  state.api = api;
}

function handle(m) {
  if (!m || m.type !== 'ocr') return;
  if (state.fatal) { post({ type: 'error', id: m.id, message: 'OCR failed to load: ' + state.fatal }); return; }
  if (!state.api) { pending.push(m); return; }
  try {
    var texts = (m.items || []).map(function (it) {
      try { return read(it); } catch (e) { return { key: it.key, text: '', conf: 0, error: String(e && e.message || e) }; }
    });
    post({ type: 'ocr-result', id: m.id, texts: texts });
  } catch (e) {
    post({ type: 'error', id: m.id, message: String(e && e.message || e) });
  }
}

self.onmessage = function (e) { handle(e.data); };

(function load() {
  var t0 = performance.now();
  try { importScripts(CORE_URL); } catch (e) {
    state.fatal = 'could not load ' + CORE_URL; post({ type: 'fatal', message: state.fatal }); return;
  }
  Promise.all([
    self.TesseractCore({ print: function () {}, printErr: function () {} }),
    fetch(MODEL_URL).then(function (r) { if (!r.ok) throw new Error(MODEL_URL + ': HTTP ' + r.status); return r.arrayBuffer(); })
  ]).then(function (res) {
    var mod = res[0];
    mod.FS.writeFile('eng.traineddata', new Uint8Array(res[1]));
    var api = new mod.TessBaseAPI();
    if (api.Init(null, 'eng') !== 0) throw new Error('Tesseract could not start with the English model');
    state.mod = mod; state.api = api;
    post({ type: 'ready', ms: Math.round(performance.now() - t0) });
    pending.splice(0).forEach(handle);
  }).catch(function (e) {
    state.fatal = String(e && e.message || e);
    post({ type: 'fatal', message: state.fatal });
    pending.splice(0).forEach(handle);
  });
})();
