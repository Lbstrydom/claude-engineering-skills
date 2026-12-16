import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const key=J('grade-key-dw.json');
for(const L of ['A','B']){if(!fs.existsSync(`grades-dw-${L}.json`)){console.log(L,'not done');continue}const G=new Map(J(`grades-dw-${L}.json`).map(x=>[x.n,x]));const c={};for(const k of key){const o=c[k.arm]??={};const v=G.get(k.n)?.verdict;o[v]=(o[v]||0)+1}
 const a=s=>c[s].alarm||0;console.log(L,JSON.stringify(c),'alarms/audit none',(a('none')/21).toFixed(2),'allw',(a('allw')/21).toFixed(2),'extra',((a('allw')-a('none'))/21).toFixed(2));
 console.log('  allw alarm/mixed',key.filter(k=>k.arm==='allw'&&G.get(k.n).verdict!=='other').map(k=>k.n))}
