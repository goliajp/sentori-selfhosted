#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync, readdirSync, renameSync, mkdirSync } from 'node:fs';
import { resolve, relative, isAbsolute, join, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { catalog, ruleset, version } from './catalog.mjs';
import { projectResolver, frameworks } from './frameworks.mjs';
import { native, location } from './native.mjs';
import {correctionRules} from './corrections.mjs';
import {conditionalSources, targets as uniTargets} from './conditional.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const extension=/\.(?:[cm]?[jt]s|[jt]sx|vue|wxml|wxs)$/;
function glob(pattern,path) {
  let s='^';
  for(let i=0;i<pattern.length;i++) {
    if(pattern[i]==='*'&&pattern[i+1]==='*'){i++;if(pattern[i+1]==='/'){s+='(?:.*/)?';i++;}else s+='.*';}
    else if(pattern[i]==='*')s+='[^/]*';else if(pattern[i]==='?')s+='[^/]';else s+=pattern[i].replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  }
  return new RegExp(s+'$').test(path);
}
let frameworkModule,miniModule;
const framework=async()=>frameworkModule??=await import('./eslint.mjs');
const mini=async()=>miniModule??=await import('./miniapp.mjs');
function convert(messages,file,source,offset=0) {
  return messages.flatMap(message=>{
    if(message.fatal||!message.ruleId)throw Error(`${file}:${message.line??1}:${message.column??1}: ${message.message}`);
    const [engine,...rest]=message.ruleId.split('/');
    const name=rest.join('/');
    const rule=catalog.find(r=>r.engine===(engine==='sentori'?'mini':engine)&&r.engineRule===name)
      ??catalog.find(r=>r.engine==='oxlint'&&r.engineRule===message.ruleId);
    if(!rule)throw Error(`Unknown framework diagnostic: ${message.ruleId}`);
    let pos={line:message.line,column:message.column};
    if(offset) {
      const start=location(source,offset);pos={line:start.line+message.line-1,column:message.line===1?start.column+message.column-1:message.column};
    }
    return [{rule:rule.id,path:file,...pos,message:message.message}];
  });
}
async function checkFramework(source,file,profile,includeCore=false) {
  const isVue=file.endsWith('.vue'),isWxs=file.endsWith('.wxs'),isWxml=file.endsWith('.wxml');
  const isMini=['wechat','uniapp','taro'].includes(profile);
  let findings=[];
  if(isWxml) {
    const {wxml,miniPlugin,prepareMarkup}=await mini();await prepareMarkup();const {verify}=await framework();
    const result=wxml(source,file);
    findings.push(...result.findings.map(d=>({rule:d.rule,path:file,...location(source,d.offset),message:d.message})));
    for(const script of result.scripts)findings.push(...convert(await verify(script.source,file+'.wxs','wechat',miniPlugin),file,source,script.offset));
    return findings;
  }
  const corrections=correctionRules(source);
  const useFramework=corrections.length>0||isVue||isWxs||isMini||profile==='solid'||['react','preact'].includes(profile)
    ||profile==='vue';
  if(useFramework) {
    const {verify}=await framework();let custom;
    if(isVue||isWxs||isMini){const m=await mini();custom=m.miniPlugin;if(isVue)await m.prepareMarkup();}
    findings.push(...convert(await verify(source,file,profile,custom,includeCore,corrections),file,source));
  }
  // Native Oxlint honors its own inline directives. Refuse real directive
  // comments before running it; strings and regular comments are harmless.
  if(!isVue&&!isWxs&&/oxlint-(?:disable|enable)/.test(source)) {
    const {comments}=await framework();
    if(comments(source,file).some(c=>/^\s*oxlint-(?:disable|enable)\b/.test(c.value)))
      throw Error(`${file}: source suppression directives are unsupported; use a reviewed configuration allowance.`);
  }
  return findings;
}
async function main() {
  if(process.argv.slice(2).join(' ')==='--version'){console.log(`sentori-lint-web ${version} (${ruleset})`);return;}
  const request=JSON.parse(readFileSync(0,'utf8'));
  if(request.version!==1||!Array.isArray(request.files)||new Set(request.files).size!==request.files.length)throw Error('Invalid web analyzer request');
  const root=process.cwd(),projects=request.projects??[],threads=request.threads??2;
  if(!Number.isSafeInteger(threads)||threads<1||threads>8)throw Error('threads must be between 1 and 8');
  for(const project of projects)if(!frameworks.includes(project.framework)||typeof project.path!=='string'
    ||project.targets!==undefined&&(project.framework!=='uniapp'||!Array.isArray(project.targets)||!project.targets.length||project.targets.length>16||new Set(project.targets).size!==project.targets.length||project.targets.some(t=>!uniTargets.includes(t))))throw Error('Invalid framework project/target selection');
  if(request.typeAware!==undefined&&typeof request.typeAware!=='boolean')throw Error('typeAware must be a Boolean');
  if(request.typeAware&&request.cache)throw Error('Type-aware analysis requires a full uncached scan; source-only caches cannot cover imported type dependencies.');
  const resolver=projectResolver(root,projects),sources=new Map(),profiles=new Map(),targetSelections=new Map();
  for(const file of request.files) {
    const rel=relative(root,resolve(root,file));
    if(typeof file!=='string'||isAbsolute(file)||rel==='..'||rel.startsWith('..'+(process.platform==='win32'?'\\':'/'))||!extension.test(file))throw Error(`Invalid source path: ${file}`);
    const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(join(root,file)));
    const profile=resolver.resolve(file,glob);
    if(file.endsWith('.vue')&&!['vue','uniapp'].includes(profile))throw Error(`Vue source requires a vue or uniapp framework profile: ${file}`);
    if(/\.(?:wxml|wxs)$/.test(file)&&!['wechat','uniapp','taro'].includes(profile))throw Error(`Mini-program source requires a mini-program framework profile: ${file}`);
    sources.set(file,source);profiles.set(file,profile);
    if(profile==='uniapp')targetSelections.set(file,resolver.targets(file,glob));
  }
  const typedFiles=request.typeAware?request.files.filter(file=>/\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)):[];
  const typeConfigs=new Map();
  if(request.typeAware){
    if(!typedFiles.length)throw Error('type_aware requires at least one JavaScript/TypeScript input; Vue/WXML/WXS are not type-checked in this mode.');
    for(const file of typedFiles){let directory=dirname(join(root,file)),found;while(directory.startsWith(root)){const path=join(directory,'tsconfig.json');if(existsSync(path)){found=path;break;}if(directory===root)break;directory=dirname(directory);}if(!found)throw Error(`${file}: type-aware checks require a tsconfig.json in the project ancestry`);typeConfigs.set(found,readFileSync(found,'utf8'));}
  }
  const own=dirname(fileURLToPath(import.meta.url));
  const engineHash=hash(readdirSync(own).filter(f=>f.endsWith('.mjs')).sort().map(f=>readFileSync(join(own,f))).join('\n')
    +readFileSync(join(own,'../package.json'),'utf8')+process.versions.node);
  const cached=new Map(),pending=[],keys=new Map();
  for(const file of request.files) {
    const key=hash(engineHash+'\0'+profiles.get(file)+'\0'+JSON.stringify(targetSelections.get(file))+'\0'+file+'\0'+sources.get(file));keys.set(file,key);
    if(request.cache)try {
      const value=JSON.parse(readFileSync(join(request.cache,key+'.json'),'utf8'));
      if(value.key===key&&Array.isArray(value.diagnostics)&&value.diagnostics.every(d=>d.path===file&&catalog.some(r=>r.id===d.rule)
        &&Number.isSafeInteger(d.line)&&d.line>0&&Number.isSafeInteger(d.column)&&d.column>0&&typeof d.message==='string'
        &&(d.targets===undefined||Array.isArray(d.targets)&&d.targets.length&&new Set(d.targets).size===d.targets.length&&d.targets.every(t=>uniTargets.includes(t))))){cached.set(file,value.diagnostics);continue;}
    }catch{}
    pending.push(file);
  }
  const found=[],conditional=new Set();
  for(const file of pending) {
    const views=profiles.get(file)==='uniapp'?conditionalSources(sources.get(file),targetSelections.get(file)):undefined;
    if(!views){found.push(...await checkFramework(sources.get(file),file,profiles.get(file)));continue;}
    if(request.typeAware&&typedFiles.includes(file))throw Error(`${file}: type-aware checks cannot analyze uni-app conditional source variants; check emitted target sources separately.`);
    conditional.add(file);
    for(const view of views)try {
      if(file.endsWith('.vue')&&!view.source.replace(/<!--[\s\S]*?-->/g,'').trim())continue;
      found.push(...(await checkFramework(view.source,file,'uniapp',true)).map(d=>({...d,targets:view.targets})));
    }catch(error){throw Error(`${file} [uni-app ${view.targets.join(', ')}]: ${error.message}`);}
  }
  for(const profile of new Set(pending.map(f=>profiles.get(f)))) {
    const files=pending.filter(f=>profiles.get(f)===profile&&!conditional.has(f)&&!/\.(?:vue|wxml|wxs)$/.test(f));
    found.push(...native(root,files,profile,sources,threads).filter(d=>!correctionRules(sources.get(d.path)).includes(catalog.find(r=>r.id===d.rule).name)));
  }
  if(request.typeAware)found.push(...native(root,typedFiles,'javascript',sources,threads,true));
  for(const [path,source] of typeConfigs)if(readFileSync(path,'utf8')!==source)throw Error('TypeScript configuration changed during analysis; retry.');
  const byFile=new Map(pending.map(file=>[file,[]]));
  const seen=new Map();
  for(const d of found) {
    const key=JSON.stringify([d.path,d.rule,d.line,d.column]);
    const previous=seen.get(key);
    if(!previous){seen.set(key,d);byFile.get(d.path).push(d);}
    else if(d.targets)previous.targets=[...new Set([...(previous.targets??[]),...d.targets])];
  }
  for(const [file,source] of sources) {
    const current=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(join(root,file)));
    if(current!==source)throw Error(`Source changed during analysis: ${file}; retry.`);
  }
  for(const [file,source] of resolver.metadata)if(source===null?existsSync(join(root,file)):readFileSync(join(root,file),'utf8')!==source)throw Error(`Framework manifest changed during analysis: ${file}; retry.`);
  if(request.cache) {
    mkdirSync(request.cache,{recursive:true});
    for(const [file,diagnostics] of byFile) {
      const key=keys.get(file),path=join(request.cache,key+'.json'),tmp=path+'.'+randomUUID()+'.tmp';
      writeFileSync(tmp,JSON.stringify({key,diagnostics}));renameSync(tmp,path);
    }
  }
  const diagnostics=request.files.flatMap(file=>cached.get(file)??byFile.get(file));
  console.log(JSON.stringify({version:1,ruleset,files:request.files,diagnostics,stats:{files:request.files.length,cacheHits:cached.size},
    profiles:Object.fromEntries(profiles),...(request.typeAware?{typeAnalysis:{checkedFiles:typedFiles,uncheckedFiles:request.files.filter(file=>!typedFiles.includes(file))}}:{})}));
}
try {await main();}catch(error){console.error(`sentori-lint-web: ${error.message}`);process.exitCode=2;}
