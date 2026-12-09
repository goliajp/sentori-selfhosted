import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { catalog } from '../src/catalog.mjs';
const entry=fileURLToPath(new URL('../src/main.mjs',import.meta.url));
function fixture(files, body) {
  const root=mkdtempSync(join(tmpdir(),'sentori-web-test-'));
  try {
    for(const [file,source] of Object.entries(files)){mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),source);}
    return body(root,(options={})=>{
      const selected=Object.keys(files).filter(f=>/\.(?:[cm]?[jt]s|[jt]sx|vue|wxml|wxs)$/.test(f));
      const r=spawnSync('node',[entry],{cwd:root,input:JSON.stringify({version:1,files:selected,...options}),encoding:'utf8',timeout:30_000,maxBuffer:32*1024*1024});
      return { ...r, report:r.status===0?JSON.parse(r.stdout):undefined };
    });
  }finally{rmSync(root,{recursive:true,force:true});}
}
function ok(r){assert.equal(r.status,0,r.stderr);return r.report;}
function names(r){return ok(r).diagnostics.map(d=>catalog.find(rule=>rule.id===d.rule).name);}
const project=framework=>({projects:[{path:'**',framework}]});

test('native JavaScript/TypeScript and Unicode/CRLF locations',()=>fixture({
  'a.ts':'const emoji = "😀";\r\nconst number: number = 1; if (number === NaN) {}',
  'b.js':'const a = "😀"; debugger;',
  'c.mts':'export const value: number = 1;',
  'd.cts':'module.exports = 1;',
  'ambient.d.ts':'declare module "x" { export const value: string; }',
  'bom.js':'\ufeffdebugger;',
  'shadow.mjs':'function f(NaN,Promise,Number){return new Promise(async()=>x===NaN||x===Number.NaN)}',
  'sequence.mjs':'export const x = a => a === (f(), NaN);',
  'precision.cjs':'var x = 1230000000000000000000000.e0',
  'finally.mjs':'var foo = function() { a: while (true) try {} finally { while (true) continue a; } }',
},(_root,run)=>{
  const r=ok(run());assert(r.diagnostics.some(d=>d.rule==='JS007'&&d.path==='a.ts'&&d.line===2));
  const d=r.diagnostics.find(d=>d.rule==='JS001'&&d.path==='b.js');assert.equal(d.column,'const a = "😀"; '.length+1);
  assert.equal(r.files.length,10);assert(!r.diagnostics.some(d=>['shadow.mjs','precision.cjs'].includes(d.path)));assert(r.diagnostics.some(d=>d.rule==='JS007'&&d.path==='sequence.mjs'));assert(r.diagnostics.some(d=>d.rule==='JS015'&&d.path==='finally.mjs'));assert.equal(r.diagnostics.find(d=>d.path==='bom.js').column,1);
}));

test('React conditional hooks and list keys; Preact supports its own hooks and class prop',()=>{
  fixture({'App.jsx':'import{useMemo}from"react";export function App(props){const object={object:props.object};const values=useMemo(()=>Object.values(object),[object]);values.map(value=>{value.updated=true});return <div>{values.length}</div>}'},(_r,run)=>assert(names(run(project('react'))).includes('immutability')));
  fixture({'App.jsx':'import{useMemo}from"react";export function App(props){const object={object:props.object};const values=useMemo(()=>Object.values(object),[object]);const updated=values.map(value=>({...value,updated:true}));return <div>{updated.length}</div>}'},(_r,run)=>assert(!names(run(project('react'))).includes('immutability')));
  fixture({'App.tsx':'import{useState}from"react";export function App(props:{user:{name:string}}){const[n,setN]=useState(0);setN(1);props.user.name="new";return <><button>Save</button><a target="_blank" href="https://example.com">Link</a>{n}</>}'},(_r,run)=>{const rules=names(run(project('react')));for(const name of ['set-state-in-render','immutability','react/button-has-type','react/jsx-no-target-blank'])assert(rules.includes(name),name);});
  fixture({'a.tsx':'import {useEffect} from "react"; function App({ready}:{ready:boolean}) {if(ready)useEffect(()=>{});return [1,2].map(n=><div>{n}</div>)}'},(_r,run)=>{
    const found=names(run(project('react')));assert(found.includes('rules-of-hooks'));assert(found.includes('react/jsx-key'));
  });
  fixture({'a.jsx':'import {useEffect} from "preact/hooks"; export function App(){useEffect(()=>{},[]);return <div class="x"/>}'},(_r,run)=>assert.deepEqual(names(run(project('preact'))),[]));
});

test('Solid reactivity runs without React hook/key constraints',()=>{
  fixture({'package.json':'{"dependencies":{"solid-js":"1.9.0"}}','a.tsx':'import {createSignal} from "solid-js"; export function App(props:{name:string}) {const {name}=props;return <div>{name}</div>}'},(_r,run)=>{
    const r=ok(run());assert(r.diagnostics.some(d=>d.rule.startsWith('SOLID')));assert(!r.diagnostics.some(d=>d.rule.startsWith('REACT')||d.rule.startsWith('HOOK')));
  });
  fixture({'a.jsx':'import {createSignal} from "solid-js"; export function App(props){if(props.enabled){createSignal(1)}return <div>{props.name}</div>}'},(_r,run)=>assert(!names(run(project('solid'))).includes('rules-of-hooks')));
});

test('Vue SFC covers scripts, TS generics, template directives and reactive props',()=>{
  fixture({'component.js':'Vue.component("example",{props:["name"],created(){this.name="changed"}});'},(_r,run)=>assert(names(run(project('vue'))).includes('no-mutating-props')));
  fixture({'a.vue':'<script setup lang="ts">const {name} = defineProps<{name:string}>()</script>\r\n<template><div v-for="item in [1,2]">{{ name }} {{item}}</div></template>'},(_r,run)=>{
    const r=ok(run());assert(r.diagnostics.some(d=>d.rule===catalog.find(r=>r.name==='require-v-for-key').id&&d.line===2));
    assert(!r.diagnostics.some(d=>d.rule===catalog.find(r=>r.name==='no-setup-props-reactivity-loss').id));
  });
  fixture({'a.vue':'<script setup lang="ts">const value = <number>1;</script><template><div/></template>'},(_r,run)=>assert.deepEqual(names(run()),[]));
});

test('unsupported Vue languages/external script blocks fail explicitly',()=>{
  for(const source of ['<template lang="pug">div hi</template>','<script src="./app.js"></script><template><div/></template>','<template>{{ broken( }}</template>','<template><div></template>','<template><div/></template><template><span/></template>','<template src="./external.html"></template>'])
    fixture({'a.vue':source},(_r,run)=>{const r=run();assert.equal(r.status,2,r.stdout);assert.match(r.stderr,/Unsupported|External|Invalid|Duplicate/);});
});

test('WXML keys, exclusive conditions, inline ES5 WXS and original locations',()=>fixture({
  'booleans.wxml':'<button disabled="false"/><view wx:if="false"/><custom-widget disabled="false"/><button disabled="{{false}}"/>',
  'a.wxml':'<!-- <wxs>not script</wxs> -->\r\n<view wx:for="{{items}}" wx:key="{{item.id}}" wx:if="{{yes}}" wx:else/>\r\n<wxs module="m">var a=1<3;\n debugger; module.exports={a:a};</wxs>',
},(_r,run)=>{
  const r=ok(run());assert.equal(r.diagnostics.filter(d=>d.rule==='MINI008').length,1);assert.equal(r.diagnostics.filter(d=>d.rule==='MINI009').length,1);assert(r.diagnostics.some(d=>d.rule==='MINI005'&&d.line===2));assert(r.diagnostics.some(d=>d.rule==='MINI007'));
  assert(r.diagnostics.some(d=>d.rule==='JS001'&&d.line===4&&d.column===2));
}));

test('WXS rejects unsupported syntax and malformed templates fail closed',()=>{
  for(const [name,source] of [['a.wxs','const x = () => 1;'],['a.wxml','<view><text></view>']])fixture({[name]:source},(_r,run)=>assert.equal(run().status,2));
});

test('mini-program script checks distinguish local bindings and component state',()=>fixture({
  'a.js':'Page({onLoad(){this.data.value=1;wx.getStorageSync("x");window.x=1}}); function local(window,wx){window.x=1;wx.getStorageSync("x")}; const other={data:{},f(){this.data.value=1}};Page({f(){const obj={data:{},g(){this.data.value=1}};}});',
},(_r,run)=>{
  const r=ok(run(project('wechat')));for(const id of ['MINI001','MINI002','MINI003'])assert.equal(r.diagnostics.filter(d=>d.rule===id).length,1,id);
}));

test('universal uni-app/Taro allow browser target code',()=>{
  for(const framework of ['uniapp','taro'])fixture({'a.js':'export function browser(){return window.location.href}'},(_r,run)=>assert(!ok(run(project(framework))).diagnostics.some(d=>d.rule==='MINI001')));
  fixture({'a.js':'// #ifdef H5\nconst endpoint = "web";\n// #endif\n// #ifdef MP-WEIXIN\nconst endpoint = "wx"; const wrong = endpoint === NaN;\n// #endif\nexport {endpoint};'},(root,run)=>{
    const options={projects:[{path:'**',framework:'uniapp'}],cache:join(root,'cache')};
    const r=ok(run(options));assert(r.diagnostics.some(d=>d.rule==='JS007'&&d.line===5&&d.targets.includes('MP-WEIXIN')));
    const h5=ok(run({...options,projects:[{path:'**',framework:'uniapp',targets:['H5']}]}));assert.equal(h5.diagnostics.length,0);assert.equal(h5.stats.cacheHits,0);
  });
  fixture({'a.vue':'<!-- #ifdef H5 -->\n<template><div/></template>\n<!-- #endif -->\n<!-- #ifdef MP-WEIXIN -->\n<template><view v-for="n in [1,2]">{{n}}</view></template>\n<!-- #endif -->'},(_r,run)=>assert(ok(run(project('uniapp'))).diagnostics.some(d=>d.rule.startsWith('VUE')&&d.targets.includes('MP-WEIXIN'))));
  fixture({'a.js':'// #ifdef NEW_UNKNOWN_PLATFORM\nexport const x=1;\n// #endif'},(_r,run)=>assert.equal(run(project('uniapp')).status,2));
  fixture({'a.js':'export const text="// #ifdef H5";'},(_r,run)=>assert.equal(ok(run(project('uniapp'))).diagnostics.length,0));

});

test('monorepo package roots and explicit profiles are isolated',()=>fixture({
  'react/package.json':'{"dependencies":{"react":"19"}}','solid/package.json':'{"dependencies":{"solid-js":"1"}}',
  'react/a.jsx':'import {useEffect} from "react"; function App(){if(x)useEffect(()=>{});return <div/>}',
  'solid/a.jsx':'import {createSignal} from "solid-js";function App(props){const {name}=props;return <div>{name}</div>}',
},(_r,run)=>{const r=ok(run());assert.equal(r.profiles['react/a.jsx'],'react');assert.equal(r.profiles['solid/a.jsx'],'solid');assert(r.diagnostics.some(d=>d.rule==='HOOK001'&&d.path.startsWith('react/')));assert(!r.diagnostics.some(d=>d.rule==='HOOK001'&&d.path.startsWith('solid/')));}));

test('ambiguous JSX and conflicting project mappings require an explicit choice',()=>fixture({
  'package.json':'{"dependencies":{"react":"19","solid-js":"1"}}','a.jsx':'export const App=()=> <div/>;',
},(_r,run)=>{assert.equal(run().status,2);assert.equal(run({projects:[{path:'**',framework:'react'},{path:'*.jsx',framework:'solid'}]}).status,2);assert.equal(run(project('react')).status,0);}));

test('inline suppressions cannot hide a configured check; strings do not trigger policy',()=>{
  fixture({'App.jsx':'/* eslint-disable hooks/rules-of-hooks */ import{useState}from"react";export function App(props){if(props.ready)useState(0);return <div/>}'},(_r,run)=>assert(names(run(project('react'))).includes('rules-of-hooks')));
  fixture({'a.js':'/* eslint-disable no-debugger */ debugger;'},(_r,run)=>assert(names(run()).includes('no-debugger')));
  fixture({'a.js':'/* oxlint-disable no-debugger */ debugger;'},(_r,run)=>assert.equal(run().status,2));
  fixture({'a.js':'export const text = "oxlint-disable no-debugger";'},(_r,run)=>assert.deepEqual(names(run()),[]));
});

test('content cache invalidates source/profile changes and ignores corrupt entries',()=>fixture({
  'a.jsx':'function App(props){ const {name}=props; return <div>{name}</div> }',
},(root,run)=>{
  const options={...project('solid'),cache:join(root,'cache')};const first=ok(run(options));assert.equal(first.stats.cacheHits,0);
  const cached=ok(run(options));assert.equal(cached.stats.cacheHits,1);assert.deepEqual(cached.diagnostics,first.diagnostics);
  assert.equal(ok(run({...options,...project('react')})).stats.cacheHits,0);
  writeFileSync(join(root,'a.jsx'),'export function App(props){return <div>{props.name}</div>}');const changed=ok(run(options));assert.equal(changed.stats.cacheHits,0);assert.equal(changed.diagnostics.length,0);
  for(const name of readdirSync(options.cache))writeFileSync(join(options.cache,name),'broken');assert.equal(ok(run(options)).stats.cacheHits,0);
}));


test('type-aware rules resolve imported promises and explicitly report coverage',()=>fixture({
  'tsconfig.json':'{"compilerOptions":{"strict":true,"target":"ESNext","module":"ESNext","moduleResolution":"Bundler","noEmit":true},"include":["**/*.ts"]}',
  'lib.ts':'export async function load(){return 1}',
  'app.ts':'import{load}from"./lib";load();',
  'plain.js':'export async function loadJs(){return 1} loadJs();',
  'static.vue':'<template><div/></template>',
},(_root,run)=>{
 const report=ok(run({typeAware:true}));assert(report.diagnostics.some(d=>d.rule==='TSTYPE001'&&d.path==='app.ts'));assert(report.diagnostics.some(d=>d.rule==='TSTYPE001'&&d.path==='plain.js'));
 assert.deepEqual(report.typeAnalysis.checkedFiles,['lib.ts','app.ts','plain.js']);assert.deepEqual(report.typeAnalysis.uncheckedFiles,['static.vue']);
 assert.equal(run({typeAware:true,cache:'cache'}).status,2);
}));
