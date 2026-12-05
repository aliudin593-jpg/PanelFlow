// Self-test for "Pindahkan" (explorer:move in electron/main.cjs) on a throwaway folder: node scripts/test-explorer-move.cjs
const Module=require('module'),fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert');
const T=fs.mkdtempSync(path.join(os.tmpdir(),'pfmv-'));const R=path.join(T,'PanelFlow');process.env.PANELFLOW_ROOT=R;
const handlers={};
class BW{constructor(){this.webContents={setWindowOpenHandler(){},send(){}}}setMenuBarVisibility(){}loadURL(){}loadFile(){}static getAllWindows(){return[]}}
const fake={app:{isPackaged:false,getPath:(n)=>path.join(T,'ud-'+n),whenReady:()=>({then:(cb)=>cb()}),on(){}},BrowserWindow:BW,ipcMain:{handle:(n,f)=>handlers[n]=f},dialog:{},shell:{},nativeImage:{}};
const orig=Module._load;Module._load=function(r,...a){return r==='electron'?fake:orig.call(this,r,...a)};
const mk=(d,f={})=>{fs.mkdirSync(d,{recursive:true});for(const[n,c]of Object.entries(f))fs.writeFileSync(path.join(d,n),c)};
const P=path.join(R,'Panels');
mk(path.join(P,'Manhwa','Hero','Chapter 1','Asli'),{'page-01.png':'x'}); mk(path.join(P,'Manhwa','Hero'),{'.suwayomi':'{"title":"Hero"}'});
mk(path.join(P,'Manhwa','Hero','Chapter 2','Asli'),{'page-01.png':'x'});
mk(path.join(R,'Teks','Manhwa','Hero','Chapter 1'),{'01.txt':'t'}); mk(path.join(R,'Audio','Manhwa','Hero','Chapter 1'),{'01.wav':'a'});
mk(path.join(R,'tools'),{'suara-judul.json':JSON.stringify({'Manhwa/Hero':'ash'})});
mk(path.join(P,'Manga','Other','Chapter 2'));
require(path.join(__dirname,'..','electron','main.cjs'));
const mv=handlers['explorer:move'];
let r=mv(null,{dirs:[path.join(P,'Manhwa','Hero')],to:path.join(P,'Manhua')}); console.log(r);
assert.ok(fs.existsSync(path.join(P,'Manhua','Hero','.suwayomi')));
assert.ok(fs.existsSync(path.join(R,'Teks','Manhua','Hero','Chapter 1','01.txt')));
assert.ok(fs.existsSync(path.join(R,'Audio','Manhua','Hero','Chapter 1','01.wav')));
assert.deepEqual(JSON.parse(fs.readFileSync(path.join(R,'tools','suara-judul.json'))),{'Manhua/Hero':'ash'});
r=mv(null,{dirs:[path.join(P,'Manhua','Hero','Chapter 1'),path.join(P,'Manhua','Hero','Chapter 2')],to:path.join(P,'Manga','Other')}); console.log(r);
assert.equal(r.moved.length,1); assert.equal(r.skipped.length,1);
assert.ok(fs.existsSync(path.join(R,'Teks','Manga','Other','Chapter 1','01.txt')));
r=mv(null,{dirs:[path.join(P,'Manga','Other')],to:path.join(P,'Manga','Other')}); console.log(r);
r=mv(null,{dirs:[path.join(P,'Manga','Other')],to:path.join(P,'Baru Kat')}); console.log(r); assert.ok(fs.existsSync(path.join(P,'Baru Kat','Other','Chapter 1')));
try{mv(null,{dirs:[path.join(P,'Manga')],to:path.join(T,'outside')});}catch(e){console.log('outside rejected:',e.message)}
console.log('ALL OK'); process.exit(0);
