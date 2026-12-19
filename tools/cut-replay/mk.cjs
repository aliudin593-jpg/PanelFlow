const fs=require('fs');let s=fs.readFileSync('../../src/services/cutLearning.ts','utf8').replace(/\r/g,'');
s=s.replace(/import \{ openDB[^\n]*\n/,'const openDB: any = null; type IDBPDatabase = any;\n').replace(/import \{ desktop \}[^\n]*\n/,'const desktop: any = null;\n');
const names=[...s.matchAll(/^(?:export )?(?:async )?(?:function|const) (\w+)/gm)].map(m=>m[1]);
s=s.replace("from './cutModels'","from './cutModels.ts'");fs.copyFileSync('../../src/services/cutModels.ts','cutModels.ts');
fs.writeFileSync('cl.ts',s+`\nexport const __h: any = { ${[...new Set(names)].filter(n=>!n.startsWith('__')).join(', ')} };\n`);
