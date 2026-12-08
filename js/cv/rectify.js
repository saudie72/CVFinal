/* js/cv/rectify.js: ErpCV.findScreen() + ErpCV.rectify(), straighten a phone photo of a monitor (Iris).
 *
 * Course techniques: edge detection (Lab 08), contours (Lab 05) and the perspective transform
 * (Lab 11, alignment). Classic script, no DOM: runs inside the worker.
 *
 * A tester who cannot take a screenshot (a locked-down PC, a kiosk, someone else's screen) can photograph
 * the monitor with a phone. The photo is tilted, has a bezel and a background, and is lit unevenly.
 *   1. shrink to 800 px on the long side, grey, Gaussian blur 5x5, Canny(20, 60), dilate 3x3
 *   2. findContours(LIST); every contour covering >= 15% of the photo is simplified with approxPolyDP
 *      (2% of its perimeter) around its convex hull; 4-cornered ones are screen candidates
 *   3. the biggest 4-gon is the outer edge (monitor or screen). No candidate: the minAreaRect of the
 *      biggest contour. Nothing big enough: the whole photo.
 *   3b. trimBezel(): warp that quad straight and walk in from each side past the dark bezel band
 *      (median brightness of the middle 60% of each row/column), then map the corners back.
 *   4. order the corners (top-left, top-right, bottom-right, bottom-left), getPerspectiveTransform,
 *      warpPerspective to the target size (the other screenshot's size when there is one).
 *   5. lighting: divide by a heavy blur of itself (flat-field) so a bright corner is not a "change".
 * The user can drag the four corners before the photo is used (js/photo-ui.js).
 */
(function (root) {
  'use strict';
  var ErpCV = root.ErpCV = root.ErpCV || {};

  function order(pts) {   // [[x,y] x4] -> TL, TR, BR, BL
    var s = pts.map(function (p) { return p[0] + p[1]; }), d = pts.map(function (p) { return p[1] - p[0]; });
    var at = function (arr, fn) { var k = 0; for (var i = 1; i < arr.length; i++) if (fn(arr[i], arr[k])) k = i; return pts[k]; };
    var lt = function (a, b) { return a < b; }, gt = function (a, b) { return a > b; };
    return [at(s, lt), at(d, lt), at(s, gt), at(d, gt)];
  }
  ErpCV.orderCorners = order;

  ErpCV.findScreen = function (cv, src) {
    var T = ErpCV.track();
    try {
      var W = src.cols, H = src.rows, k = Math.min(1, 800 / Math.max(W, H));
      var sm = T(new cv.Mat());
      cv.resize(src, sm, new cv.Size(Math.round(W * k), Math.round(H * k)), 0, 0, cv.INTER_AREA);
      var g = T(new cv.Mat());
      cv.cvtColor(sm, g, src.channels() === 4 ? cv.COLOR_RGBA2GRAY : cv.COLOR_RGB2GRAY);
      cv.GaussianBlur(g, g, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
      var e = T(new cv.Mat());
      cv.Canny(g, e, 20, 60);
      var ker = T(cv.Mat.ones(3, 3, cv.CV_8U));
      cv.dilate(e, e, ker);
      var cs = T(new cv.MatVector()), hier = T(new cv.Mat());
      cv.findContours(e, cs, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      var area0 = sm.rows * sm.cols, cands = [], biggest = null, biggestA = 0;
      for (var i = 0; i < cs.size(); i++) {
        var c = T(cs.get(i));
        var a = cv.contourArea(c);
        if (a >= 0.15 * area0) {
          var hull = T(new cv.Mat()), ap = T(new cv.Mat());
          cv.convexHull(c, hull, false, true);
          cv.approxPolyDP(hull, ap, 0.02 * cv.arcLength(hull, true), true);
          if (ap.rows === 4) {
            var p = ap.data32S, pts = [];
            for (var j = 0; j < 4; j++) pts.push([p[2 * j] / k, p[2 * j + 1] / k]);
            cands.push({ area: cv.contourArea(ap) / area0, pts: pts });
          }
          T.drop(hull); T.drop(ap);
        }
        if (a > biggestA) { biggestA = a; if (biggest) T.drop(biggest); biggest = c; } else T.drop(c);
      }
      var method = 'quad', corners, cover;
      if (cands.length) {
        cands.sort(function (p, q) { return q.area - p.area; });
        corners = order(cands[0].pts); cover = cands[0].area;     // the outer edge: monitor or screen
      } else if (biggest && biggestA >= 0.15 * area0) {
        var rr = cv.minAreaRect(biggest), pts4 = cv.RotatedRect.points(rr);
        corners = order(pts4.map(function (q) { return [q.x / k, q.y / k]; }));
        method = 'rotated-rect'; cover = biggestA / area0;
      } else {
        corners = [[0, 0], [W, 0], [W, H], [0, H]]; method = 'whole-photo'; cover = 1;
      }
      var trimmed = method === 'whole-photo' ? null : ErpCV.trimBezel(cv, src, corners);
      if (trimmed) { corners = trimmed.corners; method += '+bezel'; }
      return { corners: corners, method: method, cover: +cover.toFixed(3), candidates: cands.length, width: W, height: H, bezel: trimmed ? trimmed.cut : null };
    } finally { T.free(); }
  };

  // The outer edge usually includes the monitor's dark bezel. Warp the quad straight (1600 px wide),
  // then walk in from each side: the bezel is the darkest band; the screen starts where the median
  // brightness of a row (or column, middle 60% only) rises 25 grey levels above it. A dark header bar
  // (grey ~75) still clears a black bezel (grey ~25). Walks are limited to 8% of each side. The new
  // corners are mapped back into the photo with the inverse perspective transform.
  ErpCV.trimBezel = function (cv, src, corners) {
    var T = ErpCV.track();
    try {
      var sz = ErpCV.quadSize(corners), WW = 1600, HH = Math.max(200, Math.round(1600 * sz.height / Math.max(1, sz.width)));
      var fl = []; corners.forEach(function (p) { fl.push(p[0], p[1]); });
      var from = T(cv.matFromArray(4, 1, cv.CV_32FC2, fl));
      var to = T(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, WW, 0, WW, HH, 0, HH]));
      var M = T(cv.getPerspectiveTransform(from, to)), Minv = T(cv.getPerspectiveTransform(to, from));
      var wq = T(new cv.Mat()), g = T(new cv.Mat());
      cv.warpPerspective(src, wq, M, new cv.Size(WW, HH), cv.INTER_AREA, cv.BORDER_REPLICATE, new cv.Scalar());
      cv.cvtColor(wq, g, src.channels() === 4 ? cv.COLOR_RGBA2GRAY : cv.COLOR_RGB2GRAY);
      var d = new Uint8Array(g.data);
      var median = function (vals) { vals.sort(function (a, b) { return a - b; }); return vals[vals.length >> 1]; };
      var row = function (y) { var v = []; for (var x = Math.round(0.2 * WW); x < Math.round(0.8 * WW); x++) v.push(d[y * WW + x]); return median(v); };
      var col = function (x) { var v = []; for (var y = Math.round(0.2 * HH); y < Math.round(0.8 * HH); y++) v.push(d[y * WW + x]); return median(v); };
      var walk = function (f, n) {
        var lim = Math.round(0.08 * n), meds = [], i;
        for (i = 0; i < lim; i++) meds.push(f(i));
        var head = Math.max(3, Math.floor(lim / 3)), k = 0;
        for (i = 1; i < head; i++) if (meds[i] < meds[k]) k = i;
        var base = meds[k];
        for (i = k; i < lim && meds[i] < base + 25; i++) { /* still bezel */ }
        return i < lim && base < 120 ? i : 0;     // no dark band (or no edge found): leave the side alone
      };
      var t = walk(row, HH), b = walk(function (i) { return row(HH - 1 - i); }, HH);
      var l = walk(col, WW), r = walk(function (i) { return col(WW - 1 - i); }, WW);
      if (!(t || b || l || r)) return null;
      var m = Minv.data64F;
      var back = function (x, y) { var w = m[6] * x + m[7] * y + m[8]; return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]; };
      return { corners: [back(l, t), back(WW - r, t), back(WW - r, HH - b), back(l, HH - b)], cut: { top: t, bottom: b, left: l, right: r } };
    } finally { T.free(); }
  };

  // Natural output size from the corner distances (keeps the screen's aspect ratio).
  ErpCV.quadSize = function (c) {
    var d = function (a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); };
    return { width: Math.round(Math.max(d(c[0], c[1]), d(c[3], c[2]))), height: Math.round(Math.max(d(c[0], c[3]), d(c[1], c[2]))) };
  };

  // Warp the quad to w x h and even out the lighting. Returns {width, height, data RGBA}.
  ErpCV.rectify = function (cv, src, corners, w, h, opts) {
    var T = ErpCV.track(), o = opts || {};
    try {
      var flat = function (a) { var r = []; a.forEach(function (p) { r.push(p[0], p[1]); }); return r; };
      var from = T(cv.matFromArray(4, 1, cv.CV_32FC2, flat(corners)));
      var to = T(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]));
      var M = T(cv.getPerspectiveTransform(from, to));
      var out = T(new cv.Mat());
      cv.warpPerspective(src, out, M, new cv.Size(w, h), cv.INTER_AREA, cv.BORDER_REPLICATE, new cv.Scalar());
      if (o.flatField !== false) {
        // Per channel: pixel / (lighting) * 255, so the white page comes out white everywhere.
        // Lighting = the page's white background: shrink 8x, take the local MAX over 9x9 (about 72 px,
        // so text and a 34 px header bar do not pull it down), blur it, grow it back. Dividing by a plain
        // blur would wash a dark header bar out to white.
        var ch = T(new cv.MatVector());
        cv.split(out, ch);
        var sw = Math.max(1, Math.round(w / 8)), sh = Math.max(1, Math.round(h / 8));
        var mk = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)));
        for (var i = 0; i < 3; i++) {
          var c = T(ch.get(i)), bg = T(new cv.Mat()), smallBg = T(new cv.Mat());
          cv.resize(c, smallBg, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
          cv.dilate(smallBg, smallBg, mk);
          cv.GaussianBlur(smallBg, smallBg, new cv.Size(0, 0), 3, 3, cv.BORDER_REPLICATE);
          cv.resize(smallBg, bg, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR);
          T.drop(smallBg);
          var cf = T(new cv.Mat()), bf = T(new cv.Mat());
          c.convertTo(cf, cv.CV_32F); bg.convertTo(bf, cv.CV_32F);
          var one = T(new cv.Mat(bf.rows, bf.cols, cv.CV_32F, new cv.Scalar(1)));
          cv.max(bf, one, bf);
          cv.divide(cf, bf, cf, 255);
          cf.convertTo(c, cv.CV_8U);
          ch.set(i, c);
          T.drop(bg); T.drop(cf); T.drop(bf); T.drop(one);
        }
        cv.merge(ch, out);
      }
      return { width: out.cols, height: out.rows, data: new Uint8ClampedArray(out.data) };
    } finally { T.free(); }
  };
})(typeof self !== 'undefined' ? self : this);
