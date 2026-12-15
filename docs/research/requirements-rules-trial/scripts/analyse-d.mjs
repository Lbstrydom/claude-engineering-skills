import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const key=J('grade-key-d.json');
const A=new Map(J('grades-d-A.json').map(x=>[x.n,x])),B=new Map(J('grades-d-B.json').map(x=>[x.n,x]));
const weak=new Set(['d2-4','d3-3','d4-1','d4-2','d7-4']);
let same=0;const dis=[];for(const k of key){const a=A.get(k.n),b=B.get(k.n);a.verdict===b.verdict?same++:dis.push(`${k.n} ${a.verdict}/${b.verdict}`)}
console.log('agree',same,key.length,'disagree',dis.length,dis.join(', '));
const isA=(v,strict)=>v==='alarm'||(!strict&&v==='mixed');
for(const [lab,pick] of [['A',n=>A.get(n)],['B',n=>B.get(n)]])for(const strict of [true,false])for(const ex of [false,true]){
 const cnt={none:Array(21).fill(0),all:Array(21).fill(0)},dis={none:new Set(),all:new Set()};
 for(const k of key){const g=pick(k.n);if(!isA(g.verdict,strict)||(ex&&weak.has(g.change)))continue;cnt[k.arm][(k.rep-1)*7+k.group-1]++;dis[k.arm].add([k.rep,g.change].join())}
 const m=a=>cnt[a].reduce((p,q)=>p+q)/21;console.log(lab,strict?'strict':'incl mixed',ex?'without 5 weak':'all 28','alarms/audit none',m('none').toFixed(2),'all',m('all').toFixed(2),'extra',(m('all')-m('none')).toFixed(2),'| distinct changes alarmed none',dis.none.size,'all',dis.all.size,'of',(ex?23:28)*3)}
const sev={};for(const k of key)if(A.get(k.n).verdict==='alarm'&&B.get(k.n).verdict==='alarm'){const s=sev[k.arm]??={};s[k.severity]=(s[k.severity]||0)+1}console.log('both alarm, severity',sev);
const o={none:0,all:0};for(const k of key)if(A.get(k.n).verdict==='other'&&B.get(k.n).verdict==='other')o[k.arm]++;console.log('both other',o);
