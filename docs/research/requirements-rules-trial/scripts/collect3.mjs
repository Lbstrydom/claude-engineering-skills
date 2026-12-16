import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
import crypto from 'node:crypto';
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const groups=J('groups.json');const h=x=>crypto.createHash('sha1').update('q3'+JSON.stringify(x)).digest('hex');
const nu=[];let cost=0,adj=0,off=0,sh=0,ins=0,miss=[],cap=0;const v={};
for(let r=1;r<=4;r++)for(let g=1;g<=7;g++){const f=`results/allw-r${r}-g${g}.json`;if(!fs.existsSync(f)){miss.push(f);continue}const j=J(f);cost+=j._usage?.costUsd??j._usage?.cost_usd;v[j.verdict]=(v[j.verdict]||0)+1;sh+=j._requirementsRubric.shown;ins+=j._requirementsRubric.inScope;if(j._requirementsRubric.omitted)cap++;
 for(const x of j.findings){if(/ADJACENCY_INCOMPLETE/.test(x.detail)){adj++;continue}const b=[x._primaryFile,x.section,...(x.affectedFiles||[]),x.detail].join(' ');if(!groups[g-1].some(p=>b.includes(p)||b.includes(p.split('/').pop()))){off++;continue}nu.push({arm:'allw',rep:r,group:g,file:x._primaryFile||x.section,severity:x.severity,detail:x.detail})}}
const old=J('grade-key2.json').filter(x=>x.arm==='all'&&!x.oldN).map(x=>({...x,h:h(x)})).sort((a,b)=>a.h<b.h?-1:1).slice(0,80);
const q=[...nu,...old.map(({h,n,...x})=>({...x,oldN:n}))].sort((a,b)=>a.group-b.group||(h(a)<h(b)?-1:1)).map((x,i)=>({...x,n:i+1}));
fs.writeFileSync('grade-key3.json',JSON.stringify(q));
const red=s=>(s||'').replace(/(,? ?(this |which )?(violat|break|contradict)\w* )?(the )?(requirement |invariant )?REQ-[a-z]+-[0-9a-f]+/gi,'');
fs.mkdirSync('grade3',{recursive:true});for(let g=1;g<=7;g++)fs.writeFileSync(`grade3/g${g}.json`,JSON.stringify(q.filter(x=>x.group===g).map(x=>({n:x.n,file:x.file,severity:x.severity,detail:red(x.detail)})),null,1));
console.log({miss,cost,v,adj,off,shown:sh,inScope:ins,capped:cap,nu:nu.length,q:q.length});
