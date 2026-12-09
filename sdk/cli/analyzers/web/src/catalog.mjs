export const version = '0.2.0';
export const ruleset = 'web-quality-v2/oxlint-1.92.0/eslint-10.14.0';
const entries = [
  ['JS001','no-debugger'], ['JS002','no-constant-condition'], ['JS003','no-unreachable'],
  ['JS004','no-unsafe-optional-chaining'], ['JS005','no-async-promise-executor'],
  ['JS006','no-compare-neg-zero'], ['JS007','use-isnan'], ['JS008','valid-typeof'],
  ['JS009','no-dupe-else-if'], ['JS010','no-dupe-keys'], ['JS011','no-duplicate-case'],
  ['JS012','no-func-assign'], ['JS013','no-import-assign'], ['JS014','no-self-assign'],
  ['JS015','no-unsafe-finally'], ['JS016','constructor-super'], ['JS017','no-this-before-super'],
  ['JS018','no-promise-executor-return'], ['JS019','no-loss-of-precision'], ['JS020','no-sparse-arrays'],
  ['JS021','no-unsafe-negation'],
];
export const catalog = entries.map(([id,name]) => ({ id, name, engine: 'oxlint', engineRule: name,
  group: 'correctness', level: name === 'no-debugger' ? 'warn' : 'error',
  reference: `https://eslint.org/docs/latest/rules/${name}`, section: name,
  rationale: 'Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.',
  message: `Review ${name}.`, profiles: ['all'] }));
function add(prefix, engine, names, profiles, base, level = 'error') {
  names.forEach((name,i) => catalog.push({ id: prefix+String(i+1).padStart(3,'0'), name,
    engine, engineRule: name, group: 'framework', level, reference: base+name+(engine === 'hooks' ? '' : engine === 'solid' ? '.md' : '.html'), section: name,
    rationale: 'Framework-specific syntax and semantics are checked by the maintained framework plugin.',
    message: `Review ${name}.`, profiles }));
}
add('REACT','oxlint',['react/jsx-key','react/jsx-no-duplicate-props','react/jsx-no-comment-textnodes',
  'react/no-children-prop','react/no-danger-with-children','react/no-direct-mutation-state','react/button-has-type','react/jsx-no-target-blank'],
  ['react','preact','taro'], 'https://oxc.rs/docs/guide/usage/linter/rules/');
add('HOOK','hooks',['rules-of-hooks','exhaustive-deps','set-state-in-render','immutability'],['react','preact','taro'],
  'https://react.dev/reference/eslint-plugin-react-hooks/lints/', 'warn');
add('VUE','vue',['no-duplicate-attributes','no-dupe-keys','no-mutating-props',
  'no-ref-as-operand','no-side-effects-in-computed-properties','require-v-for-key',
  'valid-v-for','valid-v-if','valid-v-else','valid-v-else-if','valid-v-model','valid-v-on',
  'no-v-text-v-html-on-component','no-v-html','no-use-v-if-with-v-for','no-setup-props-reactivity-loss'],
  ['vue','uniapp'], 'https://eslint.vuejs.org/rules/');
add('SOLID','solid',['reactivity','no-destructure','components-return-once','jsx-no-duplicate-props',
  'jsx-no-script-url','prefer-for','no-react-specific-props'],['solid'],
  'https://github.com/solidjs-community/eslint-plugin-solid/blob/main/docs/rules/', 'warn');
add('A11Y','oxlint',['jsx-a11y/alt-text','jsx-a11y/aria-props','jsx-a11y/aria-proptypes',
  'jsx-a11y/role-has-required-aria-props'],['react','preact','solid'],
  'https://oxc.rs/docs/guide/usage/linter/rules/', 'warn');
for (const [id,name,level,message,ref] of [
  ['MINI001','no-browser-globals','error','Browser DOM/storage globals are unavailable in the mini-program runtime.','https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/'],
  ['MINI002','no-direct-data-mutation','warn','Use setData to update rendered mini-program state.','https://developers.weixin.qq.com/miniprogram/dev/reference/api/Page.html'],
  ['MINI003','no-sync-wx-api','warn','Avoid synchronous wx APIs on UI execution paths.','https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.getStorageSync.html'],
  ['MINI004','require-list-key','warn','Provide a stable wx:key for wx:for.','https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/list.html'],
  ['MINI005','valid-list-key','error','wx:key is a property name or *this, not an interpolation.','https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/list.html'],
  ['MINI006','unique-attributes','error','Duplicate WXML attributes are ambiguous.','https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/'],
  ['MINI008','no-string-boolean','warn','A literal false string is truthy; bind {{false}} for a Boolean property.','https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/data.html'],
  ['MINI009','no-string-condition','warn','A literal false condition is a nonempty string; bind {{false}}.','https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/conditional.html'],
  ['MINI007','exclusive-condition','error','wx:if, wx:elif and wx:else cannot share one element.','https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/conditional.html'],
]) catalog.push({id,name,engine:'mini',engineRule:name,group:'framework',level,message,reference:ref,section:name,
  rationale:'WeChat runtime and template constraints; script rules require mini-program context.',profiles:['wechat','uniapp','taro']});
for(const r of catalog.filter(r=>r.id.startsWith('A11Y')))r.reference=r.reference.replace('/jsx-a11y/','/jsx_a11y/');
catalog.find(r=>r.id==='HOOK001').level='error';
catalog.find(r=>r.name==='no-v-html').level='warn';
catalog.find(r=>r.name==='react/no-children-prop').level='warn';
catalog.find(r=>r.name==='react/no-children-prop').profiles=['react','taro'];
for(const [i,name] of ['no-floating-promises','no-misused-promises','await-thenable','no-unsafe-assignment','no-unsafe-member-access','unbound-method'].entries())catalog.push({id:'TSTYPE'+String(i+1).padStart(3,'0'),name:'typescript/'+name,engine:'typed',engineRule:'typescript/'+name,group:'correctness',level:i<2?'error':'warn',reference:'https://typescript-eslint.io/rules/'+name,section:name,rationale:'Uses the stable Oxlint/tsgolint TypeScript program and type information; opt in with type_aware=true.',message:'Review '+name+'.',profiles:['all'],requiresTypeInformation:true});
for(const id of ['HOOK003','HOOK004']){const r=catalog.find(r=>r.id===id);r.profiles=['react','taro'];r.engine='oxlint';r.engineRule='react/'+r.name;r.rationale='Uses the stable native React Compiler port, checked against official compiler fixtures and the maintained JavaScript plugin.';}
catalog.find(r=>r.id==='HOOK003').level='error';
for(const id of ['REACT007','REACT008']){catalog.find(r=>r.id===id).profiles=['react','preact','solid'];catalog.find(r=>r.id===id).level='warn';}
for (const r of catalog) {
  r.tests = true; r.allowlistOnly = false; r.fixable = false; r.basis = 'project-policy';
}
