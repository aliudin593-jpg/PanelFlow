---
name: learn-panel-cuts
description: Analyse the panel cuts Dicky made by hand in PanelFlow and improve the auto-cutter so it imitates his cutting style. Use when asked to learn, review, tune or evaluate how comics are cut into panels, or to train a panel detector from the cut dataset.
---

# Learn Dicky's panel-cutting style

PanelFlow records every manual cut. This skill turns that record into a better
auto-cutter. Work in this repository.

## Where the data is

- Desktop app: the hidden folder `<PanelFlow>\.belajar-potong\` on Dicky's PC
  (next to `Panels\`; the "Folder Dataset" button in the **Belajar Gaya Potong**
  dialog opens it). Never delete or move this folder.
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
- The cutter shows a whole chapter as one joined strip. Boxes (final and the
  Gaya Saya guess) are split back per page with `boxesPerPage` before they are
  recorded, so `boxes` and `suggestion.boxes` of a record are on the same page
  and comparable. A box that crosses a page border is kept on the page it
  overlaps most.

## Gaya Saya corrections (most valuable data)

When Dicky presses **Gaya Saya** (key `G`) and then fixes the boxes before
saving, the record holds both: `suggestion` = what Gaya Saya guessed
(`source: local-style`, or `gemini-style` for the AI button) and `boxes` = what
he kept. `editStats` says what he did: `adjusted` (edges moved), `added`
(a panel Gaya Saya missed or split differently), `removed` (a box he deleted).

- The app retrains right after a save in which he corrected a guess
  (`suggestionWasFixed`), and corrected pages count double in `trainGroup`
  (`weightOf`). Otherwise it retrains every 10 new pages.
- `datasetSummary().suggestionAccuracy` = how close the last 30 guesses were to
  his final cut; `style-profile.json` → `history[].suggestionAccuracy` shows it
  over time. Report this trend: it is the clearest sign the learning works.
- **Deleted boxes are learned separately** (`profile.reject`, see `rejectExamplesOf` / `rejects` in
  `cutLearning.ts`). Every Gaya Saya box he removed is a "delete" example, every box he kept or drew is a
  "keep" example. Each example has look features (`boxFeatures`: width, height, shape, brightness, ink,
  plain background, colour, edges) and a content hash (`boxHash`, trimmed to the content so a loosely
  boxed banner still matches). `suggestCutsLocal` drops a guessed box when its hash matches a deleted box
  (title logo, "Read at ..." scanlator banner repeat in every chapter) or when most look-alike examples
  were deleted (lone speech balloon, thin strip of an almost empty page). Deletions from older records
  stay in the model even after the page is cut again.
  `profile.rejectStats` = leave-one-page-out check: of his deletions, how many the filter removes by
  itself, and how many kept boxes it would wrongly drop (must stay ~0; if not, raise the 0.6 vote or the
  minimum of 3 deleted neighbours in `rejects`).
- The filter tunes itself (`tuneReject`): on every training it tests each deleted box against a model built
  without that page, and picks the neighbour vote and an optional "lone balloon" rule (bright centre, little
  ink, plain surroundings: `BalloonRule`) that catch the most deletions while wrongly dropping at most ~2% of
  the boxes he kept. A lone speech balloon is something he never keeps; if `rejectStats.balloonRule` is false
  while balloons still slip through, look at his kept boxes that resemble balloons (they block the rule) instead
  of forcing it on. Old profiles (`reject.v` != 2) are retrained once at app start.
- **Trim and split like Dicky** (`refineBoxes`, learned by `tuneRefine`): he keeps only the artwork. Rows
  without art (blank space, a long plain/gradient colour background, speech balloons) are cut off the ends of
  a guessed box, a long non-art stretch inside a box splits it in two, and a box taller than `maxAspect`
  box-widths is split at the quietest rows (too-long crops look bad in the video). `artMin`, `gapRun` and
  `maxAspect` are chosen on his own pages (guess vs final cut); 0 means he does not do it. `refineStats` shows
  the match before/after on his pages.
- Patterns Dicky always deletes (Dec 2026, Barbarian Chapter 4): the title logo on the first page,
  a box around only a speech balloon (he never keeps a balloon alone), narrow side strips on a mostly
  blank page, scanlator credit banners at the end. Never "fix" these by hand-coded rules; make sure
  the reject model learns them from his deletions.
- Numbers shown to Dicky must be honest: after a corrected save the app shows how much of the guess he
  kept (`correctionReport`, pooled over all boxes of the chapter) and how the new guess does on the same
  pages. `Saran tepat` is pooled over boxes too, so a few deleted boxes in a long chapter are visible.
  `profile.score` is only the gutter cutter's fit and must not be presented as "how well I learned".
- When studying, start from corrected records
  (`suggestion != null && adjusted+added+removed > 0`): each one is a concrete
  "here Gaya Saya was wrong" example. Group them by what changed (missed
  splits, merged panels, padding, speech bubbles outside the frame) before
  changing the cutter.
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
