import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const bugs=J('bugs.json');
const old=new Map([...J('grades-a.json'),...J('grades-b.json')].map(x=>[x.n,x]));const c2=new Map(J('grades-c.json').map(x=>[x.n,x]));
const k1=J('grade-key.json'),k2=J('grade-key2.json');let same=0,n=0,dis=[];
for(const k of k2)if(k.oldN){n++;const a=old.get(k.oldN),b=c2.get(k.n);(a.verdict===b.verdict&&a.bug===b.bug)?same++:dis.push([k.arm,a.verdict,a.bug,b.verdict,b.bug].join(' '))}
console.log('agreement',same,n,dis);
const A=['none','today','refreshed','all'];const hit={},v={};const add=(k,g)=>{const o=v[k.arm]??={};o[g.verdict]=(o[g.verdict]||0)+1;if(g.verdict==='bug')((hit[g.bug]??={})[k.arm]??=new Set()).add(k.rep)};
for(const k of k1)add(k,old.get(k.n));for(const k of k2)if(!k.oldN)add(k,c2.get(k.n));
const c=(b,a)=>hit[b]?.[a]?.size??0;for(const b of bugs)console.log(b.id,b.difficulty,A.map(a=>c(b.id,a)).join(' '));
for(const a of A)console.log(a,[1,2,3,4].map(r=>bugs.filter(b=>hit[b.id]?.[a]?.has(r)).length).join(),'tot',bugs.reduce((s,b)=>s+c(b.id,a),0),'ever',bugs.filter(b=>c(b.id,a)).length,['diff','file','intent'].map(d=>d+' '+bugs.filter(b=>b.difficulty===d).reduce((s,b)=>s+c(b.id,a),0)).join(' '),JSON.stringify(v[a]));
let s=7;const rnd=()=>(s=(s*1103515245+12345)%2147483648)/2147483648;
for(const[x,y,lab]of[['none','all'],['today','all'],['refreshed','all'],['refreshed','all','excl6'],['none','refreshed'],['none','today']]){const ex=new Set(['g1-2','g1-4','g2-4','g5-1','g5-3','g7-4']);const B=lab?bugs.filter(b=>!ex.has(b.id)):bugs;const N=B.length;const d=B.map(b=>(c(b.id,y)-c(b.id,x))/4);const m=d.reduce((p,q)=>p+q)/N;const bs=[];let e=0;for(let i=0;i<20000;i++){let t=0,f=0;for(let j=0;j<N;j++)t+=d[Math.floor(rnd()*N)];for(const q of d)f+=rnd()<.5?q:-q;bs.push(t/N);if(Math.abs(f/N)>=Math.abs(m)-1e-9)e++}bs.sort((p,q)=>p-q);console.log(y,'-',x,lab||'',(100*m).toFixed(1),(100*bs[500]).toFixed(1),(100*bs[19499]).toFixed(1),'p',(e/20000).toFixed(4),'up',d.filter(q=>q>0).length,'down',d.filter(q=>q<0).length)}
