import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';import{spawnSync}from'node:child_process';
import {catalog} from '../../sdk/cli/analyzers/web/src/catalog.mjs';
const root=resolve(process.argv[2]??'output/web-lint-comparison'),phase=process.argv[3]??'before';
const biomeMap=JSON.parse(readFileSync(new URL('./biome-eslint-map.json',import.meta.url),'utf8')).rules;
const biomeSources=JSON.parse(readFileSync(new URL('./biome-rules.json',import.meta.url),'utf8')).rules;
const prefixes={Eslint:'',EslintTypeScript:'@typescript-eslint/',EslintVue:'vue/',EslintVueJs:'vue/',EslintSolid:'solid/',EslintReact:'react/',EslintReactHooks:'react-hooks/',EslintUnicorn:'unicorn/',EslintReactXyz:'@eslint-react/'};
const aliases={};for(const rule of biomeSources)for(const source of rule.sources??[]){if(prefixes[source.kind]===undefined)continue;const key=prefixes[source.kind]+source.name;(aliases[key]??=[]).push(`lint/${rule.group}/${rule.name}`);}
const tools=(process.env.COMPARISON_TOOLS??'sentori,eslint,oxlint,biome').split(',');
const entry=process.env.SENTORI_COMPARISON_ENTRY;
const worker=resolve('benchmarks/web-lint/worker.mjs');
const reports=[];
for(const dataset of (process.env.COMPARISON_DATASETS??'human,upstream-core').split(',')){
 const cases=JSON.parse(readFileSync(join(root,dataset,'manifest.json'),'utf8'));
 for(const tool of tools){
  const configurations=dataset==='human'?['strong']:tool==='sentori'?['matched']:['matched','strong'];
  for(const configuration of configurations){
   const diagnostics=[],errors=[],unsupported=[],executions=[];
   const groups=new Map(),groupSizes=new Map();
   for(const c of cases){
    if(tool!=='sentori'&&/^(wxml|wxs)$/.test(c.extension)){unsupported.push(c.id);continue;}
    const isolate=c.id.startsWith('wxs-modern-syntax/bad')||c.id==='uni-conditional';
    const ordinal=groupSizes.get(c.root)??0;groupSizes.set(c.root,ordinal+1);
    const key=c.root+(isolate?'\0'+c.id:dataset==='upstream-framework'?'\0'+Math.floor(ordinal/64):'');if(!groups.has(key))groups.set(key,[]);groups.get(key).push(c);
   }
   for(const group of groups.values()){
    let pending=[...group],attempts=0;
    while(pending.length){
     const request={root:pending[0].root,profile:pending[0].profile,files:pending.map(c=>c.file),configuration,threads:2,...(entry?{entry}:{}),typeAware:dataset==='human'&&process.env.SENTORI_TYPE_AWARE==='1'&&pending.some(c=>/^(?:[cm]?[jt]s|[jt]sx)$/.test(c.extension))};
     const begin=performance.now();const r=spawnSync(process.execPath,[worker,tool],{input:JSON.stringify(request),encoding:'utf8',maxBuffer:128*1024*1024,timeout:300_000});
     executions.push({files:pending.length,ms:performance.now()-begin,status:r.status});
     if(r.status===0){
      const report=JSON.parse(r.stdout);diagnostics.push(...report.diagnostics.map(d=>({...d,root:request.root})));break;
     }
     // The engine fails closed on syntax. Isolate the named file for coverage;
     // preserve every failed batch and the original tool error in the report.
     const failed=pending.filter(c=>(r.stderr??'').includes(c.file));
     errors.push({caseIds:(failed.length?failed:pending).map(c=>c.id),stderr:r.stderr,status:r.status});
     if(pending.length===1){diagnostics.push({path:pending[0].file,root:pending[0].root,rule:'parse-error',message:r.stderr});break;}
     if(!failed.length||++attempts>25){unsupported.push(...pending.map(c=>c.id));break;}
     for(const c of failed)diagnostics.push({path:c.file,root:c.root,rule:'parse-error',message:r.stderr});
     pending=pending.filter(c=>!failed.includes(c));
    }
   }
   const outcomes=cases.map(c=>{
    const findings=diagnostics.filter(d=>d.root===c.root&&d.path===c.file);
    let mapped=dataset==='upstream-core'?({sentori:[c.target],eslint:[c.target],oxlint:[`eslint(${c.target})`],biome:biomeMap[c.target]??[]}[tool]):c.rules[tool]??[];
    if(tool==='biome')mapped=[...new Set([...mapped,...(dataset==='upstream-core'?[c.target]:c.rules.eslint??[]).flatMap(name=>aliases[name]??[])])];
    const detected=tool==='sentori'&&c.sentoriRuleId?findings.some(d=>d.ruleId===c.sentoriRuleId):findings.some(d=>mapped.includes(d.rule));
    const type=unsupported.includes(c.id)?'unsupported':!detected&&findings.some(d=>d.rule==='parse-error')?'rejected':detected?(c.expected?'TP':'FP'):(c.expected?'FN':'TN');
    return {id:c.id,target:c.target,expected:c.expected,detected,type,ruleIds:[...new Set(findings.map(d=>d.rule))]};
   });
   const counts={};for(const o of outcomes)counts[o.type]=(counts[o.type]??0)+1;
   const report={dataset,tool,configuration,counts,rawDiagnosticCount:diagnostics.length,outcomes,diagnostics,errors,executions};reports.push(report);
   mkdirSync(join(root,phase),{recursive:true});writeFileSync(join(root,phase,`${dataset}-${tool}-${configuration}.json`),JSON.stringify(report,null,2)+'\n');
   console.log(dataset,tool,configuration,JSON.stringify(counts),'raw',diagnostics.length,'errors',errors.length,flush());
  }
 }
}
function flush(){return '';}
writeFileSync(join(root,phase,'summary.json'),JSON.stringify(reports.map(({diagnostics,outcomes,errors,executions,...r})=>({...r,errorCount:errors.length})),null,2)+'\n');

if(process.env.REQUIRE_SENTORI_PASS==='1'&&reports.some(r=>r.tool==='sentori'&&['human','upstream-core'].includes(r.dataset)&&['FP','FN','unsupported','rejected'].some(k=>r.counts[k]>0)))process.exitCode=1;
