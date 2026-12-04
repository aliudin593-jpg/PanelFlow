// Deep test of the PanelFlow app back end on a THROWAWAY copy (never the real Panels):
//   set ELECTRON_RUN_AS_NODE=1 & app\PanelFlow.exe tools\test\deep-test.cjs <testRoot>
// Makes <testRoot> with fake chapters + a copy of tools\, then drives the real app handlers
// (Library status, naskah read/save, voices, render merge / separate / re-run, stop, Video jadi).
const Module = require('module'); const fs = require('fs'); const path = require('path'); const zlib = require('zlib');
const HERE = path.resolve(__dirname, '..', '..');
const R = path.resolve(process.argv[2] || path.join(require('os').tmpdir(), 'pf-deeptest'));
if (path.resolve(R) === HERE) throw new Error('Pakai folder uji, bukan folder PanelFlow asli');
fs.rmSync(R, { recursive: true, force: true });
fs.cpSync(path.join(HERE, 'tools'), path.join(R, 'tools'), { recursive: true, filter: (s) => !/[\\/]test([\\/]|$)/.test(path.relative(HERE, s)) });
fs.rmSync(path.join(R, 'tools', 'suara-judul.json'), { force: true });
const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const png = (f, w, h, rgb) => { const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => rgb[i % 3])]); const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))])); };
const T = path.join(R, 'Panels', 'Manga', 'Uji Judul');
for (const ch of ['Chapter 1', 'Chapter 2']) { for (let i = 1; i <= 3; i++) png(path.join(T, ch, 'Potongan', `0${i}.png`), i === 2 ? 400 : 800, i === 2 ? 1600 : 500, [40 * i, 100, 200]); png(path.join(T, ch, 'Asli', 'page-01.png'), 800, 3000, [10, 10, 10]); }
const tdir = path.join(R, 'Teks', 'Manga', 'Uji Judul', 'Chapter 1'); fs.mkdirSync(tdir, { recursive: true });
['Pagi itu dia bangun dengan kepala berat.', 'Pedang tua itu bersinar lagi.', 'Semua dimulai dari sini.'].forEach((t, i) => fs.writeFileSync(path.join(tdir, `0${i + 1}.txt`), t));

let ready; const orig = Module._load; const ud = path.join(R, '.userdata');
Module._load = function (req, ...a) {
  if (req === 'electron') return { app: { isPackaged: false, getPath: () => ud, whenReady: () => ({ then: (f) => { ready = f; } }), on() {} }, BrowserWindow: { fromWebContents() {} }, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) }, ipcMain: { handle(n, f) { (global.H ||= {})[n] = f; } }, dialog: { showMessageBox: async () => ({ response: 0 }) }, shell: { beep() {}, trashItem: async (p) => fs.rmSync(p, { recursive: true }), openPath: async () => '', showItemInFolder() {} }, Menu: { setApplicationMenu() {} } };
  return orig.call(this, req, ...a);
};
process.env.PANELFLOW_ROOT = R;
require(path.join(HERE, 'app', 'resources', 'app', 'electron', 'main.cjs')); try { ready(); } catch {}
const H = global.H; let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log(`${cond ? 'OK  ' : 'GAGAL'} ${name}${extra ? ' - ' + extra : ''}`); };
const run = (q) => new Promise((res) => { const evs = []; const t = Date.now(); H['render:run']({ sender: { send: (_c, ev) => { evs.push(ev); if (ev.type === 'end') res({ evs, ms: Date.now() - t, ok: ev.code === 0 }); } } }, q); });
const st = () => Object.fromEntries(H['explorer:list'](null, T).folders.map((f) => [f.name, f]));
(async () => {
  let s = st(); ok('Library: status chapter', s['Chapter 1'].texts === 3 && s['Chapter 2'].texts === 0, `ch1 naskah ${s['Chapter 1'].texts}/3, ch2 ${s['Chapter 2'].texts}/3`);
  const v = await H['voices:get'](null, { titleDir: T, start: true }); ok('VoiceStudio: daftar suara', v.voices.length > 0, `${v.voices.length} suara, online=${v.online} ${v.error || ''}`);
  if (v.voices.length) ok('Suara judul disimpan', await H['voices:set'](null, { titleDir: T, voice: v.voices[v.voices.length - 1].id }));
  H['script:save'](null, { dir: path.join(T, 'Chapter 2'), texts: { '01': 'Dia berlari ke hutan, napasnya memburu.', '03': 'Lalu, sunyi.' } });
  ok('Naskah: simpan & baca lagi', H['script:get'](null, path.join(T, 'Chapter 2'), { thumbs: false }).items[0].text.startsWith('Dia berlari'));
  let r = await run({ chapters: [path.join(T, 'Chapter 1'), path.join(T, 'Chapter 2')], merge: true, outName: 'Uji 1-2' });
  ok('Render gabung 2 chapter', r.ok && fs.existsSync(path.join(R, 'Video', 'Uji 1-2.mp4')), `${(r.ms / 1000).toFixed(1)} dtk ${r.ok ? '' : r.evs.filter((e) => e.type === 'error' || /GAGAL/.test(e.text || '')).map((e) => e.text).join(' / ').slice(0, 400)}`);
  r = await run({ chapters: [path.join(T, 'Chapter 1'), path.join(T, 'Chapter 2')], merge: false });
  ok('Render terpisah per chapter', r.ok && fs.existsSync(path.join(R, 'Video', 'Uji Judul Chapter 2.mp4')), `${(r.ms / 1000).toFixed(1)} dtk`);
  s = st(); ok('Library: tanda Suara & Video', s['Chapter 1'].audio === 3 && !!s['Chapter 1'].video && s['Chapter 2'].audio === 2, `ch1 suara ${s['Chapter 1'].audio}, ch2 suara ${s['Chapter 2'].audio}`);
  const t0 = Date.now(); r = await run({ chapters: [path.join(T, 'Chapter 1')], merge: false }); ok('Render ulang memakai suara cache', r.ok, `${((Date.now() - t0) / 1000).toFixed(1)} dtk`);
  const evs = []; H['render:run']({ sender: { send: (_c, ev) => evs.push(ev) } }, { chapters: [path.join(T, 'Chapter 1'), path.join(T, 'Chapter 2')], merge: true, outName: 'stop-test' });
  let blocked = false; try { H['render:run']({ sender: { send() {} } }, { chapters: [path.join(T, 'Chapter 1')], merge: true }); } catch { blocked = true; }
  ok('Render dobel ditolak', blocked);
  await new Promise((x) => setTimeout(x, 2500)); H['agent:stop'](); await new Promise((x) => setTimeout(x, 4000));
  ok('Stop menghentikan render', evs.some((e) => e.type === 'end') && !fs.existsSync(path.join(R, 'Video', 'stop-test.mp4')));
  let ff = ''; try { ff = require('child_process').execSync('tasklist /FI "IMAGENAME eq ffmpeg.exe" /NH', { encoding: 'utf8' }); } catch {}
  ok('Tidak ada ffmpeg tertinggal', !/ffmpeg\.exe/i.test(ff));
  const vl = H['videos:list'](); ok('Video jadi: daftar', vl.length === 3, vl.map((x) => `${x.name} ${(x.size / 1e6).toFixed(1)}MB`).join(', '));
  console.log(fails ? `\n${fails} uji GAGAL` : '\nSemua uji OK'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('GAGAL fatal:', e.stack); process.exit(1); });
