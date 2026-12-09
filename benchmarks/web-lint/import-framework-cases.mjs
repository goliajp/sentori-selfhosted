// Static literals only; do not evaluate upstream test code or its configuration.
import{readFileSync,writeFileSync,mkdirSync}from'node:fs';import{resolve,join,dirname}from'node:path';import{createRequire}from'node:module';import{catalog}from'../../sdk/cli/analyzers/web/src/catalog.mjs';
const require=createRequire(new URL('../../sdk/cli/analyzers/web/package.json',import.meta.url)),{parse}=require('@babel/parser');
const upstream=resolve('output/lint-upstreams'),result=[],excluded=[];
const manifest=JSON.parse(readFileSync(join(upstream,'manifest.json'),'utf8'));
function literal(n){if(n?.type==='StringLiteral')return n.value;if(n?.type==='TemplateLiteral'&&!n.expressions.length)return n.quasis.map(q=>q.value.cooked??q.value.raw).join('');}
for(const r of catalog.filter(r=>['vue','solid'].includes(r.engine))){
 const name=r.engine==='vue'?'eslint-plugin-vue':'eslint-plugin-solid',sourceRoot=join(upstream,name),metadata=manifest.find(x=>x.name===name);
 const file=r.engine==='vue'?`tests/lib/rules/${r.engineRule}.test.ts`:`packages/eslint-plugin-solid/test/rules/${r.engineRule}.test.ts`;
 const source=readFileSync(join(sourceRoot,file),'utf8'),ast=parse(source,{sourceType:'module',plugins:['typescript']});
 const variables=new Map(),testers=new Map();
 function collect(n){if(!n||typeof n!=='object')return;if(n.type==='VariableDeclarator'&&n.id.type==='Identifier')variables.set(n.id.name,n.init);for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(collect);else if(v&&typeof v==='object')collect(v);}}collect(ast);
 for(const [name,n]of variables){if(n?.type!=='NewExpression'||n.callee.name!=='RuleTester')continue;let language=n.arguments[0]?.properties?.find(p=>p.key?.name==='languageOptions')?.value;if(language?.type==='Identifier')language=variables.get(language.name);testers.set(name,{vueParser:language?.properties?.some(p=>p.key?.name==='parser'&&p.value.name==='vueEslintParser')??false});}
 function walk(n,settings=r.engine==='solid'?{vueParser:false}:undefined){if(!n||typeof n!=='object')return;
  if(n.type==='CallExpression'&&n.callee.type==='MemberExpression'&&n.callee.property.name==='run')settings=testers.get(n.callee.object.name);
  if(settings&&n.type==='ObjectProperty'&&['valid','invalid'].includes(n.key.name)&&n.value.type==='ArrayExpression')for(const item of n.value.elements){
   let code=literal(item),filename;
   if(code===undefined&&item?.type==='ObjectExpression'){
    if(item.properties.some(p=>p.type!=='ObjectProperty'||!['code','errors','output','filename','name'].includes(p.key.name))){excluded.push({file,line:item.loc.start.line,reason:'case-specific options/parser/settings'});continue;}
    code=literal(item.properties.find(p=>p.key.name==='code')?.value);filename=literal(item.properties.find(p=>p.key.name==='filename')?.value);
   }
   if(code===undefined||code.length>12000)continue;
   let extension=filename?.split('.').at(-1)??(r.engine==='vue'?(settings.vueParser?'vue':'js'):'tsx');
   const adaptation=r.engine==='vue'&&!settings.vueParser&&extension==='vue'?'wrap standalone Vue component script in an SFC script block':undefined;
   if(adaptation)code='<script>'+code+'</script>';
   if(!['js','jsx','ts','tsx','vue','mjs','cjs'].includes(extension))continue;
   result.push({id:`${name}/${r.name}/${result.length}`,profile:r.engine,sentoriRuleId:r.id,extension,code,...(adaptation?{adaptation}:{}),expected:n.key.name==='invalid',target:r.name,rules:{sentori:[r.name],eslint:[r.engine+'/'+r.engineRule],oxlint:r.engine==='vue'?[`vue(${r.engineRule})`]:[],biome:[]},provenance:{repository:metadata.repository,commit:metadata.commit,file,line:item.loc.start.line}});
  }
  for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(x=>walk(x,settings));else if(v&&typeof v==='object')walk(v,settings);}
 }walk(ast);
}
const out=resolve('output/web-lint-comparison/framework-cases.json');mkdirSync(dirname(out),{recursive:true});writeFileSync(out,JSON.stringify(result,null,2)+'\n');writeFileSync(out+'.excluded.json',JSON.stringify(excluded,null,2)+'\n');console.log(result.length+' attributable Vue/Solid default-option cases');
