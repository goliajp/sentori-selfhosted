import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { catalog } from './catalog.mjs';
const require=createRequire(import.meta.url);
const bin=join(dirname(require.resolve('oxlint/package.json')),'bin/oxlint');
const indexes=new Map();
function lineAt(starts,offset) {
  let low=0,high=starts.length;
  while(low+1<high){const middle=(low+high)>>>1;if(starts[middle]<=offset)low=middle;else high=middle;}
  return low;
}
export function location(source, offset) {
  let starts=indexes.get(source);
  if(!starts){starts=[0];const lines=/\r\n|[\r\n\u2028\u2029]/g;for(let match;(match=lines.exec(source));)starts.push(lines.lastIndex);indexes.set(source,starts);}
  const line=lineAt(starts,offset);return {line:line+1,column:Math.max(1,offset-starts[line]+1-(line===0&&source.charCodeAt(0)===0xfeff?1:0))};
}
export function native(root, files, profile, sources, threads, typedOnly=false) {
  if(!files.length)return [];
  const enabled=catalog.filter(r=>(typedOnly?r.engine==='typed':r.engine==='oxlint')&&(r.profiles.includes('all')||r.profiles.includes(profile)));
  const configuration={plugins:typedOnly?['typescript']:['eslint','react','jsx-a11y'],categories:{correctness:'off'},
    rules:Object.fromEntries(enabled.map(r=>[r.engineRule,'error'])),options:{respectEslintDisableDirectives:false}};
  let environment=process.env;
  if(typedOnly){
    try{const sidecar=createRequire(require.resolve('oxlint-tsgolint/package.json')).resolve(`@oxlint-tsgolint/${process.platform}-${process.arch}/tsgolint${process.platform==='win32'?'.exe':''}`);environment={...process.env,OXLINT_TSGOLINT_PATH:sidecar,GOMAXPROCS:String(threads)};}
    catch{throw Error('Missing pinned type-aware analyzer binary; reinstall @goliapkg/sentori-lint-web with optional dependencies enabled.');}
  }
  const directory=mkdtempSync(join(tmpdir(),'sentori-oxlint-'));
  try {
    const config=join(directory,'config.json');writeFileSync(config,JSON.stringify(configuration));
    const findings=[],byteIndexes=new Map();
    // Keep argv below platform limits; process a batch rather than starting a tool per file.
    const environmentBytes=Object.entries(environment).reduce((n,[key,value])=>n+Buffer.byteLength(key+'='+value)+1,0);
    const argumentBudget=process.platform==='win32'?16000:Math.max(16000,192000-environmentBytes);
    for(let i=0;i<files.length;) {
      const batch=[];let bytes=0,sourceBytes=0;
      while(i<files.length&&batch.length<4096) {
        const size=2*Buffer.byteLength(join(root,files[i]))+4;
        const sourceSize=Buffer.byteLength(sources.get(files[i]));
        if(batch.length&&(bytes+size>argumentBudget||!typedOnly&&sourceBytes+sourceSize>16*1024*1024))break;
        batch.push(files[i++]);bytes+=size;sourceBytes+=sourceSize;
      }
      const r=spawnSync(process.execPath,[bin,'--config',config,'--no-ignore','--disable-nested-config','--format','json',
        '--threads',String(threads),...(typedOnly?['--type-aware']:[]),'--',...batch.map(f=>join(root,f))],{cwd:root,env:environment,encoding:'utf8',maxBuffer:64*1024*1024,timeout:120_000});
      if(r.error||![0,1].includes(r.status))throw Error(`Oxlint failed: ${r.error?.message??r.stderr??r.status}`);
      let output;try{output=JSON.parse(r.stdout);}catch{throw Error(`Invalid Oxlint response: ${r.stderr||r.stdout.slice(0,300)}`);}
      if(output.number_of_files!==batch.length||!Array.isArray(output.diagnostics))throw Error('Oxlint did not analyze every selected file.');
      for(const d of output.diagnostics) {
        const file=isAbsolute(d.filename)?relative(root,d.filename).split('\\').join('/'):d.filename;
        if(!batch.includes(file))throw Error(`Unexpected diagnostic file: ${file}`);
        const match=/^([^()]+)\(([^()]+)\)$/.exec(d.code??'');
        const key=match ? `${match[1].replaceAll('_','-')}/${match[2]}` : '';
        const rule=enabled.find(r=>(r.engineRule.includes('/')?r.engineRule:`eslint/${r.engineRule}`)===key);
        if(!rule)throw Error(`${file}: ${d.message}`);
        const span=d.labels?.[0]?.span;
        if(!Number.isSafeInteger(span?.offset)||span.offset<0)throw Error('Missing Oxlint diagnostic location');
        let index=byteIndexes.get(file);
        if(!index){
          const source=sources.get(file),bytes=Buffer.from(source),starts=[0],ends=[0],deltas=[0];
          for(let i=0,p=0;i<source.length;) {
            const code=source.codePointAt(i),width=code>0xffff?2:1,encoded=code<128?1:code<2048?2:code<65536?3:4;
            i+=width;p+=encoded;
            if(encoded>width){ends.push(p);deltas.push(p-i);}
            if(code===10||code===13&&source.charCodeAt(i)!==10||code===0x2028||code===0x2029)starts.push(p);
          }
          index={bytes,starts,ends,deltas,bom:source.charCodeAt(0)===0xfeff};byteIndexes.set(file,index);
        }
        const {bytes,starts,ends,deltas,bom}=index;
        if(span.offset>bytes.length)throw Error('Invalid Oxlint source offset');
        const line=lineAt(starts,span.offset),column=Math.max(1,span.offset-starts[line]
          -deltas[lineAt(ends,span.offset)]+deltas[lineAt(ends,starts[line])]+1-(line===0&&bom?1:0));
        findings.push({rule:rule.id,path:file,line:line+1,column,message:d.message});
      }
    }
    return findings;
  } finally {rmSync(directory,{recursive:true,force:true});}
}
