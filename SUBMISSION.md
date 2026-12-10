# Final submission: ERP Visual Regression Inspector

| Submit | Link |
|---|---|
| **Live Netlify URL** | https://cvfinal-erp-inspector.netlify.app/ |
| **GitHub repository** | https://github.com/saudie72/CVFinal |

Everything is on the `main` branch.

## Part 1: the application (rubric)

| Criterion | Where to see it |
|---|---|
| Solves a real problem for a clearly named user (20) | A PeopleSoft QA tester / test lead checking pages after PUM, PeopleTools or customization changes. README "Who it is for"; How it works → [Who it is for](https://cvfinal-erp-inspector.netlify.app/how-it-works.html#who); `docs/business-case.md` |
| At least three course techniques from at least two groups, each doing real work (50) | Group A: absdiff, thresholding and masks (Labs 01–02), Gaussian blur, morphology and Canny (Lab 08). Group B: video frame by frame (Lab 04), contours (Lab 05), Hough lines (Lab 09), alignment and perspective transform (Lab 11). Group C: OCR with Tesseract's LSTM (Lab 19). Table with files: How it works → [Computer vision techniques](https://cvfinal-erp-inspector.netlify.app/how-it-works.html#techniques) and README |
| Runs on the user's own photo, upload or webcam (20) | Upload or paste a PNG screenshot; or a JPEG / **Take a photo of the screen** (phone camera), straightened with draggable corners; or two screen recordings on [Recordings](https://cvfinal-erp-inspector.netlify.app/recordings.html). Results appear in the page. |
| "How it works" page with a 20-image test set, a score and two failure cases (25) | [How it works → How well it works](https://cvfinal-erp-inspector.netlify.app/how-it-works.html#evaluation): 50 held-out pairs, 80% right PASS/FAIL (100% on the 40 ordinary pairs: 10 unchanged pages and 30 real changes), confusion table, per-change table, OCR 19/20, elements 14/15, photos 16/16, recordings 3/3; two failure cases with pictures and reasons. Data: `eval/`, `eval/results.json` |
| Runs in the browser on Netlify, opens and works on the first try on a laptop and a phone (20) | Static site, no sign-in, no setup; header links wrap on phones (375 px checked); all image work on the device |
| Public GitHub repository with a complete README (15) | README: what it does, who it is for, technique → lab → file table, evaluation, deploy steps |

## How to check it in 3 minutes

1. Open the live URL → **Getting started** → pick **Personal details** → **Open example**. Each change card reads its text ("Dept ID" became "Department"); the panel under the stats lists field/button/table changes.
2. **My pages** → open **Employee job record** → on Compare, choose `eval/photos/hcm-job-data__identical__after-photo_after.jpg` from the repo as the After: drag the corners if needed, **Straighten and use**, **Compare** → PASS with the photo setting.
3. **Recordings** (link on Getting started) → **Try the example** → the first difference is at step 3.
4. **How it works** → **How well it works** for the score and the two failure cases.

## Note on the browser console

On free accounts, Netlify adds its own "Powered by Netlify" badge script to every page it hosts. The app's Content Security Policy blocks that script's inline code, so Chrome's console can show Content Security Policy messages from Netlify's injected script, not from the app.
