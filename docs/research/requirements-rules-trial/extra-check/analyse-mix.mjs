import fs from 'node:fs';const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const key=J('key-mix.json');
const bugs=[];for(let k=1;k<=14;k++)for(const b of J(`grade-mix/c${k}.json`).planted_bugs)bugs.push(`c${k}|${b.id}`);
const grp=b=>b.split('|')[1].split('-')[0];
for(const L of 'AB'){const g=J(`grades-mix-${L}.json`);const h={new:{},today:{}},cnt={new:{},today:{}};
for(const x of g){const s=key[x.c][x.n];cnt[s.arm][x.verdict]=(cnt[s.arm][x.verdict]||0)+1;if(x.verdict==='bug')(h[s.arm][`${x.c}|${x.bug}`]??=new Set()).add(s.rep)}
const n=(a,b)=>h[a][b]?.size||0,sum=a=>bugs.reduce((t,b)=>t+n(a,b),0);
console.log(L,'new',sum('new'),'today',sum('today'),'of',bugs.length*2,cnt);
console.log('  differ:',bugs.filter(b=>n('new',b)!==n('today',b)).map(b=>`${b.split('|')[1]} ${n('new',b)}v${n('today',b)}`).join(', '));
// seeded cluster bootstrap over bugs and over groups
let s=7;const R=()=>(s=(s*1103515245+12345)%2147483648)/2147483648;
for(const [name,cl] of [['bug',bugs.map(b=>[b])],['group',[...new Set(bugs.map(grp))].map(q=>bugs.filter(b=>grp(b)===q))]]){const o=[];for(let i=0;i<20000;i++){let d=0,m=0;for(let j=0;j<cl.length;j++)for(const b of cl[Math.floor(R()*cl.length)]){d+=n('new',b)-n('today',b);m+=2}o.push(100*d/m)}o.sort((a,b)=>a-b);console.log('  95% by',name,o[500].toFixed(1),o[19499].toFixed(1))}}
const B=new Map(J('grades-mix-B.json').map(x=>[x.c+x.n+'|',x]));console.log('agree',J('grades-mix-A.json').filter(x=>{const y=B.get(x.c+x.n+'|');return y.verdict===x.verdict&&(y.bug||'')===(x.bug||'')}).length);
