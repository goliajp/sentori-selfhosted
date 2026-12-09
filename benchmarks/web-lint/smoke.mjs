import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import{join,resolve}from'node:path';import{spawnSync}from'node:child_process';
const root=mkdtempSync(join(tmpdir(),'sentori-tools-smoke-'));
writeFileSync(join(root,'package.json'),'{"type":"module"}');
writeFileSync(join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{strict:true,target:'ESNext',module:'ESNext',moduleResolution:'Bundler',noEmit:true,allowJs:true,checkJs:true,moduleDetection:'force',skipLibCheck:true},include:['**/*.ts','**/*.js']}));
writeFileSync(join(root,'test.ts'),'export async function load(){return 1};load();\nasync function returnsPromise():Promise<string>{return "value";} returnsPromise().then(()=>{});\nconst p=Promise.resolve(1);p;');
symlinkSync(resolve('benchmarks/web-lint/tools/modern/node_modules'),join(root,'node_modules'),'dir');
try{for(const [label,tool,configuration] of [['sentori','sentori','strong'],['eslint','eslint','strong'],['oxlint','oxlint','strong'],['oxlint-maximal','oxlint','maximal'],['biome','biome','strong']]){
 const r=spawnSync(process.execPath,['benchmarks/web-lint/worker.mjs',tool],{input:JSON.stringify({root,files:['test.ts'],profile:'javascript',configuration,...(tool==='sentori'?{typeAware:true}:{})}),encoding:'utf8',maxBuffer:16*1024*1024,timeout:120_000});
 assert.equal(r.status,0,r.stderr);const rules=JSON.parse(r.stdout).diagnostics.map(d=>d.rule);assert.equal(rules.filter(name=>name.includes('no-floating-promises')||name.endsWith('/noFloatingPromises')).length,3,label+' did not activate all three Promise controls');console.log(label,JSON.stringify(rules));
}}finally{rmSync(root,{recursive:true,force:true});}
