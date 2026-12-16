import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const key=J('grade-key.json'),gr=new Map([...J('grades-a.json'),...J('grades-b.json')].map(x=>[x.n,x])),bugs=J('bugs.json');
const A=['none','today','refreshed'];const hit={};const oth={};
for(const k of key){const g=gr.get(k.n);const b=oth[k.arm]??={};b[g.verdict]=(b[g.verdict]||0)+1;if(g.verdict==='bug'){(hit[g.bug]??={});(hit[g.bug][k.arm]??=new Set()).add(k.rep)}}
const c=(b,a)=>hit[b]?.[a]?.size??0;
console.log('bug diff | none today refreshed /4');
for(const b of bugs)console.log(b.id,b.difficulty.padEnd(6),A.map(a=>c(b.id,a)).join('  '),b.file.split('/').pop());
for(const a of A){const reps=[1,2,3,4].map(r=>bugs.filter(b=>hit[b.id]?.[a]?.has(r)).length);
 console.log(a,'per rep',reps.join(),'total',reps.reduce((x,y)=>x+y),'/112','ever',bugs.filter(b=>c(b.id,a)).length,'by diff',['diff','file','intent'].map(d=>d+':'+bugs.filter(b=>b.difficulty===d).reduce((s,b)=>s+c(b.id,a),0)+'/'+4*bugs.filter(b=>b.difficulty===d).length).join(' '),JSON.stringify(oth[a]))}
// bug-clustered bootstrap + sign-flip
let s=7;const rnd=()=>(s=(s*1103515245+12345)%2147483648)/2147483648;
for(const[x,y]of[['none','today'],['none','refreshed'],['today','refreshed']]){const d=bugs.map(b=>(c(b.id,y)-c(b.id,x))/4);const m=d.reduce((p,q)=>p+q)/28;const bs=[];let ext=0;for(let i=0;i<20000;i++){let t=0;for(let j=0;j<28;j++)t+=d[Math.floor(rnd()*28)];bs.push(t/28);let f=0;for(const v of d)f+=rnd()<.5?v:-v;if(Math.abs(f/28)>=Math.abs(m)-1e-9)ext++}bs.sort((p,q)=>p-q);console.log(y,'-',x,(m*100).toFixed(1)+'pp','95%',(bs[500]*100).toFixed(1),(bs[19499]*100).toFixed(1),'p',(ext/20000).toFixed(3),'up',d.filter(v=>v>0).length,'down',d.filter(v=>v<0).length)}
// did either ledger hold a rule on the bug's file, per bug
const L={today:J('ledger-today.json'),refreshed:J('ledger-refreshed.json')};
console.log('\nactive rules on file');for(const b of bugs)console.log(b.id,A.slice(1).map(a=>L[a].requirements.filter(r=>r.status==='active'&&JSON.stringify(r).includes(b.file)).length).join(' / '),'|',A.map(a=>c(b.id,a)).join(' '));
