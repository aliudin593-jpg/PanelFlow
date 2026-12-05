#!/usr/bin/env node
// Export the cut dataset in YOLO format, ready to fine-tune a panel detector.
// Usage: npm run cuts:export-yolo -- --out <folder> [--dir <dataset folder>]
import path from 'node:path';
import { createRequire } from 'node:module';
import { datasetDir } from './common.mjs';

const require = createRequire(import.meta.url);
const ds = require('../../electron/lib/cutDataset.cjs');

const argv = process.argv.slice(2);
const oi = argv.indexOf('--out');
const out = path.resolve(oi >= 0 && argv[oi + 1] ? argv[oi + 1] : `panelflow-yolo-${Date.now()}`);
const n = ds.exportYolo(datasetDir(argv), out);
console.log(`${n} halaman diekspor ke ${out}`);
console.log('Latih contoh: yolo detect train data=' + path.join(out, 'data.yaml') + ' model=yolo11n.pt imgsz=1024 epochs=100');
