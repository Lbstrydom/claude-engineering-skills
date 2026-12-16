import fs from 'node:fs';process.chdir(process.argv[2] ?? '.');// the folder holding the data files and results/
import crypto from 'node:crypto';
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));const groups=J('groups.json');
const all=[];const st={};let missing=[];
for(const a of ['none','today','refreshed'])for(let r=1;r<=4;r++)for(let g=1;g<=7;g++){
 const t=`${a}-r${r}-g${g}`;const f=`results/${t}.json`;if(!fs.existsSync(f)){missing.push(t);continue}
 const j=J(f);const s=st[a]??={n:0,cost:0,verd:{},find:0,off:0,adj:0,failed:[],stale:0,shown:0,inScope:0};
 s.n++;s.cost+=j._usage?.costUsd??j._usage?.cost_usd??0;s.verd[j.verdict]=(s.verd[j.verdict]||0)+1;
 if(j._failedPasses?.length||j.verdict==='INCOMPLETE')s.failed.push(t);
 s.shown+=j._requirementsRubric?.shown??0;s.inScope+=j._requirementsRubric?.inScope??0;
 for(const x of j.findings){s.find++;
  if(/ADJACENCY_INCOMPLETE/.test(x.detail)){s.adj++;continue}
  const blob=[x._primaryFile,x.section,...(x.affectedFiles||[]),x.detail].join(' ');
  if(!groups[g-1].some(p=>blob.includes(p)||blob.includes(p.split('/').pop()))){s.off++;continue}
  all.push({arm:a,rep:r,group:g,file:x._primaryFile||x.section,severity:x.severity,category:x.category,detail:x.detail,principle:x.principle,pass:x._pass})}
}
all.sort((p,q)=>p.group-q.group||crypto.createHash('sha1').update(JSON.stringify(p)).digest('hex').localeCompare(crypto.createHash('sha1').update(JSON.stringify(q)).digest('hex')));
fs.mkdirSync('grade',{recursive:true});
fs.writeFileSync('grade-key.json',JSON.stringify(all.map((x,i)=>({n:i+1,...x}))));
const red=s=>(s||'').replace(/[^.]*REQ-[a-z]+-[0-9a-f]+[^.]*\.?/gi,m=>m.replace(/(,? ?(this |which )?(violat|break|contradict)\w* )?(the )?(requirement |invariant )?REQ-[a-z]+-[0-9a-f]+/gi,''));
for(let g=1;g<=7;g++)fs.writeFileSync(`grade/g${g}.json`,JSON.stringify(all.map((x,i)=>({n:i+1,...x})).filter(x=>x.group===g).map(x=>({n:x.n,file:x.file,severity:x.severity,detail:red(x.detail)})),null,1));
console.log('missing',missing);console.log(JSON.stringify(st,null,1));console.log('to grade',all.length,[1,2,3,4,5,6,7].map(g=>all.filter(x=>x.group===g).length).join());
console.log('mention requirement',all.filter(x=>/REQ-|requirement|rubric|invariant/i.test(x.detail)).reduce((o,x)=>(o[x.arm]=(o[x.arm]||0)+1,o),{}));
