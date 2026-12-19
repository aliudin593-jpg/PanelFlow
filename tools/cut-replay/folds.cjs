const fs=require('fs');const d=JSON.parse(fs.readFileSync('guard.json')).filter(x=>x.keep>=0);
function fit(X,y,wp,l2){const m=X[0].length,mu=[],sd=[];for(let j=0;j<m;j++){const v=X.map(r=>r[j]);mu[j]=v.reduce((a,b)=>a+b)/v.length;sd[j]=Math.sqrt(v.reduce((a,b)=>a+(b-mu[j])**2,0)/v.length)||1}
 const Z=X.map(r=>r.map((v,j)=>(v-mu[j])/sd[j]));const w=new Array(m+1).fill(0);for(let it=0;it<1500;it++){const g=new Array(m+1).fill(0);Z.forEach((r,i)=>{let s=w[m];for(let j=0;j<m;j++)s+=w[j]*r[j];const e=(1/(1+Math.exp(-s))-y[i])*(y[i]?wp:1);for(let j=0;j<m;j++)g[j]+=e*r[j];g[m]+=e});for(let j=0;j<=m;j++)w[j]-=1*(g[j]/Z.length+(j<m?l2*w[j]:0))}return{w,mu,sd}}
const r3=M=>({w:M.w.map(v=>+v.toFixed(3)),mu:M.mu.map(v=>+v.toFixed(4)),sd:M.sd.map(v=>+v.toFixed(4))});const out=[];
for(let f=0;f<6;f++){const t=d.filter(x=>x.c%6!==f);out.push(r3(fit(t.map(x=>x.f),t.map(x=>x.keep),1,.002)))}
fs.writeFileSync('guard-folds.json',JSON.stringify(out));fs.writeFileSync('guard-quad.json',JSON.stringify(r3(fit(d.map(x=>x.f),d.map(x=>x.keep),1,.002))));
const P=(M,f)=>{let s=M.w.at(-1);f.forEach((v,j)=>s+=M.w[j]*(v-M.mu[j])/M.sd[j]);return 1/(1+Math.exp(-s))};
for(const t of [.3,.4,.5,.6]){const s={};for(const x of d)if(P(out[x.c%6],x.f)>t){s[x.rule]??=[0,0];s[x.rule][x.keep?0:1]++}console.log(t,'[selamat, sampah ikut]',JSON.stringify(s))}
