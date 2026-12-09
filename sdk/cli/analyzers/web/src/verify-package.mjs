import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {catalog} from './catalog.mjs';
import {execFileSync} from 'node:child_process';
import {join,dirname} from 'node:path';
import {readFileSync,existsSync} from 'node:fs';
const require=createRequire(import.meta.url);
const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));
for(const [name,version] of Object.entries(pkg.dependencies)) {
 assert(/^\d+\.\d+\.\d+$/.test(version),`Dependency must use a pinned stable version: ${name}`);
 let directory;try{directory=dirname(require.resolve(name+'/package.json'));}catch{directory=dirname(require.resolve(name));}let found;
 while(directory!==dirname(directory)) {
  const path=join(directory,'package.json');
  if(existsSync(path)){const p=JSON.parse(readFileSync(path));if(p.name===name){found=p.version;break;}}
  directory=dirname(directory);
 }
 assert.equal(found,version,`Installed dependency differs from release manifest: ${name}`);
}
const root=dirname(require.resolve('oxlint/package.json'));
const rules=JSON.parse(execFileSync(process.execPath,[join(root,'bin/oxlint'),'--rules','--format','json'],{encoding:'utf8',maxBuffer:16*1024*1024}));
for(const d of catalog.filter(r=>r.engine==='oxlint'||r.engine==='typed')) {
 const [scope,value]=d.engineRule.includes('/')?d.engineRule.split('/'):['eslint',d.engineRule];
 assert(rules.some(r=>r.scope.replaceAll('_','-')===scope&&r.value===value),`Unknown Oxlint rule ${d.engineRule}`);
}
for(const [engine,dependency] of [['vue','eslint-plugin-vue'],['solid','eslint-plugin-solid'],['hooks','eslint-plugin-react-hooks']]) {
 const plugin=(await import(dependency)).default;
 for(const d of catalog.filter(r=>r.engine===engine))assert(plugin.rules[d.engineRule],`Unknown ${engine} rule ${d.engineRule}`);
}
assert.equal(new Set(catalog.map(r=>r.id)).size,catalog.length);
console.log(`Verified ${pkg.name}@${pkg.version}: ${catalog.length} registered rules, pinned engine compatibility`);
