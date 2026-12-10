// Quick probe: compare + elements + OCR on sample pairs in headless Chromium under the real CSP.
// Serve first: python3 tools/serve_netlify.py --port 8106
const { chromium } = require('playwright');
const pages = process.argv.slice(2).length ? process.argv.slice(2) : ['tl-timesheet', 'hcm-job-data', 'hcm-personal-data'];
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push(e.message));
  await page.goto('http://localhost:8106/how-it-works.html');
  const out = await page.evaluate(async (pages) => {
    const { createInspector } = await import('/js/worker-client.js');
    const { createReader, describeText } = await import('/js/ocr-client.js');
    const insp = createInspector(); await insp.ready;
    const reader = createReader(); const t0 = performance.now(); await reader.start(); const ocrLoad = performance.now() - t0;
    const load = async (u) => { const b = await (await fetch(u)).blob(); const bm = await createImageBitmap(b); const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d'); x.drawImage(bm, 0, 0); return x.getImageData(0, 0, bm.width, bm.height); };
    const res = { ocrLoad: Math.round(ocrLoad), pages: [] };
    for (const p of pages) {
      const a = await load(`/samples/${p}_before.png`), b = await load(`/samples/${p}_after.png`);
      const r = await insp.compare(a, b, [], {});
      const t1 = performance.now();
      const texts = await reader.read(r.crops);
      res.pages.push({ p, status: r.status, regions: r.regions.length, ms: r.ms, timings: r.timings, ocrMs: Math.round(performance.now() - t1),
        text: texts.map(t => ({ id: t.id, d: describeText(t), b: t.before && [t.before.text, t.before.conf, t.before.variant], a: t.after && [t.after.text, t.after.conf, t.after.variant] })),
        el: r.elements && { added: r.elements.added.map(e => e.type + '@' + e.after.x + ',' + e.after.y), removed: r.elements.removed.map(e => e.type + '@' + e.before.x + ',' + e.before.y), moved: r.elements.moved.length, resized: r.elements.resized.length, table: r.elements.table, counts: r.elements.counts, err: r.elements.error } });
    }
    return res;
  }, pages);
  for (const p of out.pages) { console.log(p.p, p.status, p.regions, "ocrMs", p.ocrMs, "el", JSON.stringify(p.el)); p.text.forEach(t => console.log("   #" + t.id, JSON.stringify(t.b), "->", JSON.stringify(t.a), " ==", JSON.stringify({k:t.d.kind,g:t.d.gone,a:t.d.added}))); }
  console.log('ERRORS', errs);
  await browser.close();
})();
