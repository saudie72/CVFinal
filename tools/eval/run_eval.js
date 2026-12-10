// tools/eval/run_eval.js: score the inspector on the held-out evaluation set (Quinn).
//
//   python3 tools/serve_netlify.py --port 8106 &
//   node tools/eval/run_eval.js
//
// Runs the real app code (js/worker-client.js -> inspector.worker.js, js/ocr-client.js -> ocr.worker.js,
// js/recording.js) in headless Chromium under the site's real CSP, on:
//   eval/pairs       50 screenshot pairs (5 Demo ERP pages x 10 scripted changes), default settings
//   eval/photos      16 simulated phone photos (10 photo-vs-PNG, 6 photo-vs-photo), photo settings
//   eval/recordings  3 recording comparisons
// Writes eval/results.json, eval/failures/*.png (Before | After with the inspector's boxes, for every
// case it got wrong) and the "How well it works" section of how-it-works.html (between the EVAL markers).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const URL = 'http://localhost:8106/how-it-works.html';

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL);

  const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);   // pairs | photos | recordings (quick look; writes nothing)
  const res = await page.evaluate(async (ONLY) => {
    const { createInspector } = await import('/js/worker-client.js');
    const { createReader, describeText } = await import('/js/ocr-client.js');
    const { PHOTO_SETTINGS } = await import('/js/photo-ui.js');
    const R = await import('/js/recording.js');
    const insp = createInspector({ jobTimeoutMs: 60000 });
    await insp.ready;
    const reader = createReader(); await reader.start();

    const load = async (u) => {
      const bm = await createImageBitmap(await (await fetch(u)).blob());
      const c = new OffscreenCanvas(bm.width, bm.height), x = c.getContext('2d');
      x.drawImage(bm, 0, 0); return x.getImageData(0, 0, bm.width, bm.height);
    };
    const hit = (r, b, pad = 4) => r.x < b.x + b.w + pad && r.x + r.width > b.x - pad && r.y < b.y + b.h + pad && r.y + r.height > b.y - pad;
    const words = (s) => String(s || '').split(/\s+/).map((w) => w.replace(/[^A-Za-z0-9.,]/g, '').toLowerCase()).filter(Boolean);
    const DEFAULT = { T: 25, minArea: 64, kernel: 5, thresholdPct: 0.1 };

    // Picture of a case for the failure gallery: Before | After with the inspector's boxes, scaled to 1200 px.
    const gallery = async (before, boxes) => {
      const W = before.width + boxes.width + 20, H = Math.max(before.height, boxes.height);
      const c = new OffscreenCanvas(W, H), x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
      x.putImageData(before, 0, 0);
      x.putImageData(new ImageData(new Uint8ClampedArray(boxes.data), boxes.width, boxes.height), before.width + 20, 0);
      const k = 1200 / W, s = new OffscreenCanvas(1200, Math.round(H * k));
      s.getContext('2d').drawImage(c, 0, 0, s.width, s.height);
      const b = new Uint8Array(await (await s.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let str = ''; for (let i = 0; i < b.length; i += 0x8000) str += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      return btoa(str);
    };

    // ---------------- 1. screenshot pairs ----------------
    const truth = await (await fetch('/eval/pairs/truth.json')).json();
    const pairs = [];
    for (const t of (ONLY && ONLY !== 'pairs' ? [] : truth)) {
      const A = await load(`/eval/pairs/${t.id}_before.png`), B = await load(`/eval/pairs/${t.id}_after.png`);
      const keepA = new ImageData(new Uint8ClampedArray(A.data), A.width, A.height);
      const r = await insp.compare(A, B, [], DEFAULT);
      const row = { id: t.id, page: t.page, mutation: t.mutation, title: t.title, hard: t.hard, expect: t.expect, got: r.status, regions: r.regions.length, ms: r.ms };
      row.statusOk = row.expect === row.got;
      if (t.expect === 'FAIL' && t.boxes.length) {
        row.found = t.boxes.every((b) => r.regions.some((g) => hit(g, b)));
        row.extraRegions = r.regions.filter((g) => !t.boxes.some((b) => hit(g, b, 8))).length;
      }
      // OCR: the expected words, read inside the changes that touch the planted change
      if (t.text) {
        const texts = await reader.read(r.crops || []);
        const near = texts.filter((x) => { const g = r.regions[x.id - 1]; return g && t.boxes.some((b) => hit(g, b, 8)); });
        const before = near.map((x) => (x.before ? x.before.text : '')).join(' '), after = near.map((x) => (x.after ? x.after.text : '')).join(' ');
        const wb = words(t.text.before), wa = words(t.text.after);
        const gone = wb.filter((w) => !wa.includes(w)), added = wa.filter((w) => !wb.includes(w));
        const wB = words(before), wA = words(after);
        row.ocr = { expectGone: gone, expectAdded: added, readBefore: before.slice(0, 120), readAfter: after.slice(0, 120),
          ok: gone.every((w) => wB.includes(w)) && added.every((w) => wA.includes(w)) && (gone.length + added.length > 0) };
        row.ocr.describe = near.map((x) => describeText(x).kind);
      }
      // element inventory
      if (r.elements && !r.elements.error) {
        const e = r.elements;
        row.elementChanges = e.added.length + e.removed.length + e.moved.length + e.resized.length;
        if (t.element) {
          const list = { removed: e.removed, added: e.added, moved: e.moved }[t.element.change] || [];
          const box = t.element.change === 'added' ? t.boxes[0] : t.boxes[t.element.change === 'moved' ? 0 : 1] || t.boxes[0];
          row.elementOk = list.some((x) => x.type === t.element.type && (() => { const q = x.before || x.after; return hit({ x: q.x, y: q.y, width: q.w, height: q.h }, box, 6); })());
        }
      }
      if (!row.statusOk || row.found === false) row.picture = await gallery(keepA, r.images.boxes);
      pairs.push(row);
    }

    // ---------------- 2. phone photos ----------------
    const ptruth = await (await fetch('/eval/photos/truth.json')).json();
    const photos = [];
    const cornerErr = (got, want) => got.reduce((s, p, i) => s + Math.hypot(p[0] - want[i][0], p[1] - want[i][1]), 0) / 4;
    for (const t of (ONLY && ONLY !== 'photos' ? [] : ptruth)) {
      const after = await load(`/eval/photos/${t.id}_after.jpg`);
      const pngBefore = await load(`/eval/pairs/${t.pair}_before.png`);
      const target = { w: pngBefore.width, h: pngBefore.height };
      const da = await insp.rectify(after, { detectOnly: true });
      const row = { id: t.id, pair: t.pair, mode: t.mode, expect: t.expect, method: da.screen.method };
      const diag = Math.hypot(after.width, after.height);
      row.cornerErrPx = +cornerErr(da.corners, t.afterCorners).toFixed(1);
      row.cornerErrPct = +(100 * row.cornerErrPx / diag).toFixed(2);
      const ra = await insp.rectify(after, { corners: da.corners, target });
      let before = pngBefore;
      if (t.mode === 'both-photos') {
        const bp = await load(`/eval/photos/${t.id}_before.jpg`);
        const db = await insp.rectify(bp, { detectOnly: true });
        row.cornerErrPxBefore = +cornerErr(db.corners, t.beforeCorners).toFixed(1);
        const rb = await insp.rectify(bp, { corners: db.corners, target });
        before = new ImageData(new Uint8ClampedArray(rb.image.data), rb.image.width, rb.image.height);
      }
      const keepB = new ImageData(new Uint8ClampedArray(before.data), before.width, before.height);
      const imgA = new ImageData(new Uint8ClampedArray(ra.image.data), ra.image.width, ra.image.height);
      if (ONLY) { const c = new OffscreenCanvas(imgA.width, imgA.height); c.getContext('2d').putImageData(imgA, 0, 0); const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()); let str = ''; for (let i = 0; i < b.length; i += 0x8000) str += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); row.rectified = btoa(str); }
      const r = await insp.compare(before, imgA, [], { ...DEFAULT, ...PHOTO_SETTINGS, crops: false });
      row.got = r.status; row.regions = r.regions.length; row.statusOk = row.got === row.expect;
      if (t.expect === 'FAIL') row.found = t.boxes.every((b) => r.regions.some((g) => hit(g, b, 10)));
      if (!row.statusOk || row.found === false || ONLY) row.picture = await gallery(keepB, r.images.boxes);
      row.boxes = r.regions.map((g) => `${g.width}x${g.height}@${g.x},${g.y}`).join(' ');
      photos.push(row);
    }

    // ---------------- 3. recordings ----------------
    const rtruth = await (await fetch('/eval/recordings/truth.json')).json();
    const recs = [];
    const blob = async (u) => (await fetch('/eval/recordings/' + u)).blob();
    for (const t of (ONLY && ONLY !== 'recordings' ? [] : rtruth)) {
      const t0 = performance.now();
      const r = await R.compareRecordings(insp, await blob(t.before), await blob(t.after));
      recs.push({ id: t.id, expect: t.firstDiff, got: r.firstDiff, ok: t.firstDiff === r.firstDiff, stepsBefore: r.A.steps.length, stepsAfter: r.B.steps.length, seconds: +((performance.now() - t0) / 1000).toFixed(1) });
    }
    return { pairs, photos, recs };
  }, ONLY);
  if (ONLY) {
    const strip = (r) => { const { picture, rectified, ...rest } = r; if (picture) fs.writeFileSync(`/tmp/eval_${r.id}.png`, Buffer.from(picture, 'base64')); if (rectified) fs.writeFileSync(`/tmp/rect_${r.id}.png`, Buffer.from(rectified, 'base64')); return rest; };
    [...res.pairs, ...res.photos].map(strip).forEach((r) => console.log(JSON.stringify(r)));
    res.recs.forEach((r) => console.log(JSON.stringify(r)));
    console.log('console errors:', errors); await browser.close(); return;
  }

  // ---------------- summary ----------------
  const P = res.pairs, F = res.photos;
  const cm = (rows) => { const m = { PASS: { PASS: 0, FAIL: 0 }, FAIL: { PASS: 0, FAIL: 0 } }; rows.forEach((r) => { m[r.expect][r.got]++; }); return m; };
  const pct = (a, b) => (b ? Math.round(1000 * a / b) / 10 : null);
  const failRows = P.filter((r) => r.expect === 'FAIL');
  const ocrRows = P.filter((r) => r.ocr);
  const elRows = P.filter((r) => r.elementOk !== undefined);
  const quiet = P.filter((r) => r.expect === 'PASS');
  const summary = {
    date: new Date().toISOString().slice(0, 10),
    pairs: {
      n: P.length, accuracy: pct(P.filter((r) => r.statusOk).length, P.length), confusion: cm(P),
      easy: { n: P.filter((r) => !r.hard).length, accuracy: pct(P.filter((r) => !r.hard && r.statusOk).length, P.filter((r) => !r.hard).length) },
      hard: { n: P.filter((r) => r.hard).length, accuracy: pct(P.filter((r) => r.hard && r.statusOk).length, P.filter((r) => r.hard).length) },
      located: { n: failRows.length, found: failRows.filter((r) => r.found).length, rate: pct(failRows.filter((r) => r.found).length, failRows.length) },
      extraRegionsPerPair: +(failRows.reduce((s, r) => s + (r.extraRegions || 0), 0) / failRows.length).toFixed(2),
      byMutation: Object.fromEntries([...new Set(P.map((r) => r.mutation))].map((m) => { const rs = P.filter((r) => r.mutation === m); return [m, { title: rs[0].title, n: rs.length, correct: rs.filter((r) => r.statusOk).length }]; })),
      medianMs: [...P.map((r) => r.ms)].sort((a, b) => a - b)[P.length >> 1],
    },
    ocr: { n: ocrRows.length, ok: ocrRows.filter((r) => r.ocr.ok).length, rate: pct(ocrRows.filter((r) => r.ocr.ok).length, ocrRows.length),
      byMutation: Object.fromEntries([...new Set(ocrRows.map((r) => r.mutation))].map((m) => { const rs = ocrRows.filter((r) => r.mutation === m); return [m, { n: rs.length, ok: rs.filter((r) => r.ocr.ok).length }]; })) },
    elements: { n: elRows.length, ok: elRows.filter((r) => r.elementOk).length, rate: pct(elRows.filter((r) => r.elementOk).length, elRows.length),
      falseOnUnchanged: quiet.filter((r) => r.elementChanges > 0).length, unchangedPairs: quiet.length },
    photos: { n: F.length, accuracy: pct(F.filter((r) => r.statusOk).length, F.length), confusion: cm(F),
      cornerErrPxMedian: [...F.map((r) => r.cornerErrPx)].sort((a, b) => a - b)[F.length >> 1],
      within1pct: F.filter((r) => r.cornerErrPct <= 1).length,
      byMode: Object.fromEntries(['after-photo', 'both-photos'].map((m) => { const rs = F.filter((r) => r.mode === m); return [m, { n: rs.length, correct: rs.filter((r) => r.statusOk).length }]; })) },
    recordings: { n: res.recs.length, ok: res.recs.filter((r) => r.ok).length },
    consoleErrors: errors,
  };

  // failure pictures
  const FD = path.join(ROOT, 'eval', 'failures');
  fs.rmSync(FD, { recursive: true, force: true }); fs.mkdirSync(FD, { recursive: true });
  for (const r of [...P, ...F]) if (r.picture) { fs.writeFileSync(path.join(FD, r.id + '.png'), Buffer.from(r.picture, 'base64')); r.picture = `eval/failures/${r.id}.png`; }
  fs.writeFileSync(path.join(ROOT, 'eval', 'results.json'), JSON.stringify({ summary, pairs: P, photos: F, recordings: res.recs }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
  require('./render_section.js').render(ROOT);
  await browser.close();
})();
