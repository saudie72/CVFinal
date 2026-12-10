#!/usr/bin/env python3
"""Make the screen-recording part of the evaluation set (Quinn). Dev machine only; needs ffmpeg.

    python3 tools/eval/make_recordings.py

A "recording" is a tester clicking through a transaction: each page (a step) stays on screen for a
while, with a short white page-load flash between steps. The recordings are built from the Demo ERP
sample screenshots, so the truth is known: which step differs between Before and After.
  baseline.webm      Timesheet -> Job Data -> Personal Data -> Voucher, 1.5 s each
  same-slower.webm   the same four pages, different timing (1.0 / 2.2 / 1.2 / 1.9 s): no step differs
  changed-step3.webm Personal Data is the After version (label renamed, link colours): step 3 differs
  changed-step2.webm Job Data is the After version (field removed, Save moved), with an extra pause
Writes eval/recordings/*.webm (VP8, 10 fps, 1366x900) and eval/recordings/truth.json.
"""
import json, os, shutil, subprocess, tempfile
import cv2 as cv
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SAMPLES = os.path.join(ROOT, "samples")
OUT = os.path.join(ROOT, "eval", "recordings")
W, H, FPS = 1366, 900, 10
FFMPEG = shutil.which("ffmpeg") or "/usr/local/bin/ffmpeg"


def frame(name):
    im = cv.imread(os.path.join(SAMPLES, name + ".png"))
    canvas = np.full((H, W, 3), 255, np.uint8)
    h, w = min(H, im.shape[0]), min(W, im.shape[1])
    canvas[:h, :w] = im[:h, :w]
    return canvas


def loading():
    f = np.full((H, W, 3), 255, np.uint8)
    f[:34] = (99, 79, 61)          # the banner stays while the page body loads
    return f


def write(name, steps):
    tmp = tempfile.mkdtemp()
    n = 0
    for img, secs in steps:
        for _ in range(3):         # 0.3 s page-load flash before every step
            cv.imwrite(os.path.join(tmp, f"{n:05d}.png"), loading()); n += 1
        for _ in range(int(round(secs * FPS))):
            cv.imwrite(os.path.join(tmp, f"{n:05d}.png"), img); n += 1
    out = os.path.join(OUT, name + ".webm")
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(tmp, "%05d.png"),
                    "-c:v", "libvpx", "-b:v", "2M", "-crf", "8", "-pix_fmt", "yuv420p", out], check=True)
    shutil.rmtree(tmp)
    return n


def main():
    os.makedirs(OUT, exist_ok=True)
    tl, jd, pd, vo = (frame(f"{p}_before") for p in ["tl-timesheet", "hcm-job-data", "hcm-personal-data", "fscm-voucher"])
    jd2, pd2 = frame("hcm-job-data_after"), frame("hcm-personal-data_after")
    rec = {
        "baseline": [(tl, 1.5), (jd, 1.5), (pd, 1.5), (vo, 1.5)],
        "same-slower": [(tl, 1.0), (jd, 2.2), (pd, 1.2), (vo, 1.9)],
        "changed-step3": [(tl, 1.5), (jd, 1.5), (pd2, 1.5), (vo, 1.5)],
        "changed-step2": [(tl, 1.2), (jd2, 2.5), (pd, 1.5), (vo, 1.5)],
    }
    for k, v in rec.items():
        print(k, write(k, v), "frames")
    truth = [
        {"id": "same-slower", "before": "baseline.webm", "after": "same-slower.webm", "steps": 4, "firstDiff": None},
        {"id": "changed-step3", "before": "baseline.webm", "after": "changed-step3.webm", "steps": 4, "firstDiff": 3},
        {"id": "changed-step2", "before": "baseline.webm", "after": "changed-step2.webm", "steps": 4, "firstDiff": 2},
    ]
    json.dump(truth, open(os.path.join(OUT, "truth.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
