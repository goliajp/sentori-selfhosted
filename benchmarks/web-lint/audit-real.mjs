// Diagnostic audit only. Shared-runner wall times are deliberately not reported.
import{readdirSync,readFileSync,writeFileSync,mkdirSync,existsSync}from'node:fs';import{resolve,join}from'node:path';import{spawnSync}from'node:child_process';
const root=resolve('webapp'),output=resolve('output/web-lint-comparison/real-project-audit');mkdirSync(output,{recursive:true});
function walk(path,prefix=''){return readdirSync(path,{withFileTypes:true}).flatMap(e=>e.isDirectory()&&!['__tests__','node_modules'].includes(e.name)?walk(join(path,e.name),prefix+e.name+'/'):e.isFile()&&/\.(?:[cm]?[jt]s|[jt]sx)$/.test(e.name)&&!/(?:\.test\.[jt]sx?|\.d\.ts)$/.test(e.name)?[prefix+e.name]:[]);}
const files=walk(join(root,'src'),'src/').sort(),results=[];
for(const [name,entry,typeAware]of [['released',resolve('output/comparison-before/src/main.mjs'),false],['current',resolve('sdk/cli/analyzers/web/src/main.mjs'),false],['typed',resolve('sdk/cli/analyzers/web/src/main.mjs'),true],['js-compiler-reference',resolve('output/comparison-js75/src/main.mjs'),false]]){
 if(!existsSync(entry))continue;
 const r=spawnSync(process.execPath,[entry],{cwd:root,input:JSON.stringify({version:1,files,projects:[{path:'**',framework:'react'}],typeAware}),encoding:'utf8',maxBuffer:64*1024*1024,timeout:180_000});
 if(r.status!==0)throw Error(name+': '+r.stderr);const report=JSON.parse(r.stdout);writeFileSync(join(output,name+'.json'),JSON.stringify(report,null,2)+'\n');const byRule={};for(const d of report.diagnostics)byRule[d.rule]=(byRule[d.rule]??0)+1;results.push({name,files:files.length,diagnostics:report.diagnostics.length,byRule});
}
writeFileSync(join(output,'summary.json'),JSON.stringify(results,null,2)+'\n');console.log(JSON.stringify(results));
