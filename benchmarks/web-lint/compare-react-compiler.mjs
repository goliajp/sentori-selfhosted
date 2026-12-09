// Compare the stable native React Compiler port with the maintained JS reference.
// Upstream fixture annotations are not evaluated as configuration.
import{readFileSync,writeFileSync,mkdirSync,copyFileSync,readdirSync,symlinkSync,existsSync}from'node:fs';import{resolve,join}from'node:path';import{createHash}from'node:crypto';import{spawnSync}from'node:child_process';import{createRequire}from'node:module';
const base=resolve('output/lint-upstreams/eslint-plugin-react-hooks/compiler/packages/babel-plugin-react-compiler/src/__tests__/fixtures/compiler'),out=resolve('output/web-lint-comparison/react-compiler'),snapshot=resolve('output/comparison-native75');mkdirSync(out,{recursive:true});mkdirSync(join(snapshot,'src'),{recursive:true});
for(const f of readdirSync('sdk/cli/analyzers/web/src').filter(f=>f.endsWith('.mjs')))copyFileSync(join('sdk/cli/analyzers/web/src',f),join(snapshot,'src',f));
copyFileSync('sdk/cli/analyzers/web/package.json',join(snapshot,'package.json'));
writeFileSync(join(snapshot,'src/catalog.mjs'),readFileSync(join(snapshot,'src/catalog.mjs'),'utf8')+'\nfor(const r of catalog)if(["HOOK003","HOOK004"].includes(r.id)){r.engine="oxlint";r.engineRule="react/"+r.name;}\n');
if(!existsSync(join(snapshot,'node_modules')))symlinkSync('../../sdk/cli/analyzers/web/node_modules',join(snapshot,'node_modules'),'dir');
const require=createRequire(new URL('../../sdk/cli/analyzers/web/package.json',import.meta.url)),{parse}=require('@babel/parser');
let cases=[],excluded=[];
if(process.argv.includes('--prepared'))({cases,excluded}=JSON.parse(readFileSync(join(out,'cases.json'),'utf8')));
else for(const f of readdirSync(base).filter(f=>/\.js$/.test(f)&&/mutat|set.state|immutab/i.test(f)).sort()){
 const code=readFileSync(join(base,f),'utf8');try{parse(code,{sourceType:'unambiguous',plugins:['jsx']});}catch{excluded.push({file:f,reason:'Flow or fixture syntax outside documented JS/TS syntax'});continue;}
 const filename=f.replaceAll('.','_')+'.jsx';writeFileSync(join(out,filename),code);cases.push({source:f,file:filename,sha256:createHash('sha256').update(code).digest('hex'),sourceCommit:'1ddff43c41147b880c22eb363e07aade5a71c5d9'});
}
writeFileSync(join(out,'cases.json'),JSON.stringify({cases,excluded},null,2)+'\n');
if(process.argv.includes('--prepare-only')){console.log(cases.length+' React Compiler fixtures prepared');process.exit(0);}
writeFileSync(join(out,'package.json'),'{"type":"module"}');const referenceSnapshot=resolve('output/comparison-js75');mkdirSync(join(referenceSnapshot,'src'),{recursive:true});
for(const f of readdirSync('sdk/cli/analyzers/web/src').filter(f=>f.endsWith('.mjs')))copyFileSync(join('sdk/cli/analyzers/web/src',f),join(referenceSnapshot,'src',f));
copyFileSync('sdk/cli/analyzers/web/package.json',join(referenceSnapshot,'package.json'));
writeFileSync(join(referenceSnapshot,'src/catalog.mjs'),readFileSync(join(referenceSnapshot,'src/catalog.mjs'),'utf8')+'\nfor(const r of catalog)if(["HOOK003","HOOK004"].includes(r.id)){r.engine="hooks";r.engineRule=r.name;}\n');
if(!existsSync(join(referenceSnapshot,'node_modules')))symlinkSync('../../sdk/cli/analyzers/web/node_modules',join(referenceSnapshot,'node_modules'),'dir');
const results={};
for(const [name,entry]of [['reference',join(referenceSnapshot,'src/main.mjs')],['native',join(snapshot,'src/main.mjs')]]){
 const r=spawnSync(process.execPath,[entry],{cwd:out,input:JSON.stringify({version:1,files:cases.map(c=>c.file),projects:[{path:'**',framework:'react'}]}),encoding:'utf8',maxBuffer:64*1024*1024,timeout:180_000});
 if(r.status!==0)throw Error(name+': '+r.stderr);results[name]=JSON.parse(r.stdout);
}
const outcomes=cases.map(c=>({...c,...Object.fromEntries(Object.entries(results).map(([name,r])=>[name,r.diagnostics.filter(d=>d.path===c.file&&['HOOK003','HOOK004'].includes(d.rule)).map(({rule,line,column,message})=>({rule,line,column,message}))]))}));
const differences=outcomes.filter(c=>JSON.stringify(['HOOK003','HOOK004'].map(id=>c.reference.filter(d=>d.rule===id).length))!==JSON.stringify(['HOOK003','HOOK004'].map(id=>c.native.filter(d=>d.rule===id).length)));
const knownExtras=['error.validate-object-entries-mutation.js','error.validate-object-values-mutation.js'];
const missingReferenceFindings=outcomes.filter(c=>['HOOK003','HOOK004'].some(id=>c.native.filter(d=>d.rule===id).length<c.reference.filter(d=>d.rule===id).length));
const unreviewedDifferences=differences.filter(c=>!knownExtras.includes(c.source));
writeFileSync(join(out,'parity.json'),JSON.stringify({cases:cases.length,excluded,outcomes,differences,missingReferenceFindings,adjudication:'Two native-only findings mutate props.object through Object.entries/Object.values aliases; immutable copies pass the regression fixture.'},null,2)+'\n');console.log(JSON.stringify({cases:cases.length,differences:differences.length,examples:differences.slice(0,5)}));

if(process.argv.includes('--check-native')&&(missingReferenceFindings.length||unreviewedDifferences.length))process.exitCode=1;
