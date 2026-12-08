/* js/cv/elements.js: ErpCV.findElements() + ErpCV.diffElements(), the page-element inventory (Iris).
 *
 * Course techniques: edge detection (Lab 08), contours and shape measurement (Lab 05) and the
 * Hough transform for straight lines (Lab 09). Classic script, no DOM: runs inside the worker.
 *
 * A pixel diff says WHERE something changed. This says WHAT: it finds the page's input fields,
 * buttons/tabs and the table grid in both screenshots, then lists what was added, removed or moved
 * ("1 field removed, 6 buttons moved, table 10 -> 9 columns").
 *
 *   var inv = ErpCV.findElements(cv, rgbaMat[, opts]);   // {fields:[...], buttons:[...], table:{...}, lines:{...}}
 *   var d   = ErpCV.diffElements(invBefore, invAfter);   // {added, removed, moved, resized, table, summary}
 *
 * How an element is found (tuned on the Demo ERP pages; docs/cv-pipeline-notes.md):
 *   gray -> Canny(40,120) -> findContours(LIST) -> boundingRect; keep box-shaped contours
 *   (hull area >= 85% of the rect) 14..48 px tall and >= 24 px wide; drop near-duplicates (IoU > 0.6).
 *   Table cells are boxes that touch a neighbour of the same height or width (gap <= 2 px); they are
 *   counted as a grid (rows, columns) and not as fields.
 *   Field  = light fill, text towards the left, at least 3x wider than tall (and not a section bar).
 *   Button = dark fill (primary button), or text centred within 12% of the middle and narrower than 280 px.
 *   Lines  = HoughLinesP on the edge map: long horizontal/vertical rules (min 150 px).
 */
(function (root) {
  'use strict';
  var ErpCV = root.ErpCV = root.ErpCV || {};

  ErpCV.ELEMENT_DEFAULTS = { canny1: 40, canny2: 120, minH: 14, maxH: 48, minW: 24, fill: 0.85, dedupe: 0.6,
    cellGap: 2, darkText: 110, primaryFill: 150, centre: 0.12, maxButtonW: 280, fieldAspect: 3,
    maxFieldW: 900, houghThreshold: 120, houghMinLen: 150, houghGap: 3 };

  function iou(a, b) {
    var x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
    var x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
    var i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    return i / (a.w * a.h + b.w * b.h - i);
  }
  ErpCV.iou = iou;

  function touches(a, b, g) {
    var sameRow = Math.abs(a.y - b.y) <= g && Math.abs(a.h - b.h) <= g &&
      ((b.x - (a.x + a.w) >= 0 && b.x - (a.x + a.w) <= g) || (a.x - (b.x + b.w) >= 0 && a.x - (b.x + b.w) <= g));
    var vGap = (b.y - (a.y + a.h) >= 0 && b.y - (a.y + a.h) <= g) || (a.y - (b.y + b.h) >= 0 && a.y - (b.y + b.h) <= g);
    var overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    return sameRow || (vGap && overlapX > 10);
  }

  // Median and the centre of dark (text) pixels inside a box, from the grey image's bytes.
  function interior(gray, W, r, darkT) {
    var x0 = r.x + 3, y0 = r.y + 3, x1 = r.x + r.w - 3, y1 = r.y + r.h - 3;
    if (x1 <= x0 || y1 <= y0) return null;
    var hist = new Uint32Array(256), n = 0, sx = 0, nd = 0;
    for (var y = y0; y < y1; y++) {
      var row = y * W;
      for (var x = x0; x < x1; x++) {
        var v = gray[row + x]; hist[v]++; n++;
        if (v < darkT) { sx += x - r.x; nd++; }
      }
    }
    var half = n / 2, acc = 0, med = 0;
    for (var k = 0; k < 256; k++) { acc += hist[k]; if (acc >= half) { med = k; break; } }
    return { median: med, centre: nd ? sx / nd / r.w : 0.5, dark: nd / n };
  }

  ErpCV.findElements = function (cv, src, opts) {
    var o = {}, k;
    for (k in ErpCV.ELEMENT_DEFAULTS) o[k] = ErpCV.ELEMENT_DEFAULTS[k];
    if (opts) for (k in opts) if (k in o) o[k] = opts[k];
    var T = ErpCV.track();
    try {
      var gray = T(new cv.Mat());
      if (src.channels() === 4) cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      else if (src.channels() === 3) cv.cvtColor(src, gray, cv.COLOR_RGB2GRAY);
      else src.copyTo(gray);
      var W = gray.cols, g = gray.data;          // a view into the Wasm heap; used before any new Mat
      var gcopy = new Uint8Array(g);             // copy: later allocations may move the heap
      var edges = T(new cv.Mat());
      cv.Canny(gray, edges, o.canny1, o.canny2);

      var contours = T(new cv.MatVector()), hier = T(new cv.Mat());
      cv.findContours(edges, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      var boxes = [];
      for (var i = 0; i < contours.size(); i++) {
        var c = T(contours.get(i));
        var r = cv.boundingRect(c);
        if (r.height < o.minH || r.height > o.maxH || r.width < o.minW) { T.drop(c); continue; }
        var hull = T(new cv.Mat());
        cv.convexHull(c, hull, false, true);
        var a = cv.contourArea(hull);
        T.drop(hull); T.drop(c);
        if (a < o.fill * r.width * r.height) continue;
        boxes.push({ x: r.x, y: r.y, w: r.width, h: r.height });
      }
      boxes.sort(function (p, q) { return q.w * q.h - p.w * p.h; });
      var keep = [];
      boxes.forEach(function (b) { if (!keep.some(function (q) { return iou(b, q) > o.dedupe; })) keep.push(b); });

      // table cells: boxes that touch at least two neighbours
      var cells = [], others = [];
      keep.forEach(function (b) {
        var n = 0;
        for (var j = 0; j < keep.length && n < 2; j++) if (keep[j] !== b && touches(b, keep[j], o.cellGap)) n++;
        (n >= 2 ? cells : others).push(b);
      });
      var rowsY = {};
      cells.forEach(function (cl) { rowsY[cl.y] = (rowsY[cl.y] || 0) + 1; });
      var rowCounts = Object.keys(rowsY).map(function (y) { return rowsY[y]; });
      var table = { cells: cells.length, rows: rowCounts.length, columns: rowCounts.length ? Math.max.apply(null, rowCounts) : 0 };

      var fields = [], buttons = [];
      others.forEach(function (b) {
        if (b.w / b.h < 1.4) return;
        var s = interior(gcopy, W, b, o.darkText);
        if (!s) return;
        var el = { x: b.x, y: b.y, w: b.w, h: b.h };
        if (s.median < o.primaryFill || (Math.abs(s.centre - 0.5) < o.centre && b.w < o.maxButtonW)) { el.type = 'button'; buttons.push(el); }
        else if (b.w / b.h >= o.fieldAspect && b.w <= o.maxFieldW) { el.type = 'field'; fields.push(el); }
      });
      var byPos = function (p, q) { return (p.y - q.y) || (p.x - q.x); };
      fields.sort(byPos); buttons.sort(byPos);

      // long straight rules (Hough)
      var lines = T(new cv.Mat());
      cv.HoughLinesP(edges, lines, 1, Math.PI / 180, o.houghThreshold, o.houghMinLen, o.houghGap);
      var hz = 0, vt = 0, L = lines.data32S;
      for (var li = 0; li < lines.rows; li++) {
        var x1 = L[li * 4], y1 = L[li * 4 + 1], x2 = L[li * 4 + 2], y2 = L[li * 4 + 3];
        if (Math.abs(y1 - y2) <= 1) hz++; else if (Math.abs(x1 - x2) <= 1) vt++;
      }
      return { fields: fields, buttons: buttons, table: table, lines: { horizontal: hz, vertical: vt } };
    } finally { T.free(); }
  };

  // Matching, per type (field / button), in this order:
  //   1. same place and size (IoU >= 0.5, w/h within 4 px)           -> unchanged
  //   2. same size elsewhere (w/h within 4 px), nearest first          -> moved
  //   3. overlapping but a different size (IoU >= 0.3)                 -> resized
  //   4. whatever is left: only in Before -> removed, only in After -> added
  // Coordinates are in the baseline's pixels (the candidate was aligned first).
  ErpCV.diffElements = function (A, B) {
    var out = { added: [], removed: [], moved: [], resized: [], unchanged: 0 };
    var sameSize = function (p, q) { return Math.abs(p.w - q.w) <= 4 && Math.abs(p.h - q.h) <= 4; };
    ['field', 'button'].forEach(function (type) {
      var a = (A[type + 's'] || []).slice(), b = (B[type + 's'] || []).slice();
      var usedA = new Array(a.length), usedB = new Array(b.length), i, j;
      var pairUp = function (ok, score, take) {
        var pairs = [];
        for (i = 0; i < a.length; i++) if (!usedA[i]) for (j = 0; j < b.length; j++) if (!usedB[j] && ok(a[i], b[j])) pairs.push({ i: i, j: j, s: score(a[i], b[j]) });
        pairs.sort(function (p, q) { return p.s - q.s; });
        pairs.forEach(function (p) { if (usedA[p.i] || usedB[p.j]) return; usedA[p.i] = usedB[p.j] = true; take(a[p.i], b[p.j]); });
      };
      var dist = function (p, q) { return Math.hypot(p.x - q.x, p.y - q.y); };
      pairUp(function (p, q) { return sameSize(p, q) && iou(p, q) >= 0.5; }, dist, function () { out.unchanged++; });
      pairUp(sameSize, dist, function (p, q) { out.moved.push({ type: type, before: p, after: q, dx: q.x - p.x, dy: q.y - p.y }); });
      pairUp(function (p, q) { return iou(p, q) >= 0.3; }, function (p, q) { return -iou(p, q); }, function (p, q) { out.resized.push({ type: type, before: p, after: q }); });
      for (i = 0; i < a.length; i++) if (!usedA[i]) out.removed.push({ type: type, before: a[i] });
      for (j = 0; j < b.length; j++) if (!usedB[j]) out.added.push({ type: type, after: b[j] });
    });
    out.table = { before: A.table, after: B.table, columnsChanged: A.table.columns !== B.table.columns, rowsChanged: A.table.rows !== B.table.rows };
    out.lines = { before: A.lines, after: B.lines };
    out.counts = { before: { fields: A.fields.length, buttons: A.buttons.length }, after: { fields: B.fields.length, buttons: B.buttons.length } };
    out.changed = out.added.length + out.removed.length + out.moved.length + out.resized.length + (out.table.columnsChanged ? 1 : 0) + (out.table.rowsChanged ? 1 : 0);
    return out;
  };
})(typeof self !== 'undefined' ? self : this);
