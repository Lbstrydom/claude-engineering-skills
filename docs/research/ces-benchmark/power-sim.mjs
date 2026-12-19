// Detection power of the CES benchmark rule (docs/plans/ces-benchmark.md, sections C2 and C3).
// Prints the ten selected problems, then the simulated chance of a WIN for 5, 10 and all 36 problems.
// Pure calculation: no files, no network. Run: node docs/research/ces-benchmark/power-sim.mjs
import {createHash} from 'node:crypto';
const easy={cfgpipe:6,code_search:5,env_manager:5,etl_pipeline:5,l2m:5,migrate_configs:5,textdrop:6,xjq:5};
const medium={database_migration:5,dynamic_config_service_api:4,eve_jump_planner:3,eve_route_planner:3,file_query_tool:5,layered_config_synthesizer:4,log_query:5,mvvault:6,pwd_manager:5,trajectory_api:5};
const hard={dag_execution:3,metric_transform_lang:5,rejector:5,sith:6};
const seed='ces-scb-epoch-1';const h=s=>createHash('sha256').update(seed+':'+s).digest('hex');
const pick=(o,n)=>Object.keys(o).sort((a,b)=>h(a)<h(b)?-1:1).slice(0,n).map(k=>[k,o[k]]);
const sel=[...pick(easy,3),...pick(medium,4),...pick(hard,3)];console.log(sel,sel.reduce((a,x)=>a+x[1],0));
// simulation
let s=12345;const R=()=>{s|=0;s=s+0x6D2B79F5|0;let t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296};
const N=()=>Math.sqrt(-2*Math.log(1-R()))*Math.cos(2*Math.PI*R());
const lg=p=>Math.log(p/(1-p)),il=x=>1/(1+Math.exp(-x));
function p1(d){const n=d.length,o=d.reduce((a,b)=>a+b,0);let c=0;for(let m=0;m<1<<n;m++){let t=0;for(let i=0;i<n;i++)t+=m>>i&1?d[i]:-d[i];if(t>=o-1e-9)c++}return c/(1<<n)}
// base logit chosen so marginal ~0.30; problem sd 1.0 shared, problem x arm(run) sd 0.5
function power(K,delta,sims){let w=0;const b=lg(0.30)*1.15;for(let i=0;i<sims;i++){const d=K.map(k=>{const u=b+N();const pa=il(u+0.5*N()),pb=Math.min(.98,Math.max(.0,il(u+0.5*N())+delta));let x=0,y=0;for(let j=0;j<k;j++){x+=R()<pa;y+=R()<pb}return (y-x)/k});const m=d.reduce((a,c)=>a+c,0)/d.length;if(m>=.10&&p1(d)<=.05)w++}return w/sims}
const K=sel.map(x=>x[1]);for(const [nm,k] of [['5 problems',K.slice(0,5)],['10 problems',K]])for(const dl of [0,.1,.15,.2,.25,.3])console.log(nm,dl,power(k,dl,1500).toFixed(3));
// All 36 problems: 2^36 sign patterns is too many, so a one-sided t-test stands in (critical value 1.69, 35 df).
function tp(k,delta,sims){const n=k.length;let w=0;const b=lg(0.30)*1.15;for(let i=0;i<sims;i++){const d=k.map(q=>{const u=b+N();const pa=il(u+.5*N()),pb=Math.min(.98,il(u+.5*N())+delta);let x=0,y=0;for(let j=0;j<q;j++){x+=R()<pa;y+=R()<pb}return (y-x)/q});const m=d.reduce((a,c)=>a+c,0)/n,sd=Math.sqrt(d.reduce((a,c)=>a+(c-m)**2,0)/(n-1));if(m>=.10&&m/(sd/Math.sqrt(n))>=1.69)w++}return w/sims}
const c36=[6,8,5,3,5,7,4,4,5,5,6,3,4,3,6,4,4,5,8,5,4,5,8,5,5,8,6,5,8,5,7,6,8,6,5,5];for(const d of [0,.1,.15,.2])console.log('36',d,tp(c36,d,4000).toFixed(3));
