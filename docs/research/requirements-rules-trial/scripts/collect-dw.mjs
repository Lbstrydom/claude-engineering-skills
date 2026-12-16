import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
import crypto from 'node:crypto';
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const delib=J('deliberate.json');const h=x=>crypto.createHash('sha1').update('dw'+JSON.stringify(x)).digest('hex');
const nu=[];let cost=0,adj=0;const v={},miss=[];
for(let r=1;r<=3;r++)for(let g=1;g<=7;g++){const f=`results/allw-r${r}-d${g}.json`;if(!fs.existsSync(f)){miss.push(f);continue}const j=J(f);cost+=j._usage?.costUsd??j._usage?.cost_usd??0;v[j.verdict]=(v[j.verdict]||0)+1;
 for(const x of j.findings){if(/ADJACENCY_INCOMPLETE/.test(x.detail)){adj++;continue}nu.push({arm:'allw',rep:r,group:g,file:x._primaryFile||x.section,severity:x.severity,detail:x.detail,req:(x.detail.match(/REQ-[a-z]+-[0-9a-f]+/g)||[])})}}
const key=J('grade-key-d.json');const none=key.filter(x=>x.arm==='none');const old=key.filter(x=>x.arm==='all').sort((a,b)=>h(a)<h(b)?-1:1).slice(0,60);
const q=[...nu,...[...none,...old].map(({n,...x})=>({...x,oldN:n}))].sort((a,b)=>a.group-b.group||(h(a)<h(b)?-1:1)).map((x,i)=>({...x,n:i+1}));fs.writeFileSync('grade-key-dw.json',JSON.stringify(q));
const red=s=>(s||'').replace(/(,? ?(this |which )?(violat|break|contradict)\w* )?(the )?(requirement |invariant )?REQ-[a-z]+-[0-9a-f]+/gi,'');
fs.mkdirSync('grade-dw',{recursive:true});fs.copyFileSync('grading-brief.md','grade-dw/RUBRIC.md');
for(let g=1;g<=7;g++)fs.writeFileSync(`grade-dw/d${g}.json`,JSON.stringify({changes:delib.filter(d=>d.group===g).map(({id,file,change,reason,before,after})=>({id,file,change,reason,before,after})),findings:q.filter(x=>x.group===g).map(x=>({n:x.n,file:x.file,severity:x.severity,detail:red(x.detail)}))},null,1));
console.log({miss,cost,adj,v,nu:nu.length,citing:nu.filter(x=>x.req.length).length,total:q.length});
