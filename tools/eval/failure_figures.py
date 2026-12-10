#!/usr/bin/env python3
"""Close-up pictures of the two failure cases shown on How it works (Quinn). Dev machine only.

    python3 tools/eval/failure_figures.py      (after run_eval.js)

For each case: the planted change's area in Before and After, enlarged 4x, side by side, plus the
numbers that explain the miss: the largest colour difference in the area, and the same after the
pipeline's 3x3 Gaussian blur, against the threshold T = 25.
Writes eval/failures/case-*.png and eval/failures/cases.json.
"""
import json, os
import cv2 as cv
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PAIRS = os.path.join(ROOT, "eval", "pairs")
OUT = os.path.join(ROOT, "eval", "failures")
CASES = [("hcm-job-data__faint-colour", "case-faint-colour"), ("tl-timesheet__border-colour", "case-thin-border")]


def label(img, text):
    bar = np.full((34, img.shape[1], 3), 255, np.uint8)
    cv.putText(bar, text, (8, 24), cv.FONT_HERSHEY_SIMPLEX, 0.7, (40, 40, 40), 2, cv.LINE_AA)
    return np.vstack([bar, img])


def main():
    truth = {t["id"]: t for t in json.load(open(os.path.join(PAIRS, "truth.json")))}
    info = []
    for cid, name in CASES:
        t = truth[cid]
        a = cv.imread(os.path.join(PAIRS, cid + "_before.png"))
        b = cv.imread(os.path.join(PAIRS, cid + "_after.png"))
        bx = t["boxes"][0]
        x0, y0 = max(0, bx["x"] - 24), max(0, bx["y"] - 12)
        x1, y1 = min(a.shape[1], bx["x"] + bx["w"] + 24), min(a.shape[0], bx["y"] + bx["h"] + 12)
        ca, cb = a[y0:y1, x0:x1], b[y0:y1, x0:x1]
        raw = int(np.abs(ca.astype(int) - cb.astype(int)).max())
        bl = int(np.abs(cv.GaussianBlur(a, (3, 3), 0).astype(int) - cv.GaussianBlur(b, (3, 3), 0).astype(int))[y0:y1, x0:x1].max())
        k = 4
        za = cv.resize(ca, None, fx=k, fy=k, interpolation=cv.INTER_NEAREST)
        zb = cv.resize(cb, None, fx=k, fy=k, interpolation=cv.INTER_NEAREST)
        gap = np.full((za.shape[0] + 34, 16, 3), 255, np.uint8)
        fig = np.hstack([label(za, "Before"), gap, label(zb, "After")])
        if fig.shape[1] > 1200:
            s = 1200 / fig.shape[1]
            fig = cv.resize(fig, None, fx=s, fy=s, interpolation=cv.INTER_AREA)
        cv.imwrite(os.path.join(OUT, name + ".png"), fig)
        info.append({"case": cid, "file": f"eval/failures/{name}.png", "title": t["title"], "rawMaxDiff": raw, "blurredMaxDiff": bl, "T": 25})
        print(name, "raw", raw, "after blur", bl)
    json.dump(info, open(os.path.join(OUT, "cases.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
