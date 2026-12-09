// Catalog inventory, not a claim that a rule count measures semantic coverage.
import{readFileSync,writeFileSync,mkdirSync}from'node:fs';
import{createRequire}from'node:module';
import{resolve,dirname,join}from'node:path';import{execFileSync}from'node:child_process';
import{load}from'./tools/modern/load.mjs';
import{catalog}from'../../sdk/cli/analyzers/web/src/catalog.mjs';
const require=createRequire(new URL('./tools/modern/package.json',import.meta.url));
const output=resolve(process.argv[2]??'output/web-lint-comparison');mkdirSync(output,{recursive:true});
function describe(name,rules,configs={}){
 const entries=Object.entries(rules).map(([name,r])=>({name,type:r.meta?.type,deprecated:!!r.meta?.deprecated,fixable:r.meta?.fixable??false,hasSuggestions:!!r.meta?.hasSuggestions,requiresTypeChecking:!!r.meta?.docs?.requiresTypeChecking||configs['disable-type-checked']?.rules?.['@eslint-react/'+name]==='off',url:r.meta?.docs?.url}));
 const presets=Object.fromEntries(Object.entries(configs).map(([key,c])=>{const parts=Array.isArray(c)?c:[c];const rules=Object.assign({},...parts.map(p=>p?.rules));return[key,Object.entries(rules).filter(([,v])=>{const x=Array.isArray(v)?v[0]:v;return x!==0&&x!=='off'}).length]}));
 return{name,rules:entries.length,activeRules:entries.filter(r=>!r.deprecated).length,typeAware:entries.filter(r=>r.requiresTypeChecking).length,fixable:entries.filter(r=>r.fixable).length,presets,entries};
}
const reports=[describe('eslint',Object.fromEntries(require('eslint/use-at-your-own-risk').builtinRules))];
for(const name of ['eslint-plugin-unicorn','@typescript-eslint/eslint-plugin','@eslint-react/eslint-plugin','eslint-plugin-react-hooks','eslint-plugin-vue','eslint-plugin-solid']){
 const plugin=await load(name);reports.push(describe(name,plugin.rules,plugin.configs));
}
const nativeRules=JSON.parse(execFileSync(process.execPath,[join(dirname(require.resolve('oxlint/package.json')),'bin/oxlint'),'--rules','--format','json'],{encoding:'utf8',maxBuffer:16*1024*1024}));
reports.push({name:'oxlint',rules:nativeRules.length,typeAware:nativeRules.filter(r=>r.type_aware).length,entries:nativeRules});
const stylelint=await load('stylelint');const cssRules=Object.fromEntries(await Promise.all(Object.entries(stylelint.rules).map(async([name,rule])=>[name,await rule])));reports.push({...describe('stylelint',cssRules),language:'css',sentoriCurrentCoverage:0});
reports.push({name:'sentori',version:'0.2.0',rules:catalog.length,typeAware:catalog.filter(r=>r.requiresTypeInformation).length,entries:catalog});
writeFileSync(resolve(output,'coverage-inventory.json'),JSON.stringify(reports,null,2)+'\n');
for(const {entries,presets,...summary}of reports)console.log(JSON.stringify(summary));
