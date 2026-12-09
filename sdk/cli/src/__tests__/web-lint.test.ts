import { test, expect } from 'bun:test'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, chmodSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseConfig } from '../lint/config.js'
import { validateResponse, scope, webDetails } from '../lint/report.js'
import { ruleset, webRuleset } from '../lint/rules.js'
const entry=resolve(import.meta.dir,'../../lib/index.js')
function fixture(body: (dir: string, cli: (args?: string[]) => ReturnType<typeof spawnSync>) => void) {
  const dir=mkdtempSync(join(tmpdir(),'sentori-web-cli-'))
  try {
    spawnSync('git',['init','-q',dir])
    writeFileSync(join(dir,'sentori-lint.toml'),'version = 1\nlanguages = ["web"]\ninclude = ["src/**"]\n')
    mkdirSync(join(dir,'src'))
    body(dir,(args=[])=>spawnSync('node',[entry,'lint','--format','json',...args],{cwd:dir,encoding:'utf8',timeout:30_000,maxBuffer:32*1024*1024,env:{...process.env,SENTORI_LINT_WEB:undefined}}))
  }finally{rmSync(dir,{recursive:true,force:true})}
}

test('web configuration validates languages/profiles and native policy scopes stay stable',()=>{
  const c=parseConfig('version = 1\n')
  expect(c).not.toHaveProperty('languages')
  expect(c).not.toHaveProperty('projects')
  expect(c).not.toHaveProperty('typeAware')
  expect(()=>parseConfig('version=1\ntype_aware=true')).toThrow()
  expect(()=>parseConfig('version=1\nlanguages=["web"]\ntype_aware="true"')).toThrow()
  expect(()=>parseConfig('version=1\nlanguages=["web"]\n[rules]\nTSTYPE001="error"')).toThrow()
  expect(()=>webDetails({profiles:{'a.ts':'javascript'},stats:{files:1,cacheHits:0}},['a.ts'],true)).toThrow()
  expect(scope(c)).toBe(scope({...c}))
  const web=parseConfig('version = 1\nlanguages = ["web"]\n[[project]]\npath = "apps/ui/**"\nframework = "solid"\n')
  expect(web.projects?.[0].framework).toBe('solid')
  for(const source of ['version = 1\nlanguages = ["web", "web"]','version = 1\nlanguages = ["javascript"]','version = 1\n[[project]]\npath="**"\nframework="solid"','version=1\nlanguages=["web"]\n[[project]]\npath="**"\nframework="TYPO"'])expect(()=>parseConfig(source)).toThrow()
})

test('web protocol rejects incomplete, mixed-language and mismatched responses',()=>{
  const value={version:1,ruleset:webRuleset,files:['a.js'],diagnostics:[{rule:'JS001',path:'a.js',line:1,column:1,message:'debugger'}]}
  expect(validateResponse(value,['a.js'],'web')).toHaveLength(1)
  expect(validateResponse({...value,diagnostics:[{...value.diagnostics[0],allowance:'stale cache policy',level:'off'}]},['a.js'],'web')[0]).not.toHaveProperty('allowance')
  expect(()=>validateResponse({...value,ruleset},['a.js'],'web')).toThrow()
  expect(()=>validateResponse({...value,files:[]},['a.js'],'web')).toThrow()
  expect(()=>validateResponse({...value,diagnostics:[{...value.diagnostics[0],rule:'SWCON001'}]},['a.js'],'web')).toThrow()
})

test('CLI web baseline ratchet, bounded allowances, cached policy changes and SARIF',()=>fixture((dir,cli)=>{
  writeFileSync(join(dir,'src/app.ts'),'export function compare(x: number) { return x === NaN }\n')
  const first=cli();expect(first.status).toBe(1)
  expect(JSON.parse(String(first.stdout)).language).toBe('web')
  expect(cli(['--baseline','baseline.json','--init-baseline']).status).toBe(0)
  expect(cli(['--baseline','baseline.json','--cache','cache']).status).toBe(0)
  writeFileSync(join(dir,'src/new.ts'),'export const compare = (x: number) => x === NaN\n')
  expect(cli(['--baseline','baseline.json','--cache','cache']).status).toBe(1)
  const sarif=cli(['--baseline','baseline.json','--format','sarif'])
  expect(sarif.status).toBe(1);expect(JSON.parse(String(sarif.stdout)).runs[0].results).toHaveLength(2)
  const before=readFileSync(join(dir,'baseline.json'),'utf8')
  writeFileSync(join(dir,'src/new.ts'),'export const broken = (;')
  expect(cli(['--baseline','baseline.json','--update-baseline']).status).toBe(2)
  expect(readFileSync(join(dir,'baseline.json'),'utf8')).toBe(before)
}),30_000)

test('CLI incremental scan includes untracked files and rescans on manifest/profile changes',()=>fixture((dir,cli)=>{
  writeFileSync(join(dir,'package.json'),'{"dependencies":{"solid-js":"1"}}')
  writeFileSync(join(dir,'src/App.jsx'),'import {useEffect} from "react"; function App(){if(x)useEffect(()=>{});return <div/>}')
  spawnSync('git',['add','.'],{cwd:dir});spawnSync('git',['-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','initial'],{cwd:dir})
  expect(JSON.parse(String(cli(['--changed','HEAD']).stdout)).files).toEqual([])
  writeFileSync(join(dir,'package.json'),'{"dependencies":{"react":"19"}}')
  const changed=cli(['--changed','HEAD']);expect(changed.status).toBe(1)
  expect(JSON.parse(String(changed.stdout)).results.some((r: {rule: string})=>r.rule==='HOOK001')).toBe(true)
  writeFileSync(join(dir,'src/new.js'),'debugger;')
  expect(JSON.parse(String(cli(['--changed','HEAD']).stdout)).files).toContain('src/new.js')
}),30_000)

test('changing auto-detected frameworks cannot silently erase baseline debt',()=>fixture((dir,cli)=>{
  writeFileSync(join(dir,'package.json'),'{"dependencies":{"react":"19"}}')
  writeFileSync(join(dir,'src/App.jsx'),'import {useEffect} from "react"; function App(){if(x)useEffect(()=>{});return <div/>}')
  expect(cli(['--baseline','baseline.json','--init-baseline']).status).toBe(0)
  const before=readFileSync(join(dir,'baseline.json'),'utf8')
  writeFileSync(join(dir,'package.json'),'{"dependencies":{"solid-js":"1"}}')
  const changed=cli(['--baseline','baseline.json','--update-baseline'])
  expect(changed.status).toBe(2);expect(String(changed.stderr)).toContain('framework policy changed')
  expect(readFileSync(join(dir,'baseline.json'),'utf8')).toBe(before)
}),30_000)

test('CLI refuses mixed-language fix before modifying any source',()=>fixture((dir,cli)=>{
  writeFileSync(join(dir,'src/app.js'),'debugger;')
  const result=cli(['--fix']);expect(result.status).toBe(2)
  expect(String(result.stderr)).toContain('Swift only')
  expect(readFileSync(join(dir,'src/app.js'),'utf8')).toBe('debugger;')
}))

test('large real web reports survive analyzer and CLI stdout pipes',()=>fixture((dir,cli)=>{
  writeFileSync(join(dir,'src/many.js'),Array.from({length:2000},(_,i)=>`export function compare${i}(value){return value === NaN}`).join('\n'))
  const result=cli();expect(result.status).toBe(1)
  expect(String(result.stdout).length).toBeGreaterThan(65536)
  const report=JSON.parse(String(result.stdout));expect(report.results).toHaveLength(2000)
  expect(report.results[1999].line).toBe(2000)
}),30_000)


test('type-aware CLI tracks cross-file regressions and rejects source-only incremental caches',()=>fixture((dir,cli)=>{
 writeFileSync(join(dir,'sentori-lint.toml'),'version=1\nlanguages=["web"]\ntype_aware=true\ninclude=["src/**"]\n');
 writeFileSync(join(dir,'tsconfig.json'),JSON.stringify({compilerOptions:{strict:true,target:'ESNext',module:'ESNext',moduleResolution:'Bundler',noEmit:true},include:['src/**/*.ts']}));
 writeFileSync(join(dir,'src/dep.ts'),'export function load(){return 1}');
 writeFileSync(join(dir,'src/app.ts'),'import{load}from"./dep";load();');
 writeFileSync(join(dir,'src/static.vue'),'<template><div/></template>');
 expect(cli(['--baseline','typed.json','--init-baseline']).status).toBe(0);
 const before=readFileSync(join(dir,'typed.json'),'utf8');
 writeFileSync(join(dir,'src/dep.ts'),'export async function load(){return 1}');
 const result=cli(['--baseline','typed.json']);expect(result.status).toBe(1);
 const report=JSON.parse(String(result.stdout));expect(report.results.some((d:any)=>d.rule==='TSTYPE001'&&d.path==='src/app.ts')).toBe(true);
 expect(report.web.typeAnalysis.checkedFiles.sort()).toEqual(['src/app.ts','src/dep.ts']);expect(report.web.typeAnalysis.uncheckedFiles).toEqual(['src/static.vue']);
 expect(cli(['--baseline','typed.json','--update-baseline']).status).toBe(1);expect(readFileSync(join(dir,'typed.json'),'utf8')).toBe(before);
 expect(cli(['--cache','cache']).status).toBe(2);expect(cli(['--changed','HEAD']).status).toBe(2);
}),60_000)


test('type-aware baseline refuses an imported source changed outside selected paths',()=>fixture((dir,cli)=>{
 writeFileSync(join(dir,'sentori-lint.toml'),'version=1\nlanguages=["web"]\ntype_aware=true\ninclude=["src/**"]\n');
 writeFileSync(join(dir,'outside.ts'),'export function load(){return 1}');
 writeFileSync(join(dir,'src/app.ts'),'import{load}from"../outside";load();');
 const fake=join(dir,'analyzer');
 writeFileSync(fake,`#!/usr/bin/env node
import{readFileSync,writeFileSync}from'node:fs';
const request=JSON.parse(readFileSync(0,'utf8'));
writeFileSync('outside.ts','export async function load(){return 1}');
console.log(JSON.stringify({version:1,ruleset:${JSON.stringify(webRuleset)},files:request.files,diagnostics:[],profiles:Object.fromEntries(request.files.map(p=>[p,'javascript'])),stats:{files:request.files.length,cacheHits:0},typeAnalysis:{checkedFiles:request.files,uncheckedFiles:[]}}));
`);chmodSync(fake,0o755);
 writeFileSync(join(dir,'package.json'),' {"type":"module"}');
 const result=cli(['--web-analyzer',fake,'--baseline','racy.json','--init-baseline']);
 expect(result.status).toBe(2);expect(String(result.stderr)).toContain('changed during scan');expect(existsSync(join(dir,'racy.json'))).toBe(false);
}))
