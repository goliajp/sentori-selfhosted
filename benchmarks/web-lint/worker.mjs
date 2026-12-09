import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {resolve,join,dirname,relative} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {catalog} from '../../sdk/cli/analyzers/web/src/catalog.mjs';
const request=JSON.parse(readFileSync(0,'utf8')),tool=process.argv[2],root=resolve(request.root),profile=request.profile??'javascript',strong=request.configuration!=='matched',maximal=request.configuration==='maximal';
const require=createRequire(new URL('./tools/modern/package.json',import.meta.url));
const packageRoot=name=>dirname(require.resolve(name+'/package.json'));
const biomeMap=JSON.parse(readFileSync(new URL('./biome-eslint-map.json',import.meta.url),'utf8')).rules;
let biomeConfig,toolEnvironment={};
const directory=mkdtempSync(join(tmpdir(),'sentori-compare-tool-'));
function run(executable,args,input){const r=spawnSync(executable,args,{cwd:root,input,encoding:'utf8',maxBuffer:128*1024*1024,timeout:300_000,env:{...process.env,...toolEnvironment,RAYON_NUM_THREADS:String(request.threads??2),BIOME_MAX_THREADS:String(request.threads??2),GOMAXPROCS:String(request.threads??2)}});if(r.error)throw r.error;if(![0,1].includes(r.status))throw Error(r.stderr||r.stdout||String(r.status));return r;}
try{
 let diagnostics=[],metadata={};
 if(tool==='sentori'){
  const entry=request.entry??fileURLToPath(new URL('../../sdk/cli/analyzers/web/src/main.mjs',import.meta.url));
  const report=JSON.parse(run(process.execPath,[entry],JSON.stringify({version:1,files:request.files,projects:[{path:'**',framework:profile}],threads:request.threads??2,...(request.cache?{cache:request.cache}:{}),...(request.typeAware?{typeAware:true}:{})})).stdout);
  diagnostics=report.diagnostics.map(d=>({...d,ruleId:d.rule,rule:catalog.find(r=>r.id===d.rule)?.name??d.rule}));metadata=report.stats;
 }else if(tool==='eslint'){
  const path=join(directory,'request.json');writeFileSync(path,JSON.stringify({...request,root}));process.env.SENTORI_COMPARISON_REQUEST=path;
  const {ESLint}=require('eslint');const eslint=new ESLint({allowInlineConfig:false,cwd:root,overrideConfigFile:fileURLToPath(new URL('./eslint-config.mjs',import.meta.url)),ignore:false,concurrency:request.concurrency??'off',cache:!!request.cache,cacheLocation:request.cache?join(request.cache,'eslint-cache'):undefined,cacheStrategy:'content'});
  const reports=await eslint.lintFiles(request.files.map(f=>join(root,f)));
  diagnostics=reports.flatMap(r=>r.messages.map(m=>({path:relative(root,r.filePath),rule:m.ruleId??(m.fatal?'parse-error':'configuration-warning'),line:m.line??1,column:m.column??1,message:m.message,fatal:!!m.fatal,severity:m.severity})));
  metadata={files:reports.length,eslintVersion:ESLint.version,typescript:require('typescript/package.json').version,concurrency:request.concurrency??'off'};
 }else if(tool==='oxlint'){
  if(strong)toolEnvironment.OXLINT_TSGOLINT_PATH=createRequire(require.resolve('oxlint-tsgolint/package.json')).resolve(`@oxlint-tsgolint/${process.platform}-${process.arch}/tsgolint${process.platform==='win32'?'.exe':''}`);
  const config=join(directory,'oxlint.json');writeFileSync(config,JSON.stringify({plugins:['eslint','typescript','unicorn','oxc','import','promise','node','jsdoc',...(['react','preact','taro'].includes(profile)?['react','react-perf','jsx-a11y']:[]),...(['vue','uniapp'].includes(profile)?['vue']:[])],categories:strong?{correctness:'error',suspicious:'error',pedantic:'error',perf:'error',style:'error',restriction:'error',...(maximal?{nursery:'error'}:{})}:{correctness:'off'},rules:strong?(profile==='preact'?{'react/no-children-prop':'off','react/no-unknown-property':['error',{ignore:['class','for']}]}:{}):Object.fromEntries(catalog.filter(r=>r.engine==='oxlint'&&r.profiles.includes('all')).map(r=>[r.name,'error'])),options:{typeAware:strong,respectEslintDisableDirectives:false}}));
  const args=[join(packageRoot('oxlint'),'bin/oxlint'),'--config',config,'--disable-nested-config','--no-ignore','--threads',String(request.threads??2),'--format','json',...(strong?['--type-aware']:[]),...(maximal?['--type-check']:[]),'--',...request.files.map(f=>join(root,f))];
  const response=run(process.execPath,args);let report;try{report=JSON.parse(response.stdout);}catch{throw Error('Oxlint did not return JSON: '+response.stdout.slice(0,1500)+' '+response.stderr.slice(0,500));}diagnostics=report.diagnostics.map(d=>({path:d.filename.startsWith(root)?relative(root,d.filename):d.filename,rule:d.code,line:d.labels?.[0]?.span?.line??null,column:d.labels?.[0]?.span?.column??null,message:d.message}));metadata={files:report.number_of_files,...(strong?{typeHelperVersion:require('oxlint-tsgolint/package.json').version}:{})};
 }else if(tool==='biome'){
  const config=join(root,'biome.json');if(existsSync(config))throw Error('Refusing to replace existing comparison configuration');biomeConfig=config;
  const domains={project:strong?'all':'none',types:strong?'all':'none',...(profile==='solid'?{solid:'all',react:'none'}:profile==='react'||profile==='preact'||profile==='taro'?{react:'all',solid:'none'}:profile==='vue'||profile==='uniapp'?{vue:'all'}:{})};
  const biomeRules={preset:'none'},activeBiomeRules=[];
  if(strong){
   const schema=JSON.parse(readFileSync(join(packageRoot('@biomejs/biome'),'configuration_schema.json'),'utf8')).$defs;
   const inventory=JSON.parse(readFileSync(new URL('./biome-rules.json',import.meta.url),'utf8'));
   const allowed=new Set(['Project','Types',...(['react','preact','taro'].includes(profile)?['React']:[]),...(profile==='solid'?['Solid']:[]),...(['vue','uniapp'].includes(profile)?['Vue']:[])]);
   for(const rule of inventory.rules){
    if(rule.domains.some(d=>!allowed.has(d)))continue;
    if(profile==='preact'&&rule.name==='noChildrenProp')continue;
    const group=schema[rule.group[0].toUpperCase()+rule.group.slice(1)];if(!group?.properties?.[rule.name])continue;
    (biomeRules[rule.group]??={})[rule.name]='error';activeBiomeRules.push(rule);
   }
  }
  if(strong&&profile==='preact')(biomeRules.correctness??={}).noChildrenProp='off';
  if(!strong)for(const r of catalog.filter(r=>r.engine==='oxlint'&&!r.engineRule.includes('/')))for(const id of biomeMap[r.name]??[]){const[,group,name]=id.split('/');(biomeRules[group]??={})[name]='error';}
  writeFileSync(config,JSON.stringify({root:true,html:{experimentalFullSupportEnabled:strong},javascript:{globals:['wechat','uniapp'].includes(profile)?['wx','Page','App','Component','getApp','getCurrentPages']:[]},files:{ignoreUnknown:false},vcs:{enabled:false},linter:{enabled:true,rules:biomeRules,domains},formatter:{enabled:false},assist:{enabled:false}}));
  const response=run(process.execPath,[join(packageRoot('@biomejs/biome'),'bin/biome'),'lint','--reporter=json','--max-diagnostics=none',...request.files.map(f=>join(root,f))]);
  if(!response.stdout.trim())throw Error(response.stderr);
  const report=JSON.parse(response.stdout);
  diagnostics=report.diagnostics.map(d=>({path:(value=>value.startsWith(root)?relative(root,value):value)(d.location?.path?.file??d.location?.path??''),rule:d.category,byteOffset:d.location?.span?.[0]??null,line:null,column:null,message:d.description??d.message,severity:d.severity}));metadata={...report.summary,explicitRules:activeBiomeRules.length,explicitTypeRules:activeBiomeRules.filter(r=>r.domains.includes('Types')).length};
 }else throw Error('Unknown tool '+tool);
 console.log(JSON.stringify({tool,configuration:request.configuration,profile,diagnostics,metadata}));
}catch(error){console.error(`${tool}: ${error.stack??error}`);process.exitCode=2;}finally{if(biomeConfig)rmSync(biomeConfig,{force:true});rmSync(directory,{recursive:true,force:true});}
