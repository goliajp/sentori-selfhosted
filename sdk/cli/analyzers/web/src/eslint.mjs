import { ESLint } from 'eslint';
import babelParser from '@babel/eslint-parser';
import { catalog } from './catalog.mjs';

const instances=new Map(),loaded=new Map();
async function plugin(name){if(!loaded.has(name))loaded.set(name,(await import(name)).default);return loaded.get(name);}
const baseOptions = { requireConfigFile: false, babelOptions: { babelrc: false, configFile: false } };
function parserOptions(file) {
  const ts = /\.(?:[cm]?ts|tsx)$/.test(file);
  const jsx = !ts || file.endsWith('.tsx');
  return { ...baseOptions, babelOptions: { ...baseOptions.babelOptions,
    parserOpts: { plugins: ['decorators', ...(ts ? ['typescript'] : []), ...(jsx ? ['jsx'] : [])] },
  }, ecmaVersion: 'latest', sourceType: /\.(?:mjs|mts)$/.test(file)?'module':/\.(?:cjs|cts)$/.test(file)?'commonjs':'unambiguous' };
}
const vueScriptParsers = Object.fromEntries(['js','jsx','ts','tsx'].map(lang => [lang, {
  parseForESLint(source, options) { return babelParser.parseForESLint(source, { ...options, ...parserOptions('script.'+lang) }); },
}]));
vueScriptParsers.javascript=vueScriptParsers.js;
vueScriptParsers.typescript=vueScriptParsers.ts;
export function comments(source, file) {
  const parsed = babelParser.parseForESLint(source, { ...parserOptions(file), filePath: file });
  return parsed.ast.comments ?? [];
}
export async function verify(source, file, profile, custom, includeCore=false, corrections=[]) {
  const isVue = file.endsWith('.vue'), isWxs = file.endsWith('.wxs');
  const key=JSON.stringify([profile,isVue,isWxs,file.split('.').at(-1),includeCore,corrections]);
  if(instances.has(key)){const [result]=await instances.get(key).lintText(source,{filePath:file,warnIgnored:true});return result.messages;}
  const core = Object.fromEntries(catalog.filter(r=>r.engine==='oxlint' && !r.engineRule.includes('/')).map(r=>[r.name,'error']));
  const plugins=custom?{sentori:custom}:{};
  let vueParser;
  if(isVue||profile==='vue'||profile==='uniapp'){plugins.vue=await plugin('eslint-plugin-vue');vueParser=await plugin('vue-eslint-parser');}
  if(profile==='solid')plugins.solid=await plugin('eslint-plugin-solid');
  if(['react','preact','taro'].includes(profile))plugins.hooks=await plugin('eslint-plugin-react-hooks');
  const selected = catalog.filter(r => r.profiles.includes(profile) && ['vue','solid','hooks','mini'].includes(r.engine));
  const rules = Object.fromEntries(selected.filter(r=>r.engine!=='mini').map(r=>[`${r.engine}/${r.engineRule}`,'error']));
  for(const name of corrections)rules[name]='error';
  if (isVue || isWxs || includeCore) Object.assign(rules, core, { 'vue/comment-directive': 'off' });
  if (isVue) rules['sentori/supported-sfc'] = 'error';
  // A JSX file with no identified framework still gets common correctness rules.
  if (profile === 'wechat' || profile === 'uniapp' || profile === 'taro') {
    Object.assign(rules, {
      ...(profile === 'wechat' ? { 'sentori/no-browser-globals':'error' } : {}), 'sentori/no-direct-data-mutation':'error', 'sentori/no-sync-wx-api':'error',
    });
  }
  const options = isVue ? { ...parserOptions(file), parser: vueScriptParsers, extraFileExtensions:['.vue'] }
    : parserOptions(file);
  const sourceType = isWxs ? 'script' : file.endsWith('.cjs') || file.endsWith('.cts') ? 'commonjs' : 'module';
  const instance=new ESLint({allowInlineConfig:false,cwd:process.cwd(),ignore:false,overrideConfigFile:true,overrideConfig:[{ files: ['**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts,vue,wxs}'], languageOptions: {
    ...(isWxs ? {} : { parser: isVue ? vueParser : babelParser }), sourceType,
    ecmaVersion: isWxs ? 5 : 'latest', parserOptions: isWxs ? {} : options,
    globals: { wx:'readonly',App:'readonly',Page:'readonly',Component:'readonly',getApp:'readonly',getCurrentPages:'readonly' },
  }, plugins, rules, linterOptions: { noInlineConfig: true } }]});
  instances.set(key,instance);
  const [result]=await instance.lintText(source,{filePath:file,warnIgnored:true});return result.messages;
}
