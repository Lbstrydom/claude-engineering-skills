import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const bugs=J('bugs.json');
const ab=new Map([...J('grades-a.json'),...J('grades-b.json')].map(x=>[x.n,x])),c=new Map(J('grades-c.json').map(x=>[x.n,x])),e=new Map(J('grades-e.json').map(x=>[x.n,x]));
const k1=J('grade-key.json'),k2=J('grade-key2.json'),k3=J('grade-key3.json');
let same=0,n=0;const dis=[];for(const k of k3)if(k.oldN){n++;const a=c.get(k.oldN),b=e.get(k.n);(a.verdict===b.verdict&&a.bug===b.bug)?same++:dis.push([k.n,a.verdict,a.bug,'->',b.verdict,b.bug].join(' '))}
console.log('agreement',same,n,dis);
const hit={},v={};const add=(k,g)=>{const o=v[k.arm]??={};o[g.verdict]=(o[g.verdict]||0)+1;if(g.verdict==='bug')((hit[g.bug]??={})[k.arm]??=new Set()).add(k.rep)};
for(const k of k1)add(k,ab.get(k.n));for(const k of k2)if(!k.oldN)add(k,c.get(k.n));for(const k of k3)if(!k.oldN)add(k,e.get(k.n));
const A=['none','today','refreshed','all','allw'],cn=(b,a)=>hit[b]?.[a]?.size??0;
for(const b of bugs)console.log(b.id,b.difficulty,A.map(a=>cn(b.id,a)).join(' '));
for(const a of A)console.log(a,[1,2,3,4].map(r=>bugs.filter(b=>hit[b.id]?.[a]?.has(r)).length).join(),'tot',bugs.reduce((s,b)=>s+cn(b.id,a),0),JSON.stringify(v[a]));
let s=7;const rnd=()=>(s=(s*1103515245+12345)%2147483648)/2147483648;
for(const[x,y]of[['all','allw'],['today','allw'],['none','allw'],['refreshed','allw']]){const d=bugs.map(b=>(cn(b.id,y)-cn(b.id,x))/4),N=28,m=d.reduce((p,q)=>p+q)/N,bs=[];let ex=0;for(let i=0;i<20000;i++){let t=0,f=0;for(let j=0;j<N;j++)t+=d[Math.floor(rnd()*N)];for(const q of d)f+=rnd()<.5?q:-q;bs.push(t/N);if(Math.abs(f/N)>=Math.abs(m)-1e-9)ex++}bs.sort((p,q)=>p-q);console.log(y,'-',x,(100*m).toFixed(1),(100*bs[500]).toFixed(1),(100*bs[19499]).toFixed(1),'p',(ex/20000).toFixed(4))}
for(const k of k3)if(!k.oldN&&['minor','false'].includes(e.get(k.n).verdict))console.log(k.n,k.arm,e.get(k.n).verdict);
