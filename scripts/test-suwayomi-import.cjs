// Self-test for electron/lib/suwayomiImport.cjs on a throwaway folder: node scripts/test-suwayomi-import.cjs
const fs=require('fs'),path=require('path'),assert=require('assert');
const S=require('../electron/lib/suwayomiImport.cjs');
const T=fs.mkdtempSync(path.join(require('os').tmpdir(),'pf-suwa-'));
const root=path.join(T,'PanelFlow'), dl=path.join(T,'Suwayomi','data','downloads');
const mk=(d,fs_)=>{fs.mkdirSync(d,{recursive:true});for(const [n,c] of Object.entries(fs_))fs.writeFileSync(path.join(d,n),c);};
const old=Date.now()-60000, setOld=(d)=>{for(const f of fs.readdirSync(d)){fs.utimesSync(path.join(d,f),old/1000,old/1000)};fs.utimesSync(d,old/1000,old/1000)};
const m=path.join(dl,'mangas','Asura Scans (EN)');
mk(path.join(m,'A Cadet_!','Chapter 1'),{'001.webp':'a','002.webp':'b','010.webp':'c','ComicInfo.xml':'<ComicInfo><Series>A Cadet?!</Series><Genre>Action, Manhwa</Genre></ComicInfo>'}); setOld(path.join(m,'A Cadet_!','Chapter 1'));
mk(path.join(m,'A Cadet_!','Asura Scans_Chapter 2'),{'001.jpg':'x'}); setOld(path.join(m,'A Cadet_!','Asura Scans_Chapter 2'));
mk(path.join(m,'A Cadet_!','Chapter 3_tmp'),{'001.jpg':'x'});
mk(path.join(m,'A Cadet_!','Chapter 4'),{'001.jpg':'fresh'});
mk(path.join(m,'Known Title','Chapter 5'),{'001.png':'p'}); setOld(path.join(m,'Known Title','Chapter 5'));
fs.mkdirSync(path.join(root,'Panels','Manga','Known Title'),{recursive:true});
fs.mkdirSync(path.join(m,'Zip Title'),{recursive:true});
const cbz=path.join(m,'Zip Title','Chapter 9.cbz');
require('child_process').execFileSync('python3',['-I','-c',"import zipfile,sys;z=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED);z.writestr('02.png','two'*50);z.writestr('01.png','one'*50);z.writestr('ComicInfo.xml','x');z.close()",cbz]);
fs.utimesSync(cbz,old/1000,old/1000);
assert.equal(S.guessDownloadsDir(root), path.join(T,'Suwayomi','data','downloads','mangas'));
let r=S.importNew({root,downloads:dl,kategori:'Manhwa',limit:2});
console.log(r.imported.map(x=>x.kategori+'/'+x.judul+'/'+x.chapter), r.more);
let r2=S.importNew({root,downloads:dl,kategori:'Manhwa'});
console.log(r2.imported.map(x=>x.kategori+'/'+x.judul+'/'+x.chapter), 'waiting',r2.waiting, r2.errors);
const ls=(d)=>fs.readdirSync(d).sort();
console.log(ls(path.join(root,'Panels','Manhwa','A Cadet_!','Chapter 1','Asli')));
console.log(ls(path.join(root,'Panels','Manhwa','A Cadet_!','Chapter 2','Asli')));
console.log(ls(path.join(root,'Panels','Manga','Known Title','Chapter 5','Asli')));
const z=path.join(root,'Panels','Manhwa','Zip Title','Chapter 9','Asli'); console.log(ls(z), fs.readFileSync(path.join(z,'page-01.png'),'utf8').slice(0,6));
fs.rmSync(path.join(root,'Panels','Manhwa','A Cadet_!','Chapter 1'),{recursive:true});
let r3=S.importNew({root,downloads:dl}); console.log('again', r3.imported.length, 'pending', S.pendingCount(root,dl));
setOld(path.join(m,'A Cadet_!','Chapter 4')); console.log('skip', S.markAllSeen(root,dl), S.pendingCount(root,dl));

// ---- follows moves: title moved to another Kategori and renamed keeps getting new chapters
{
  const { followMoves } = require('../electron/lib/followMoves.cjs');
  const P = path.join(root, 'Panels');
  // Dicky moves "A Cadet_!" from Manhwa to Manhua and renames it
  fs.mkdirSync(path.join(P, 'Manhua'), { recursive: true });
  fs.renameSync(path.join(P, 'Manhwa', 'A Cadet_!'), path.join(P, 'Manhua', 'Cadet Prophet'));
  // Teks of the old place and a voice for it
  mk(path.join(root, 'Teks', 'Manhwa', 'Zip Title', 'Chapter 9'), { '01.txt': 'halo' });
  fs.mkdirSync(path.join(P, 'Manga'), { recursive: true });
  fs.renameSync(path.join(P, 'Manhwa', 'Zip Title'), path.join(P, 'Manga', 'Zip Title'));
  mk(path.join(root, 'tools'), { 'suara-judul.json': JSON.stringify({ 'Manhwa/Zip Title': 'ash' }) });
  console.log('moved', followMoves(root));
  assert.ok(fs.existsSync(path.join(root, 'Teks', 'Manga', 'Zip Title', 'Chapter 9', '01.txt')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'tools', 'suara-judul.json'), 'utf8')), { 'Manga/Zip Title': 'ash' });
  mk(path.join(m, 'A Cadet_!', 'Chapter 7'), { '001.jpg': 'n' }); setOld(path.join(m, 'A Cadet_!', 'Chapter 7'));
  const r4 = S.importNew({ root, downloads: dl, kategori: 'Manhwa' });
  console.log('new chapter ->', r4.imported.map((x) => x.kategori + '/' + x.judul + '/' + x.chapter));
  assert.equal(r4.imported[0].kategori + '/' + r4.imported[0].judul, 'Manhua/Cadet Prophet');
  // conf-driven downloads dir
  const sw = path.join(T, 'Suwayomi', 'data');
  const other = path.join(T, 'Elsewhere', 'dl');
  fs.mkdirSync(path.join(other, 'mangas'), { recursive: true });
  fs.writeFileSync(path.join(sw, 'server.conf'), `server.downloadsPath = "${other.replace(/\\/g, '\\\\')}"\n`);
  assert.equal(S.resolveDownloadsDir(root, null).dir, other);
  assert.equal(S.resolveDownloadsDir(root, path.join(T, 'gone')).dir, other);
  fs.writeFileSync(path.join(sw, 'server.conf'), 'server.downloadsPath = ""\n');
  assert.equal(S.resolveDownloadsDir(root, null).dir, path.join(sw, 'downloads'));
  console.log('ok: moves followed, downloads dir read from server.conf');
}
assert.equal(S.mangasDir(path.join(T, 'x', 'downloads', 'mangas', 'Asura', 'Title')), path.join(T, 'x', 'downloads', 'mangas'));
console.log('ok: title folder picked by mistake -> mangas');
