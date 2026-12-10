// js/extras.js: what the result screen adds on top of the pixel diff (Juno with Iris). ES module.
//
//  1. "What the text says" on each change card: Tesseract (ocr.worker.js) reads the Before and After
//     crops of the change, and the card says e.g. 'Text: "Dept ID" became "Department"'.
//  2. "What changed on the page": the field / button / table inventory from js/cv/elements.js,
//     e.g. "1 field removed · 6 buttons moved · Table: 10 → 9 columns".
// Both are extra evidence. They never change PASS/FAIL, which stays with the pixel diff.
import { createReader, describeText } from './ocr-client.js';
import { position } from './plain.js';

let reader = null;
let lastToken = 0;

/** Start the OCR worker early (after OpenCV is ready) so its files are cached before the first result. */
export function warmUpReader() {
  if (!reader) reader = createReader();
  reader.start().catch(() => {});
  return reader;
}

const q = (s) => `“${s}”`;
const list = (ws, n = 6) => ws.slice(0, n).map(q).join(', ') + (ws.length > n ? ` and ${ws.length - n} more` : '');

/** Plain sentence for one change's text. */
export function textSentence(d) {
  switch (d.kind) {
    case 'same': return { lead: 'Text:', body: `the words did not change (${q(d.text.slice(0, 60))}). The look did: colour, font, size or position.` };
    case 'added': return { lead: 'Text:', body: `new text appeared: ${q((d.words || d.after).slice(0, 80))}.` };
    case 'removed': return { lead: 'Text:', body: `this text is gone: ${q((d.words || d.before).slice(0, 80))}.` };
    case 'changed':
      if (d.short) return { lead: 'Text:', body: `${q(d.before)} became ${q(d.after)}.` };
      return { lead: 'Text:', body: [d.gone.length ? `gone ${list(d.gone)}` : '', d.added.length ? `new ${list(d.added)}` : ''].filter(Boolean).join('; ') + '.' };
    default: return { lead: 'Text:', body: 'no readable text in this area.' };
  }
}

/**
 * Read the text of every change in `crops` and fill the matching card's `.region-text`.
 * `cards` = the <li> elements in region order. Results are also stored on regions[i].text.
 */
export async function readTexts(m, crops, cards) {
  const token = ++lastToken;
  const nodes = cards.map((li) => li.querySelector('.region-text'));
  nodes.forEach((p, i) => {
    if (!p) return;
    const c = crops && crops.find((x) => x.id === i + 1);
    p.hidden = !c;
    if (!c) return;
    p.dataset.state = c.skipped ? 'skipped' : 'reading';
    p.textContent = c.skipped ? 'Text: this change is too large to read as one piece of text.' : 'Text: reading the words in this area…';
  });
  if (!crops || !crops.some((c) => !c.skipped)) return [];
  try {
    if (!reader) warmUpReader();
    const texts = await reader.read(crops);
    if (token !== lastToken) return [];             // a newer result replaced this one
    texts.forEach((t) => {
      const i = t.id - 1, p = nodes[i];
      const d = describeText(t);
      if (m.regions[i]) m.regions[i].text = { kind: d.kind, before: t.before ? t.before.text : '', after: t.after ? t.after.text : '', gone: d.gone || [], added: d.added || [] };
      if (!p) return;
      const s = textSentence(d);
      p.replaceChildren();
      const b = document.createElement('strong'); b.textContent = s.lead + ' ';
      p.append(b, s.body);
      p.dataset.state = d.kind;
    });
    return texts;
  } catch (e) {
    nodes.forEach((p) => { if (p && p.dataset.state === 'reading') { p.textContent = 'Text: could not be read on this device.'; p.dataset.state = 'error'; } });
    return [];
  }
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const typeName = (t, n) => (t === 'field' ? (n === 1 ? 'field' : 'fields') : (n === 1 ? 'button or tab' : 'buttons or tabs'));

/** Short summary lines for the element diff. */
export function elementLines(e, W, H) {
  if (!e || e.error) return { summary: e && e.error ? 'The page elements could not be counted.' : '', items: [] };
  const parts = [];
  const count = (arr, t) => arr.filter((x) => x.type === t).length;
  for (const [arr, verb] of [[e.removed, 'removed'], [e.added, 'added'], [e.moved, 'moved'], [e.resized, 'resized']]) {
    for (const t of ['field', 'button']) {
      const n = count(arr, t);
      if (n) parts.push(`${n} ${typeName(t, n)} ${verb}`);
    }
  }
  if (e.table.columnsChanged) parts.push(`table ${e.table.before.columns} → ${e.table.after.columns} columns`);
  if (e.table.rowsChanged) parts.push(`table ${e.table.before.rows} → ${e.table.after.rows} rows`);
  const items = [];
  const where = (r) => position({ x: r.x, y: r.y, width: r.w, height: r.h }, W, H);
  e.removed.forEach((x) => items.push(`${x.type === 'field' ? 'Field' : 'Button or tab'} removed, ${where(x.before)}`));
  e.added.forEach((x) => items.push(`${x.type === 'field' ? 'Field' : 'Button or tab'} added, ${where(x.after)}`));
  e.moved.forEach((x) => {
    const from = where(x.before), to = where(x.after);
    const dir = Math.abs(x.dx) >= Math.abs(x.dy) ? (x.dx > 0 ? 'right' : 'left') : (x.dy > 0 ? 'down' : 'up');
    items.push(`${x.type === 'field' ? 'Field' : 'Button or tab'} moved ${from === to ? `${dir} by ${Math.round(Math.hypot(x.dx, x.dy))} px, ${from}` : `from ${from} to ${to}`}`);
  });
  e.resized.forEach((x) => items.push(`${x.type === 'field' ? 'Field' : 'Button or tab'} changed size (${x.before.w}×${x.before.h} → ${x.after.w}×${x.after.h} px), ${where(x.before)}`));
  const c = e.counts;
  const totals = `Before: ${plural(c.before.fields, 'field', 'fields')}, ${plural(c.before.buttons, 'button or tab', 'buttons or tabs')}${e.table.before.columns ? `, a table of ${e.table.before.columns} columns` : ''}. After: ${plural(c.after.fields, 'field', 'fields')}, ${plural(c.after.buttons, 'button or tab', 'buttons or tabs')}${e.table.after.columns ? `, a table of ${e.table.after.columns} columns` : ''}.`;
  return { summary: parts.length ? parts.join(' · ') : 'No fields, buttons or table columns were added, removed or moved.', items, totals, changed: parts.length > 0 };
}

/** Fill #elements-panel from m.elements. */
export function renderElements(m) {
  const box = document.getElementById('elements-panel');
  if (!box) return;
  const e = m.elements;
  box.hidden = !e;
  if (!e) return;
  const L = elementLines(e, m.width, m.height);
  document.getElementById('elements-summary').textContent = L.summary;
  document.getElementById('elements-totals').textContent = L.totals || '';
  const ul = document.getElementById('elements-list');
  ul.replaceChildren(...L.items.slice(0, 12).map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
  ul.hidden = !L.items.length;
  box.dataset.changed = L.changed ? 'yes' : 'no';
}
