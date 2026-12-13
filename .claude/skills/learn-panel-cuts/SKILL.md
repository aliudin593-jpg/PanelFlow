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
- **Frame borders and empty boxes** (also in `refineOne`, tuned by `tuneRefine`): `lineRun` splits a box at a
  straight horizontal border/black line running across that share of its width (found on the full-size page,
  kept in `Raster.line`), because a border line means a new scene, even when both sides are colourful. A piece
  cut off by a border that holds under half the artwork of the main piece (a balloon poking over the frame, a
  black strip) is dropped, so the box stops at the frame. `minFill` / `minTones` drop boxes with little
  artwork or only a few flat tones (SFX lettering like "WHUSH" on a plain background, a balloon alone).

- **Edge model** (`trainEdges` / `adjustEdges`, `profile.edges`): learned directly from where Dicky puts the top
  and bottom of each box. Rows near his edges are described (art/streak/white/brightness outside vs inside,
  frame line) and a logistic model learns which rows he picks; a guessed box's top/bottom moves to the most
  likely row within a window. Honest check: fit on older pages, measured on his newest 25% (`edgeStats`), only
  switched on when it beats the plain guess there. This is the part that keeps improving with each save.

## Dicky's standing cut rules (check every Gaya Saya build against ALL of them)
He has had to repeat these corrections; never ship a cutter change that breaks one:
1. Keep the artwork (characters, scenery), not speech balloons: narration explains the dialogue.
2. Never keep a lone speech balloon.
3. Stop the box at the picture's frame border on every side; a balloon crossing the border stays outside.
4. Skip blank space and long plain/gradient background.
5. Split too-tall boxes the way he does (too-long crops look bad in the video).
6. A horizontal black/border line inside a long snap is a scene break: split there.
7. Drop boxes that are only SFX lettering on a plain background.
8. (App) the cutter shows Chapter · Judul · Kategori being cut, opens at 30% view, and a finished cut that is not saved yet is saved automatically before another chapter opens (never lose a cut).
9. Speed lines / streak effects above or below the art are not artwork (rows with left-right contrast but no
   up-down contrast count as art 0). A border hidden in part by a balloon still counts when it starts at a box side.
10. **Never take the scanlation site's card**: the cover/credit card (title cover + AsuraScans.com + chapter number +
    TL/PR/RD/TS + Discord, 3:2 picture, first page since Ch57) and the "Read at AsuraScans.com" end card.
    `isSiteCard` + `ADS` in `cutModels.ts`; works without training. New design of card = add its thumbnail to `ADS`
    (`tools/cut-replay/mkmodels.py`).
11. **Split a tall strip by the picture, never 50:50 and never through a character's head.** `splitByPicture` takes the
    row most like the borders he draws himself (`SEAM`, fitted on his cuts); no good row = leave it whole.
12. **Never lose a whole panel.** A learned rule may only drop a box when `keepChance` (`GUARD`) says it does not look
    like a picture he keeps. Dark, pale and low-contrast panels were being dropped by `minTones`, the line rule and the
    reject model. An extra box costs him one click; a missing panel he has to notice first.
13. **The "ASURASCANS.COM" tag stamped on panels must not be in a cut** (11 Dec 2026). Same design at many sizes (25-42% of
    the width), left side, near the top or bottom edge. `findSiteMarks` (grey templates `MARKS`, one per design, all sizes, also tilted) and
    `trimSiteMarks`, the last step of `suggestCutsLocal`: the box ends just before the tag, or becomes two boxes when that
    would cost over a quarter of the picture. A new tag design = one more entry in `MARKS` in `cutModels.ts` (`tools/cut-replay/mark.ts.txt`).
    Check with `tools/cut-replay/marks.mts` (must find nothing before Ch57) and `trim.mts` (must leave 0 tags).
14. **13 Dec 2026 fixes (The Legendary Hero Ch1, all titles):**
    a. SFX lettering (MURMUR/WHISPER) on one continuous picture must not split it. A frame line that only starts at a
       box side (`lineRows`) counts only if the rest of the row is hidden by a balloon (paper-white), the line covers
       at least 55% of the width (`SIDE_LONG`), or Dicky's seam model scores a cut there (`SIDE_SEAM`). A roof or
       railing edge running out of the side of a picture is not a frame.
    b. Never a chat balloon in a cut: `trimEndLine` also stops at the frame when the strip beyond it is black-and-white
       (colour < 0.5%), the picture is coloured (> 15%), and speech balloons (`balloonShare`) cover at least 30% of that strip.
    c. A fade or a band of vertical speed lines to plain white is not a panel: `finishBoxes` drops a box whose
       artwork share (`rowArt`) is < 0.02 or whose top-to-bottom texture (`downTexture`) is < 2.5. On his saved pages
       this matched 14 of the boxes he deleted and none of the boxes he kept.
    d. A balloon inside the artwork at the top of a framed-less panel (#77 "IS SHE FROM OUR HOUSE") is NOT trimmed yet:
       every rule tried also cut balloons he kept inside Barbarian panels. The tall-panel split point there is right.
    Replay: `tools/cut-replay/full.mts` (all pages, per title, before/after per page). 13 Dec: 0.8030 -> 0.8066, 41 pages
    better, 9 slightly worse (max -0.03, balloons he had kept past a frame).
15. **13 Dec 2026, evening: The Legendary Hero Ch1-12 (borderless art) learned delete model.** On this title Dicky
    deleted ~19% of Gaya Saya boxes (Barbarian ~8%): balloons over background art, SFX-only strips, dark/blank strips,
    and he trims fades/balloons above and below the picture. `dropLearned` (last step of `suggestCutsLocal`) scores every
    finished box with gradient-boosted trees (`DROP` in cutModels.ts, fitted on 7320 boxes / 724 deleted, features
    `dropFeatures`) and drops it when score > `DROP_AT[title][0]` and the keep guard (`keepChance`) <= `[1]`. Per title:
    The Legendary Hero [0.5, 0.4], others [2, 0.2] (Barbarian loses kept panels at lower thresholds). Honest check,
    chapter-out: Legendary 0.731 -> 0.762 (58 of 219 deletions learned, 5 kept boxes wrongly dropped), Barbarian
    0.805 -> 0.809. `suggestCutsLocal` now takes the title. Tried and rejected (no gain, chapter-out): per-title retuned
    refine/edges/reject profile, balloon-end trim (`balloonsIn` is far too permissive: 2/3 of boxes "have" a balloon),
    a learned top/bottom end-trim model (+0.002), other base cut params (current ones are best for this title).
    Still open: boxes whose top/bottom include balloons or fades above borderless art (~180 boxes on this title);
    a framed inner picture on a decorated/dark background (box should snap to the inner frame).
    Rebuild the trees with the scratch scripts (dset.mts -> dropfit.py) when he has cut many more chapters.
Rules 2, 5 and 6 are preferred ON in training (`refineStats.forced`, loose balloon rule up to 4% wrong drops):
his older cuts predate some rules, so a learned 0 is only kept when the rule clearly hurts fit (> 1 point).
Verify with a synthetic page that has each case (see `__refineTest` in cutLearning.ts) and, after install,
report `refine`, `refineStats` and `rejectStats` from his real profile honestly.
- Patterns Dicky always deletes: the title logo on the first page, a lone speech balloon, narrow side strips on a
  mostly blank page. The reject model learns these. **Site cards are different**: see rule 10, they are dropped by a
  shipped rule. (This file used to say "never hand-code it, let the model learn". That is exactly why the cover came
  back at Chapter 57: the site changed its card, the model only learns when he presses Belajar, and two chapters where
  the card was saved by accident vetoed the lesson.)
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

7. **Replay before shipping** (`tools/cut-replay/README.md`): every cutter change is replayed on all his saved pages,
   with the models fitted WITHOUT the chapter under test, for his current profile AND for the profile that a press on
   Belajar would give. Report score, missed panels, wrong seams. Never ship when missed panels or wrong seams go up.

## Report back

Tell Dicky, in Indonesian and in plain words: how many pages were used, the
score before and after (as %), the 2-3 style patterns you found, and what you
changed. Open a pull request for code changes.

## Dicky's corrections, 2026-12-06 (before/after screenshots)
1. Never add blank (white/black gap) space to a box; trim to the art.
2. Do not include far-away speed lines/streaks that are not near the character.
3. Focus on the art only: stay inside the frame and never take a balloon from the neighbouring panel.
4. Boxes 3-4x the length of a normal snap are wrong: split them (long strips with several scenes).
5. Trim excess top and bottom when a box is too long.
6. Two different scenes in one box (colour/background change) must be split in two.
Use these as regression cases when tuning refine/edge rules.
