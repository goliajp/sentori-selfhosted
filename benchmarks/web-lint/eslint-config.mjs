// Trusted benchmark config only. Never load the compared project's executable config.
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {load} from './tools/modern/load.mjs';
import {catalog} from '../../sdk/cli/analyzers/web/src/catalog.mjs';
const require=createRequire(new URL('./tools/modern/package.json',import.meta.url));
const request=JSON.parse(readFileSync(process.env.SENTORI_COMPARISON_REQUEST,'utf8'));
const profile=request.profile??'javascript',strong=request.configuration==='strong';
const needsTypes=strong||request.files.some(f=>/\.(?:[cm]?ts|tsx|vue)$/.test(f));
const ts=needsTypes?(await import(require.resolve('typescript-eslint'))).default:undefined;
const {default:js}=await import(require.resolve('@eslint/js'));
const globals=await load('globals');
const mini=['wechat','uniapp'].includes(request.profile);
const environmentGlobals=mini?{...globals.es2025,console:'readonly',wx:'readonly',Page:'readonly',App:'readonly',Component:'readonly',getApp:'readonly',getCurrentPages:'readonly'}:{...globals.browser,...globals.es2025};
const patterns=['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue}'];
const tsFiles=['**/*.{ts,mts,cts,tsx}'];
let configs=[{files:patterns,languageOptions:{ecmaVersion:'latest',sourceType:'module',globals:environmentGlobals,parserOptions:{ecmaFeatures:{jsx:true}}},linterOptions:{noInlineConfig:true}}];
if(ts)configs.push({files:tsFiles,languageOptions:{parser:ts.parser}});
if(strong){
 configs.push({...js.configs.all,files:patterns});
 const unicorn=await load('eslint-plugin-unicorn');if(!unicorn.configs.all?.rules)throw Error('Missing full Unicorn preset');configs.push({...unicorn.configs.all,files:patterns});
 for(const c of ts.configs.all)configs.push({...c,files:patterns.filter(p=>!p.endsWith('.vue'))});
 configs.push({files:['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}'],languageOptions:{parser:ts.parser,parserOptions:{projectService:true,tsconfigRootDir:request.root}}});
}else configs.push({files:patterns,rules:Object.fromEntries(catalog.filter(r=>r.engine==='oxlint'&&!r.engineRule.includes('/')).map(r=>[r.name,'error']))});
async function plugin(name){return load(name);}
if(['react','preact','taro'].includes(profile)){
 const hooks=await plugin('eslint-plugin-react-hooks');
 const rules=strong&&profile!=='preact'?hooks.configs['recommended-latest'].rules:Object.fromEntries(catalog.filter(r=>r.engine==='hooks'&&r.profiles.includes(profile)).map(r=>['react-hooks/'+r.engineRule,'error']));
 configs.push({files:patterns,plugins:{'react-hooks':hooks},rules});
 if(profile!=='preact'&&strong){
  const react=await plugin('@eslint-react/eslint-plugin');
  if(!react.configs.all?.rules)throw Error('Missing strongest React-X preset');
  configs.push({...react.configs.all,files:patterns});
 }
}
if(['vue','uniapp'].includes(profile)){
 const vue=await plugin('eslint-plugin-vue'),parser=await plugin('vue-eslint-parser');
 if(strong)configs.push(...vue.configs['flat/recommended'].map(c=>({...c,files:['**/*.vue']})));
 configs.push({files:patterns,plugins:{vue},rules:strong?Object.assign({},...vue.configs['flat/recommended'].map(c=>c.rules??{})):Object.fromEntries(catalog.filter(r=>r.engine==='vue').map(r=>['vue/'+r.engineRule,'error']))});
 configs.push({files:['**/*.vue'],languageOptions:{parser,parserOptions:{parser:ts.parser,ecmaVersion:'latest',sourceType:'module',extraFileExtensions:['.vue'],...(strong?{projectService:true,tsconfigRootDir:request.root}:{})}},plugins:{vue},rules:strong?{}:Object.fromEntries(catalog.filter(r=>r.engine==='vue').map(r=>['vue/'+r.engineRule,'error']))});
}
if(profile==='solid'){
 const solid=await plugin('eslint-plugin-solid');
 configs.push(strong?{...solid.configs['flat/typescript'],files:patterns}:{files:patterns,plugins:{solid},rules:Object.fromEntries(catalog.filter(r=>r.engine==='solid').map(r=>['solid/'+r.engineRule,'error']))});
}
configs.push({files:['**/*.{js,mjs,cjs,jsx}'],rules:strong?js.configs.all.rules:{}});
configs.push({files:['**/*.{cjs,cts}'],languageOptions:{sourceType:'commonjs'}});
export default configs;
