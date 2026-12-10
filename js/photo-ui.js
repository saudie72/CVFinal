// js/photo-ui.js: use a phone photo of a monitor as a screenshot (Juno with Iris). ES module.
//
//   const out = await photoToScreenshot(insp, file, { target: {w, h}, opener });
//   // out = null (cancelled) | { blob: PNG Blob, width, height, method, corners }
//
// Steps: decode the photo (shrunk to 2400 px on the long side) -> the worker finds the screen's four
// corners (js/cv/rectify.js: Canny, contours, approxPolyDP) -> this dialog shows them as four handles
// the user can drag (or move with the arrow keys) -> the worker warps the quad straight
// (getPerspectiveTransform + warpPerspective) to the target size and evens out the lighting.
// Nothing leaves the browser.
import { $, openDialog, announce } from './ui.js';

export const isPhoto = (f) => !!f && !(f.type === 'image/png' || /\.png$/i.test(f.name || ''));
// Photo setting: text in a photo is softer than in a screenshot, so a stroke edge can differ by 50+
// grey levels along a 1-2 px stroke; real changes (a missing field, a new button) differ by 100+ over a
// solid area. One 3x3 erosion removes the thin stroke residue before the boxes are grown. The 6 px edge band
// hides what is left of the bezel after straightening. Chosen on eval/photos (tools/eval/run_eval.js).
export const PHOTO_SETTINGS = { T: 60, blur: 5, minArea: 400, kernel: 7, edgeIgnore: 6, erodeIter: 1 };

const MAX_SIDE = 2400;

async function photoData(file) {
  const bm = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_SIDE / Math.max(bm.width, bm.height));
  const w = Math.round(bm.width * k), h = Math.round(bm.height * k);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bm, 0, 0, w, h); bm.close();
  return { canvas: c, data: g.getImageData(0, 0, w, h) };
}

function draw(view, photo, pts) {
  const g = view.getContext('2d');
  g.drawImage(photo, 0, 0, view.width, view.height);
  const s = view.width / photo.width;
  g.save();
  g.fillStyle = 'rgba(0,0,0,.35)';
  g.beginPath(); g.rect(0, 0, view.width, view.height);
  g.moveTo(pts[0][0] * s, pts[0][1] * s); for (let i = 3; i >= 0; i--) g.lineTo(pts[i][0] * s, pts[i][1] * s); g.closePath();
  g.fill('evenodd');
  g.strokeStyle = '#ffd400'; g.lineWidth = 3; g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p[0] * s, p[1] * s) : g.moveTo(p[0] * s, p[1] * s))); g.closePath(); g.stroke();
  g.restore();
}

/** Ask the user to confirm the screen's corners, then straighten. */
export async function photoToScreenshot(insp, file, { target = null, opener = null } = {}) {
  const dlg = $('photo-dialog'), view = $('photo-canvas'), wrap = $('photo-wrap');
  const { canvas: photo, data } = await photoData(file);
  $('photo-status').textContent = 'Finding the screen in your photo…';
  const res0 = await insp.rectify(data, { detectOnly: true });
  const det = res0.screen;
  const pts = res0.corners.map((p) => [p[0], p[1]]);
  const how = { quad: 'Found the screen’s four corners.', 'rotated-rect': 'Found the screen’s outline; check the corners.', 'whole-photo': 'Could not find a screen edge; drag the corners to the screen.' };
  const base = String(det.method).split('+')[0];
  $('photo-status').textContent = `${how[base] || ''}${/\+bezel/.test(det.method) ? ' The monitor’s border was trimmed off.' : ''} Drag a yellow corner, or select it and use the arrow keys, until the frame sits on the screen’s edges.`;

  // view canvas at the dialog's width
  view.width = Math.min(900, photo.width); view.height = Math.round(view.width * photo.height / photo.width);
  const s = () => view.getBoundingClientRect().width / photo.width;
  const handles = [...wrap.querySelectorAll('.photo-handle')];
  const names = ['top left', 'top right', 'bottom right', 'bottom left'];
  const place = () => {
    const k = s();
    handles.forEach((h, i) => { h.style.left = `${pts[i][0] * k}px`; h.style.top = `${pts[i][1] * k}px`; h.setAttribute('aria-label', `Corner ${names[i]}: ${Math.round(pts[i][0])}, ${Math.round(pts[i][1])}`); });
    draw(view, photo, pts);
  };
  const clamp = (p) => [Math.max(0, Math.min(photo.width, p[0])), Math.max(0, Math.min(photo.height, p[1]))];
  const ac = new AbortController(), sig = { signal: ac.signal };
  handles.forEach((h, i) => {
    h.addEventListener('pointerdown', (e) => {
      e.preventDefault(); h.setPointerCapture(e.pointerId);
      const r = view.getBoundingClientRect();
      const move = (ev) => { pts[i] = clamp([(ev.clientX - r.left) / s(), (ev.clientY - r.top) / s()]); place(); };
      const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
    }, sig);
    h.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 20 : 4;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d) return;
      e.preventDefault(); pts[i] = clamp([pts[i][0] + d[0], pts[i][1] + d[1]]); place();
    }, sig);
  });
  const ro = new ResizeObserver(place); ro.observe(view);
  place();
  const v = await openDialog(dlg, opener);
  ro.disconnect(); ac.abort();
  if (v !== 'ok') return null;

  const size = target && target.w > 0 ? { w: target.w, h: target.h } : null;
  const res = await insp.rectify(data, { corners: pts, target: size });
  const img = res.image;
  const out = document.createElement('canvas'); out.width = img.width; out.height = img.height;
  out.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length), img.width, img.height), 0, 0);
  const blob = await new Promise((r) => out.toBlob(r, 'image/png'));
  announce('Photo straightened.');
  return { blob, width: img.width, height: img.height, method: det.method, corners: pts };
}
