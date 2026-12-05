---
name: learn-panel-cuts
description: Analyse the panel cuts Dicky made by hand in PanelFlow and improve the auto-cutter so it imitates his cutting style. Use when asked to learn, review, tune or evaluate how comics are cut into panels, or to train a panel detector from the cut dataset.
---

# Learn Dicky's panel-cutting style

PanelFlow records every manual cut. This skill turns that record into a better
auto-cutter. Work in this repository.

## Where the data is

- Desktop app: `Documents/PanelFlow/cut-dataset/` on Dicky's PC
  (the "Folder Dataset" button in the **Belajar Gaya Potong** dialog opens it).
  - `cuts.jsonl`: one JSON line per page per save. Fields: `pageFile`,
    `pageWidth`, `pageHeight`, `category` (Manga/Manhwa/Manhua), `titleName`,
    `chapterName`, `pageIndex`, `mode` (full/append/single), `boxes`
    (`{x,y,w,h,order}` normalised 0..1, `order` = reading order),
    `suggestion` (`{source, boxes}` that he started from, or null) and
    `editStats` (`kept/adjusted/added/removed` vs that suggestion).
  - `pages/<sha1>.<ext>`: the page images.
  - `style-profile.json`: the trained style (see below).
- The newest record for a page is the truth (`latestPerPage`). `single` mode
  records are not used for training.
- Web version: same records in IndexedDB `panelflow_cuts` (no files).

If the dataset is on Dicky's computer, ask for that folder (read access) and
work on a copy; never edit `cuts.jsonl` in place.

## Steps

1. **Summarise**: `npm run cuts:analyze -- --dir <dataset>` (add `--json` for
   machine-readable output). Note panels per page, width/height fractions,
   reading direction, long-strip share per category, and the correction stats
   per suggestion source. High `added`/`removed` = the cutter splits or merges
   wrongly; high `adjusted` = the edges/padding are off.
2. **Look at the worst pages**: for records with a suggestion, compute
   `pageScore(suggestion.boxes, boxes)` (in `src/services/cutLearning.ts`) and
   open the lowest-scoring page images with the boxes drawn on them. Describe
   the pattern in plain words (e.g. "he keeps the speech bubble that hangs
   outside the panel", "he merges a tall webtoon scene into one panel").
3. **Tune the offline cutter** in `src/services/cutLearning.ts`:
   - `GRID` holds the parameter ranges searched by `trainCutStyle`. Widen a
     range if the best value sits on its edge in `style-profile.json`.
   - `cutWithIntegral` / `xyCut` is the gutter (XY-cut) algorithm. Add a new
     behaviour as a new parameter with a grid range, so training decides
     whether Dicky's data wants it, instead of hard-coding it.
   - Padding and reading direction are learned from the data; do not
     hard-code them.
4. **Check** with the self-test (synthetic pages; must print `RESULT PASS`):
   `npx vite --port 5199` then open
   `http://localhost:5199/tests/cut-learning.selftest.html`.
   When real data is available, also hold out the newest 20% of pages, train
   on the rest, and report held-out score vs. `baselineScore`. Only keep a
   change that raises the held-out score.
5. **Few-shot AI path**: `detectPanelsInMyStyle` in `src/services/gemini.ts`
   sends recent example pages + boxes + style notes to Gemini. Improve the
   prompt with the patterns found in step 2.
6. **When there are ~300+ pages**, export YOLO data
   (`npm run cuts:export-yolo -- --out <folder>` or the "Ekspor YOLO" button)
   and suggest fine-tuning a small detector (e.g. `yolo11n`, imgsz 1024). A
   trained ONNX model could later replace the XY-cut step in
   `suggestCutsLocal`.

## Report back

Tell Dicky, in Indonesian and in plain words: how many pages were used, the
score before and after (as %), the 2-3 style patterns you found, and what you
changed. Open a pull request for code changes.
