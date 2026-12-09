import {spawnSync} from 'node:child_process';
import {readFileSync,readdirSync,writeFileSync,mkdirSync} from 'node:fs';
import {loadavg} from 'node:os';
import {join,relative,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.cwd(),entry=fileURLToPath(new URL('../src/main.mjs',import.meta.url));
const files=[];
function walk(directory){for(const e of readdirSync(directory,{withFileTypes:true})){const path=join(directory,e.name);if(e.isDirectory())walk(path);else if(e.isFile()&&/\.(?:[cm]?[jt]s|[jt]sx|vue|wxml|wxs)$/.test(e.name))files.push(relative(root,path));}}
for(const path of ['webapp/src','webapp/vis/src','sdk/weapp/src'])walk(join(root,path));
files.sort();assert(files.length>100,'Real corpus unexpectedly empty');
const output=resolve(process.argv[2]??'output/web-repository-benchmark.json'),cache=output+'.cache';
const before=loadavg()[0];assert(before<1,'Runner must be idle before benchmarking');
const engineDir=dirname(entry);
const fingerprint=createHash('sha256').update(readdirSync(engineDir).filter(n=>n.endsWith('.mjs')).sort().map(n=>readFileSync(join(engineDir,n))).join('\n')).digest('hex');
const corpus=createHash('sha256');for(const file of files)corpus.update(file+'\0').update(readFileSync(file));
const runs=[];
function run(name,extra={}) {
 const loadBefore=loadavg()[0],start=performance.now();
 const r=spawnSync(process.execPath,[entry],{cwd:root,input:JSON.stringify({version:1,files,projects:[{path:'sdk/weapp/**',framework:'wechat'}],threads:2,...extra}),encoding:'utf8',maxBuffer:64*1024*1024,timeout:120_000});
 const ms=performance.now()-start;assert.equal(r.status,0,r.stderr);
 const report=JSON.parse(r.stdout);assert.equal(report.files.length,files.length);
 const counts={};for(const d of report.diagnostics)counts[d.rule]=(counts[d.rule]??0)+1;
 runs.push({name,ms,cacheHits:report.stats.cacheHits,findings:report.diagnostics.length,counts,loadBefore,loadAfter:loadavg()[0]});
}
for(let i=0;i<3;i++)run('full');
run('cache-fill',{cache});for(let i=0;i<3;i++)run('cache-hit',{cache});
const first=files.find(file=>file.endsWith('.tsx'))??files[0],original=readFileSync(first);
try{writeFileSync(first,original.toString('utf8')+'\n// benchmark content change\n');run('one-file-change',{cache});}finally{writeFileSync(first,original);}
const maxLoad=Math.max(...runs.flatMap(r=>[r.loadBefore,r.loadAfter]));
const report={valid:maxLoad<3,files:files.length,sourceRoots:['webapp/src','webapp/vis/src','sdk/weapp/src'],node:process.versions.node,architecture:process.arch,engineFingerprint:fingerprint,corpusDigest:corpus.digest('hex'),initialLoad:before,maxSampledLoad:maxLoad,runs};
mkdirSync(dirname(output),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));assert(report.valid,'Benchmark contaminated by load');
