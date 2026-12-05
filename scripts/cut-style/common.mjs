// Finds the cut dataset folder: --dir <path>, PANELFLOW_DATASET, or the
// desktop app's default (Documents/PanelFlow/cut-dataset).
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function datasetDir(argv = process.argv.slice(2)) {
  const i = argv.indexOf('--dir');
  if (i >= 0 && argv[i + 1]) return path.resolve(argv[i + 1]);
  if (process.env.PANELFLOW_DATASET) return path.resolve(process.env.PANELFLOW_DATASET);
  const candidates = [
    path.join(os.homedir(), 'Documents', 'PanelFlow', 'cut-dataset'),
    path.join(os.homedir(), 'OneDrive', 'Documents', 'PanelFlow', 'cut-dataset'),
    path.join(os.homedir(), 'PanelFlow', 'cut-dataset'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}
