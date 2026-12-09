// Static extraction only: upstream RuleTester files are never executed.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {catalog} from '../../sdk/cli/analyzers/web/src/catalog.mjs';
const require=createRequire(new URL('../../sdk/cli/analyzers/web/package.json',import.meta.url));
const {parse}=require('@babel/parser');
const sources=resolve(process.argv[2]??'output/lint-upstreams/eslint'),output=resolve(process.argv[3]??'output/web-lint-comparison/core-cases.json');
const result=[];const excluded=[];
function literal(node){if(node?.type==='StringLiteral')return node.value;if(node?.type==='TemplateLiteral'&&!node.expressions.length)return node.quasis.map(q=>q.value.cooked??q.value.raw).join('');if(node?.type==='TaggedTemplateExpression'&&node.tag.type==='MemberExpression'&&node.tag.object.name==='String'&&node.tag.property.name==='raw'&&!node.quasi.expressions.length)return node.quasi.quasis.map(q=>q.value.raw).join('');}
for(const rule of catalog.filter(r=>r.engine==='oxlint'&&!r.engineRule.includes('/'))) {
 const path=join(sources,'tests/lib/rules',rule.name+'.js'),source=readFileSync(path,'utf8'),ast=parse(source,{sourceType:'unambiguous'});
 const variables=new Map(),testers=new Map();
 function collect(n){if(!n||typeof n!=='object')return;if(n.type==='VariableDeclarator'&&n.id.type==='Identifier')variables.set(n.id.name,n.init);for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(collect);else if(v&&typeof v==='object')collect(v);}}collect(ast);
 for(const [name,n]of variables){if(n?.type!=='NewExpression'||n.callee.name!=='RuleTester')continue;let language=n.arguments[0]?.properties?.find(p=>p.key?.name==='languageOptions')?.value;if(language?.type==='Identifier')language=variables.get(language.name);const sourceType=language?.properties?.find(p=>p.key?.name==='sourceType')?.value?.value??'module';const typed=language?.properties?.some(p=>p.key?.name==='parser')??false;testers.set(name,{sourceType,typed});}
 function walk(node,settings){if(!node||typeof node!=='object')return;
  if(node.type==='CallExpression'&&node.callee.type==='MemberExpression'&&node.callee.property.name==='run')settings=testers.get(node.callee.object.name);
  if(settings&&node.type==='ObjectProperty'&&['valid','invalid'].includes(node.key.name)&&node.value.type==='ArrayExpression')for(const item of node.value.elements){
   let code=literal(item);
   if(code===undefined&&item?.type==='ObjectExpression'){
    if(item.properties.some(p=>p.type!=='ObjectProperty'||!['code','errors','output'].includes(p.key.name)))continue;
    code=literal(item.properties.find(p=>p.key.name==='code')?.value);
   }
   if(code===undefined||code.length>12000)continue;
   if(/\/\*\s*globals?\s[^*]*:\s*off\s*\*\//.test(code)){excluded.push({rule:rule.name,line:item.loc.start.line,reason:'source global-off configuration is outside Sentori source-comment policy'});continue;}
   result.push({id:`eslint/${rule.name}/${result.length}`,profile:'javascript',extension:settings.typed?(settings.sourceType==='script'?'cts':'mts'):settings.sourceType==='script'?'cjs':'mjs',sourceType:settings.sourceType,code,expected:node.key.name==='invalid',target:rule.name,provenance:{repository:'https://github.com/eslint/eslint',commit:'12cbff4125db3f6446f72fa0c48c46b92b120427',file:'tests/lib/rules/'+rule.name+'.js',line:item.loc.start.line}});
  }
  for(const value of Object.values(node)){if(Array.isArray(value))value.forEach(v=>walk(v,settings));else if(value&&typeof value==='object')walk(value,settings);}
 }
 walk(ast);
}
mkdirSync(dirname(output),{recursive:true});writeFileSync(output,JSON.stringify(result,null,2)+'\n');writeFileSync(output+'.excluded.json',JSON.stringify(excluded,null,2)+'\n');console.log(`${result.length} upstream cases from ${new Set(result.map(c=>c.target)).size} shared core rules`);
