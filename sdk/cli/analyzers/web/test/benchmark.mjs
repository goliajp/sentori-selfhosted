// Run only under bench-lock bench on an otherwise idle runner.
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir,loadavg,cpus} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {catalog} from '../src/catalog.mjs';
const entry=fileURLToPath(new URL('../src/main.mjs',import.meta.url));
const directory=mkdtempSync(join(tmpdir(),'sentori-web-bench-'));
const output=resolve(process.argv[2]??'web-benchmark.json');
const samples=[];
function file(path,source){mkdirSync(dirname(join(directory,path)),{recursive:true});writeFileSync(join(directory,path),source);}
function execute(command,args,input) {
 const begin=performance.now();
 const r=spawnSync(command,args,{cwd:directory,input,encoding:'utf8',timeout:120_000,maxBuffer:64*1024*1024});
 const ms=performance.now()-begin;
 assert.equal(r.status,0,r.stderr||r.stdout);return {ms,data:JSON.parse(r.stdout)};
}
const plain=[];for(let i=0;i<1000;i++){const name=`plain/file${i}.js`;plain.push(name);file(name,Array.from({length:20},(_,j)=>`export function sum${j}(value) { const mapped = value.map(n => n * 2); return mapped.reduce((a,b)=>a+b,0); }`).join('\n'));}
const mixed=[...plain];
for(let i=0;i<100;i++) {
 for(const [path,source] of [
  [`react/App${i}.tsx`,'import {useEffect} from "react";export function App({name}:{name:string}){useEffect(()=>{},[]);return <div>{name}</div>}'],
  [`vue/App${i}.vue`,'<script setup lang="ts">defineProps<{name:string}>()</script><template><div v-for="n in [1,2]" :key="n">{{name}} {{n}}</div></template>'],
  [`solid/App${i}.tsx`,'export function App(props:{name:string}){return <div>{props.name}</div>}'],
  [`preact/App${i}.tsx`,'import {useEffect} from "preact/hooks";export function App(){useEffect(()=>{},[]);return <div class="item"/>}'],
  [`uni/App${i}.vue`,'<script setup lang="ts">\n// #ifdef H5\nconst label = "web";\n// #endif\n// #ifdef MP-WEIXIN\nconst label = "mini";\n// #endif\n</script><template><view>{{label}}</view></template>'],
  [`mini/Page${i}.js`,'Page({data:{count:0},onLoad(){this.setData({count:1})}});'],
  [`mini/Page${i}.wxml`,'<view wx:for="{{items}}" wx:key="id">{{item.name}}</view>'],
 ]){mixed.push(path);file(path,source);}
}
const projects=[{path:'react/**',framework:'react'},{path:'vue/**',framework:'vue'},{path:'solid/**',framework:'solid'},{path:'preact/**',framework:'preact'},{path:'uni/**',framework:'uniapp'},{path:'mini/**',framework:'wechat'}];
const request={version:1,files:mixed,projects,threads:2};
const baseline=fileURLToPath(new URL('./eslint-baseline.mjs',import.meta.url));
function run(name,files,options={}) {
 const before=loadavg()[0];const r=execute(process.execPath,[entry],JSON.stringify({...request,files,...options}));
 const after=loadavg()[0];assert.equal(r.data.diagnostics.length,0,JSON.stringify(r.data.diagnostics.slice(0,5)));
 samples.push({name,ms:r.ms,files:files.length,cacheHits:r.data.stats.cacheHits,loadBefore:before,loadAfter:after});
}
try {
 const initial=loadavg()[0];assert(initial<1,`Runner is not idle: load1=${initial}`);
 for(let i=0;i<3;i++)run('plain-native',plain);
 for(let i=0;i<3;i++) {
  const before=loadavg()[0];const r=execute(process.execPath,[baseline],JSON.stringify({files:plain,rules:catalog.filter(r=>r.engine==='oxlint'&&!r.name.includes('/')).map(r=>r.name)}));
  assert.equal(r.data.findings,0);samples.push({name:'plain-eslint-same-core-rules',ms:r.ms,files:plain.length,loadBefore:before,loadAfter:loadavg()[0]});
 }
 for(let i=0;i<3;i++)run('mixed-full',mixed);
 run('mixed-cache-fill',mixed,{cache:join(directory,'cache')});
 for(let i=0;i<3;i++)run('mixed-cache-hit',mixed,{cache:join(directory,'cache')});
 file('plain/file0.js',readFileSync(join(directory,'plain/file0.js'),'utf8')+'\nexport const changed = true;');
 run('mixed-one-file-change',mixed,{cache:join(directory,'cache')});
 const peak=Math.max(...samples.flatMap(s=>[s.loadBefore,s.loadAfter]));
 const medians=Object.fromEntries([...new Set(samples.map(s=>s.name))].map(name=>{const values=samples.filter(s=>s.name===name).map(s=>s.ms).sort((a,b)=>a-b);return [name,values[Math.floor(values.length/2)]];}));
 const report={valid:peak<3,architecture:process.arch,node:process.versions.node,cpu:cpus()[0].model,cores:cpus().length,
  initialLoad:initial,maxSampledLoad:peak,samples,mediansMs:medians,plainSpeedup:medians['plain-eslint-same-core-rules']/medians['plain-native'],
  notes:'Wall time includes analyzer startup. Plain comparison uses the same 21 core rules; mixed coverage adds framework/template checks. Cache-hit and one-file-change runs still read and hash every selected source. Load sampled at both ends of every run.'};
 mkdirSync(dirname(output),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));assert(report.valid,'Benchmark contaminated by load');
}finally{rmSync(directory,{recursive:true,force:true});}
