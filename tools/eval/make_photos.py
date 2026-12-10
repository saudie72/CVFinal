#!/usr/bin/env python3
"""Make the phone-photo part of the evaluation set (Quinn). Dev machine only.

    python3 tools/eval/make_photos.py        (after build_testset.js)

A real photo of a monitor would carry real screens; the project only uses fictional data, so the
photos are SIMULATED from eval/pairs screenshots, the way a phone sees a monitor:
  dark bezel around the screen -> random perspective tilt (up to 10% of the size) on a grey-blue
  background -> left-to-right lighting fall-off (0.85x..1.08x) -> slight blur -> sensor noise ->
  JPEG at quality 85.
Truth: the four screen corners in the photo, so corner error can be measured in pixels.
Writes eval/photos/<id>.jpg and eval/photos/truth.json.
"""
import json, os
import cv2 as cv
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PAIRS = os.path.join(ROOT, "eval", "pairs")
OUT = os.path.join(ROOT, "eval", "photos")
BEZEL = 18


def fake_photo(scr, seed, tilt=0.08):
    r = np.random.default_rng(seed)
    bez = cv.copyMakeBorder(scr, BEZEL, BEZEL, BEZEL, BEZEL, cv.BORDER_CONSTANT, value=(25, 25, 28))
    H, W = bez.shape[:2]
    ow, oh = 1600, 1200
    bg = np.full((oh, ow, 3), (70, 85, 95), np.uint8)
    bg = (bg.astype(np.int16) + r.normal(0, 8, bg.shape)).clip(0, 255).astype(np.uint8)
    s = 0.9 * min(ow / W, oh / H)
    cx, cy = ow / 2 + r.uniform(-60, 60), oh / 2 + r.uniform(-40, 40)
    hw, hh = W * s / 2, H * s / 2
    j = lambda: r.uniform(-tilt, tilt) * hw
    dst = np.float32([[cx - hw + j(), cy - hh + j()], [cx + hw + j(), cy - hh + j()],
                      [cx + hw + j(), cy + hh + j()], [cx - hw + j(), cy + hh + j()]])
    M = cv.getPerspectiveTransform(np.float32([[0, 0], [W, 0], [W, H], [0, H]]), dst)
    warped = cv.warpPerspective(bez, M, (ow, oh))
    mask = cv.warpPerspective(np.full((H, W), 255, np.uint8), M, (ow, oh))
    ph = np.where(mask[..., None] > 0, warped, bg)
    gx = np.linspace(0.85, 1.08, ow)[None, :, None]
    ph = (ph * gx).clip(0, 255).astype(np.uint8)
    ph = cv.GaussianBlur(ph, (3, 3), 0)
    ph = (ph + r.normal(0, 3, ph.shape)).clip(0, 255).astype(np.uint8)
    # true screen corners = the screenshot's corners (inside the bezel) through M
    sh, sw = scr.shape[:2]
    pts = np.float32([[BEZEL, BEZEL], [BEZEL + sw, BEZEL], [BEZEL + sw, BEZEL + sh], [BEZEL, BEZEL + sh]]).reshape(-1, 1, 2)
    corners = cv.perspectiveTransform(pts, M).reshape(-1, 2).round(1).tolist()
    return ph, corners


def main():
    os.makedirs(OUT, exist_ok=True)
    truth = json.load(open(os.path.join(PAIRS, "truth.json")))
    by = {t["id"]: t for t in truth}
    pages = ["tl-timesheet", "hcm-job-data", "hcm-personal-data", "fscm-voucher", "fscm-po"]
    jobs = []
    for i, p in enumerate(pages):
        # photo of the After vs the PNG Before (the common case: no screenshot tool on the test PC)
        jobs.append((f"{p}__identical", "after-photo", 100 + i))
        jobs.append((f"{p}__remove-field", "after-photo", 200 + i))
    for i, p in enumerate(pages[:3]):
        # both sides photographed (two different shots, so tilt and position differ)
        jobs.append((f"{p}__identical", "both-photos", 300 + i))
        jobs.append((f"{p}__add-button", "both-photos", 400 + i))
    out = []
    for pid, mode, seed in jobs:
        t = by[pid]
        rec = {"id": f"{pid}__{mode}", "pair": pid, "mode": mode, "expect": t["expect"], "boxes": t["boxes"]}
        aft = cv.imread(os.path.join(PAIRS, pid + "_after.png"))
        ph, c = fake_photo(aft, seed)
        cv.imwrite(os.path.join(OUT, rec["id"] + "_after.jpg"), ph, [cv.IMWRITE_JPEG_QUALITY, 85])
        rec["afterCorners"] = c
        if mode == "both-photos":
            bef = cv.imread(os.path.join(PAIRS, pid + "_before.png"))
            ph2, c2 = fake_photo(bef, seed + 50)
            cv.imwrite(os.path.join(OUT, rec["id"] + "_before.jpg"), ph2, [cv.IMWRITE_JPEG_QUALITY, 85])
            rec["beforeCorners"] = c2
        out.append(rec)
    json.dump(out, open(os.path.join(OUT, "truth.json"), "w"), indent=1)
    print(len(out), "photo cases ->", os.path.relpath(OUT, ROOT))


if __name__ == "__main__":
    main()
