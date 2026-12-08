// js/recording.js: compare two screen recordings of the same transaction (Iris/Juno). ES module.
//
// Course technique: reading and processing video frame by frame (CAI 2840 Lab 04), feeding the same
// OpenCV pipeline as screenshots (alignment, absdiff, threshold, contours).
//
// A tester records the transaction before the update and again after it (any screen recorder:
// .webm/.mp4). The two recordings never have the same timing, so frames can't be compared by time.
//   1. Frame by frame: seek the <video> every 1/8 s and draw each frame small (160 px wide, grey).
//   2. Motion: mean absolute difference between consecutive small frames. A STEP is a run of still
//      frames (motion below 1.5 grey levels for at least 0.4 s) that is not a blank page-load frame
//      (edge energy at least 35% of the recording's median).
//   3. One full-size frame from the middle of each step is the step's screenshot.
//   4. Steps are paired in order with a sequence alignment (Needleman-Wunsch: cost = how different two
//      steps' small frames are; an unmatched step costs 20), so a pause or an extra step does not
//      shift everything after it.
//   5. Each pair goes through the normal compare() in the worker. The first step that FAILs, or that
//      exists in only one recording, is where the two runs first differ.
// Nothing is uploaded: the video is decoded by the browser from a blob: URL.

export const VIDEO_SETTINGS = { T: 35, blur: 5, minArea: 150, kernel: 5, crops: false, elements: false };
const SMALL_W = 160, STILL = 1.5, MIN_STILL_S = 0.4, SAMPLE_FPS = 8;

function seek(v, t) {
  return new Promise((resolve, reject) => {
    // 'seeked' can fire before the new frame is ready to draw; requestVideoFrameCallback (Chrome) waits
    // for it to be presented. A 40 ms fallback covers browsers (and headless runs) where it does not fire for a paused seek.
    const frameReady = () => new Promise((r) => {
      if (typeof v.requestVideoFrameCallback === 'function') { const to = setTimeout(r, 40); v.requestVideoFrameCallback(() => { clearTimeout(to); r(); }); } else setTimeout(r, 30);
    });
    const done = () => { v.removeEventListener('seeked', done); v.removeEventListener('error', fail); frameReady().then(resolve); };
    const fail = () => { v.removeEventListener('seeked', done); v.removeEventListener('error', fail); reject(new Error('This video could not be read by the browser.')); };
    v.addEventListener('seeked', done); v.addEventListener('error', fail);
    v.currentTime = t;
  });
}

async function openVideo(src) {
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  const url = typeof src === 'string' ? src : URL.createObjectURL(src);
  v.src = url;
  await new Promise((resolve, reject) => {
    v.addEventListener('loadeddata', resolve, { once: true });
    v.addEventListener('error', () => reject(new Error('This file is not a video the browser can play (try .webm or .mp4).')), { once: true });
  });
  // Some recorders write no duration until the end is reached.
  if (!isFinite(v.duration)) { v.currentTime = 1e9; await new Promise((r) => v.addEventListener('durationchange', r, { once: true })); }
  return { v, url, own: typeof src !== 'string' };
}

function grayOf(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = (d[4 * i] * 77 + d[4 * i + 1] * 150 + d[4 * i + 2] * 29) >> 8;
  return g;
}
const mad = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
function edgeEnergy(g, w) { let s = 0; for (let i = 1; i < g.length; i++) if (i % w) s += Math.abs(g[i] - g[i - 1]); return s / g.length; }

/** Read a recording frame by frame and return its steps (each with a full-size ImageData). */
export async function extractSteps(src, { onProgress = () => {} } = {}) {
  const { v, url, own } = await openVideo(src);
  try {
    const W = v.videoWidth, H = v.videoHeight, sh = Math.round(SMALL_W * H / W);
    const small = document.createElement('canvas'); small.width = SMALL_W; small.height = sh;
    const sx = small.getContext('2d', { willReadFrequently: true });
    const frames = [];
    const n = Math.max(2, Math.floor(v.duration * SAMPLE_FPS));
    for (let i = 0; i < n; i++) {
      const t = Math.min(v.duration - 0.01, (i + 0.5) / SAMPLE_FPS);
      await seek(v, t);
      sx.drawImage(v, 0, 0, SMALL_W, sh);
      const g = grayOf(sx, SMALL_W, sh);
      frames.push({ t, g, motion: frames.length ? mad(g, frames[frames.length - 1].g) : 0, energy: edgeEnergy(g, SMALL_W) });
      if (i % 4 === 0) onProgress(`Reading frames ${i + 1} of ${n}`);
    }
    const med = [...frames.map((f) => f.energy)].sort((a, b) => a - b)[frames.length >> 1];
    // still runs
    const runs = []; let start = -1;
    for (let i = 0; i <= frames.length; i++) {
      const f = frames[i];
      const still = f && (i === 0 || f.motion < STILL) && f.energy >= 0.35 * med;
      if (still && start < 0) start = i;
      if (!still && start >= 0) { runs.push([start, i - 1]); start = -1; }
    }
    const minN = Math.ceil(MIN_STILL_S * SAMPLE_FPS);
    const steps = [];
    const full = document.createElement('canvas'); full.width = W; full.height = H;
    const fx = full.getContext('2d', { willReadFrequently: true });
    for (const [a, b] of runs) {
      if (b - a + 1 < minN) continue;
      const mid = frames[(a + b) >> 1];
      // merge with the previous step when nothing changed in between (a pause with a cursor blink)
      const prev = steps[steps.length - 1];
      if (prev && mad(prev.thumb, mid.g) < STILL) { prev.t1 = frames[b].t; continue; }
      await seek(v, mid.t);
      fx.drawImage(v, 0, 0, W, H);
      steps.push({ t0: frames[a].t, t1: frames[b].t, t: mid.t, thumb: mid.g, thumbW: SMALL_W, thumbH: sh, image: fx.getImageData(0, 0, W, H) });
    }
    return { duration: v.duration, width: W, height: H, frames: frames.length, steps };
  } finally {
    v.removeAttribute('src'); v.load();
    if (own) URL.revokeObjectURL(url);
  }
}

/** Needleman-Wunsch pairing of two step lists. Returns [{a, b}] with null for an unmatched step. */
export function pairSteps(A, B, gap = 20) {
  const n = A.length, m = B.length;
  const cost = (i, j) => (A[i].thumb.length === B[j].thumb.length ? mad(A[i].thumb, B[j].thumb) : 255);
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const P = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  for (let i = 1; i <= n; i++) { D[i][0] = i * gap; P[i][0] = 1; }
  for (let j = 1; j <= m; j++) { D[0][j] = j * gap; P[0][j] = 2; }
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const d = D[i - 1][j - 1] + cost(i - 1, j - 1), up = D[i - 1][j] + gap, left = D[i][j - 1] + gap;
    if (d <= up && d <= left) { D[i][j] = d; P[i][j] = 0; } else if (up <= left) { D[i][j] = up; P[i][j] = 1; } else { D[i][j] = left; P[i][j] = 2; }
  }
  const out = []; let i = n, j = m;
  while (i > 0 || j > 0) {
    const p = P[i][j];
    if (i > 0 && j > 0 && p === 0) { out.push({ a: i - 1, b: j - 1 }); i--; j--; }
    else if (i > 0 && (j === 0 || p === 1)) { out.push({ a: i - 1, b: null }); i--; }
    else { out.push({ a: null, b: j - 1 }); j--; }
  }
  return out.reverse();
}

/** Full comparison. Resolves {A, B, pairs:[{a, b, result|null, status}], firstDiff (1-based pair index) | null}. */
export async function compareRecordings(insp, srcA, srcB, { settings = VIDEO_SETTINGS, onProgress = () => {} } = {}) {
  onProgress('Reading the Before recording…');
  const A = await extractSteps(srcA, { onProgress: (s) => onProgress(`Before: ${s}`) });
  onProgress('Reading the After recording…');
  const B = await extractSteps(srcB, { onProgress: (s) => onProgress(`After: ${s}`) });
  const pairs = pairSteps(A.steps, B.steps);
  let firstDiff = null;
  for (let k = 0; k < pairs.length; k++) {
    const p = pairs[k];
    if (p.a == null || p.b == null) { p.status = p.a == null ? 'EXTRA' : 'MISSING'; p.result = null; }
    else {
      onProgress(`Comparing step ${k + 1} of ${pairs.length}…`);
      p.result = await insp.compare(A.steps[p.a].image, B.steps[p.b].image, [], settings, { copy: true });
      p.status = p.result.status;
    }
    if (p.status !== 'PASS' && firstDiff == null) firstDiff = k + 1;
  }
  return { A, B, pairs, firstDiff };
}
