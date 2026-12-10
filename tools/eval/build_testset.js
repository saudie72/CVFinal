// tools/eval/build_testset.js: build the held-out evaluation set (Quinn, with Mason's demo pages).
//
//   python3 tools/serve_netlify.py --port 8106 &   node tools/eval/build_testset.js
//
// Writes eval/pairs/<id>_before.png, <id>_after.png and eval/pairs/truth.json.
// None of these pairs were used to tune the pipeline (that was samples/ and tools/cv-test/fixtures).
// Each pair starts from one of 5 Demo ERP pages (demo-erp/<page>/before.html), captured to the capture
// standard (1366x900 viewport, device scale 1, full page, PNG). The After is the same page with ONE
// scripted change applied in the browser, so the right answer is known exactly:
//   status     PASS or FAIL
//   boxes      where the change is (the changed elements' rectangles, before and after)
//   text       the words before and after (for text changes; checks OCR)
//   element    {type: field|button, change: removed|added|moved} (checks the element inventory)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'eval', 'pairs');
const BASE = 'http://localhost:8106/demo-erp/';
const PAGES = ['tl-timesheet', 'hcm-job-data', 'hcm-personal-data', 'fscm-voucher', 'fscm-po'];

// Each mutation runs inside the page and returns truth info. `k` picks a different element per page.
const MUTATIONS = [
  { id: 'identical', title: 'Same page captured twice', expect: 'PASS', fn: () => ({}) },
  { id: 'scrolled', title: 'Page scrolled 5 px (alignment)', expect: 'PASS',
    fn: () => { document.body.style.paddingTop = '5px'; return {}; } },
  { id: 'rename-label', title: 'A field label renamed', expect: 'FAIL',
    fn: (k) => { const l = [...document.querySelectorAll('.fgrid label')].filter((x) => x.textContent.trim())[k % 3 + 1]; const r0 = l.getBoundingClientRect(); const old = l.textContent; l.textContent = old + ' Code'; return { boxes: [r0, l.getBoundingClientRect()], text: { before: old, after: old + ' Code' } }; } },
  { id: 'value-change', title: 'A field value changed', expect: 'FAIL',
    fn: (k) => { const v = [...document.querySelectorAll('.fgrid .val')].filter((x) => /\d/.test(x.textContent))[k % 2]; const old = v.textContent; const neu = old.replace(/\d/, (d) => String((+d + 3) % 10)); v.textContent = neu; return { boxes: [v.getBoundingClientRect()], text: { before: old, after: neu } }; } },
  { id: 'remove-field', title: 'A field and its label removed', expect: 'FAIL',
    fn: (k) => { const vals = [...document.querySelectorAll('.fgrid .val:not(.ro)')]; const v = vals[vals.length - 1 - (k % 2)]; const l = v.previousElementSibling; const b = [l.getBoundingClientRect(), v.getBoundingClientRect()]; const old = l.textContent; l.style.visibility = 'hidden'; v.style.visibility = 'hidden'; return { boxes: b, text: { before: old, after: '' }, element: { type: 'field', change: 'removed' } }; } },
  { id: 'add-button', title: 'A new button added to the toolbar', expect: 'FAIL',
    fn: () => { const t = document.querySelector('.toolbar'); const b = document.createElement('button'); b.textContent = 'Print'; t.appendChild(b); return { boxes: [b.getBoundingClientRect()], text: { before: '', after: 'Print' }, element: { type: 'button', change: 'added' } }; } },
  { id: 'move-button', title: 'A toolbar button moved to the title row', expect: 'FAIL',
    fn: () => { const bs = [...document.querySelectorAll('.toolbar button')]; const b = bs[bs.length - 1]; const r0 = b.getBoundingClientRect(); const slot = document.querySelector('.titlerow .btnslot') || document.querySelector('.titlerow'); slot.appendChild(b); return { boxes: [r0, b.getBoundingClientRect()], element: { type: 'button', change: 'moved' } }; } },
  { id: 'bold-label', title: 'A label turned bold', expect: 'FAIL',
    fn: (k) => { const l = [...document.querySelectorAll('.fgrid label')].filter((x) => x.textContent.trim())[k % 3]; l.style.fontWeight = '700'; return { boxes: [l.getBoundingClientRect()] }; } },
  { id: 'faint-colour', title: 'Label colour changed very slightly (#555 to #5f5f5f)', expect: 'FAIL', hard: true,
    fn: (k) => { const l = [...document.querySelectorAll('.fgrid label')].filter((x) => x.textContent.trim())[k % 3 + 2]; l.style.color = '#5f5f5f'; return { boxes: [l.getBoundingClientRect()] }; } },
  { id: 'border-colour', title: 'A field border colour changed (#b5c0cc to #8fa0b3)', expect: 'FAIL', hard: true,
    fn: (k) => { const v = [...document.querySelectorAll('.fgrid .val:not(.ro)')][k % 3]; v.style.borderColor = '#8fa0b3'; return { boxes: [v.getBoundingClientRect()] }; } },
];


(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const truth = [];
  for (const [pi, p] of PAGES.entries()) {
    for (const m of MUTATIONS) {
      const id = `${p}__${m.id}`;
      await page.goto(BASE + p + '/before.html');
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(OUT, id + '_before.png'), fullPage: true });
      // DOMRects do not survive serialisation: turn them into page-pixel {x, y, width, height} in the page.
      const info = await page.evaluate(`(() => { const r = (${m.fn.toString()})(${pi}) || {};
        r.boxes = (r.boxes || []).map((b) => ({ x: b.x + scrollX, y: b.y + scrollY, width: b.width, height: b.height })); return r; })()`);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.screenshot({ path: path.join(OUT, id + '_after.png'), fullPage: true });
      const boxes = (info.boxes || []).map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }));
      truth.push({ id, page: p, mutation: m.id, title: m.title, expect: m.expect, hard: !!m.hard, boxes, text: info.text || null, element: info.element || null });
      process.stdout.write('.');
    }
  }
  fs.writeFileSync(path.join(OUT, 'truth.json'), JSON.stringify(truth, null, 1));
  console.log(`\n${truth.length} pairs -> ${path.relative(ROOT, OUT)}`);
  await browser.close();
})();
