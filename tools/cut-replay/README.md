# Replay test for Gaya Saya

Run inside this folder on the laptop that holds `D:/Project/PanelFlow/.belajar-potong` (read only; nothing is written there).
Needs node 23+, ffmpeg, python + numpy. Generated files are ignored by git.

1. `node mk.cjs`                        copy cutLearning.ts so node can run it
2. `node cv.mts '[{}]'`                 fair replay (models fitted without the chapter under test): score, missed panels, wrong seams
   `PROF=prof-belajar.json node cv.mts '[{}]'`   the same for the profile a press on Belajar would give (`node belajar.mts` first)
3. `node seamviz.mts`                   picture of every split in the newest chapters: look for cut heads

Refit the models in `src/services/cutModels.ts` after many new chapters:
`node belajar.mts; node rec.mts; node folds.cjs; node seam.mts; python gbm.py; python sfolds.py; python mkmodels.py; node mk.cjs`, then steps 2 and 3.
First time: steps 2 needs `guard-folds.json` and `seam-folds.json`, made by the refit line.
