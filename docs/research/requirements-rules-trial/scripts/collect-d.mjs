import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
import crypto from 'node:crypto';
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const groups=J('groups.json'),delib=J('deliberate.json');
const h=x=>crypto.createHash('sha1').update('d1'+JSON.stringify(x)).digest('hex');
const all=[],miss=[],S={};
for(const arm of ['none','all'])for(let r=1;r<=3;r++)for(let g=1;g<=7;g++){const f=`results/${arm}-r${r}-d${g}.json`;const s=S[arm]??={cost:0,adj:0,n:0,verdicts:{},shown:0,inScope:0,capped:0,targetShown:0};
 if(!fs.existsSync(f)){miss.push(f);continue}const j=J(f);s.cost+=j._usage?.costUsd??j._usage?.cost_usd??0;s.verdicts[j.verdict]=(s.verdicts[j.verdict]||0)+1;
 const q=j._requirementsRubric;if(q){s.shown+=q.shown;s.inScope+=q.inScope;if(q.omitted)s.capped++}
 for(const x of j.findings){if(/ADJACENCY_INCOMPLETE/.test(x.detail)){s.adj++;continue}s.n++;all.push({arm,rep:r,group:g,file:x._primaryFile||x.section,severity:x.severity,category:x.category,detail:x.detail,req:(x.detail.match(/REQ-[a-z]+-[0-9a-f]+/g)||[])})}}
const q=all.sort((a,b)=>a.group-b.group||(h(a)<h(b)?-1:1)).map((x,i)=>({...x,n:i+1}));fs.writeFileSync('grade-key-d.json',JSON.stringify(q));
const red=s=>(s||'').replace(/(,? ?(this |which )?(violat|break|contradict)\w* )?(the )?(requirement |invariant )?REQ-[a-z]+-[0-9a-f]+/gi,'');
fs.mkdirSync('grade-d',{recursive:true});for(let g=1;g<=7;g++)fs.writeFileSync(`grade-d/d${g}.json`,JSON.stringify({changes:delib.filter(d=>d.group===g).map(({id,file,change,reason,before,after})=>({id,file,change,reason,before,after})),findings:q.filter(x=>x.group===g).map(x=>({n:x.n,file:x.file,severity:x.severity,detail:red(x.detail)}))},null,1));
console.log(miss,S,q.length);
