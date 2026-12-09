// The uni-app directive grammar is deliberately parsed, never evaluated as JS.
export const targets=['H5','WEB','MP-WEIXIN','MP-ALIPAY','MP-BAIDU','MP-TOUTIAO','MP-LARK','MP-KUAISHOU','MP-QQ','MP-JD','MP-XHS','MP-HARMONY','APP','APP-PLUS','APP-ANDROID','APP-IOS','APP-HARMONY','APP-PLUS-NVUE','QUICKAPP-WEBVIEW'];
const known=new Set([...targets,'MP','APP-NVUE','VUE2','VUE3','VUE3-VAPOR']);
function condition(source) {
  const tokens=source.match(/[A-Z][A-Z0-9_-]*|&&|\|\||[!()]/g)??[];
  if(tokens.join('')!==source.replace(/\s/g,'')||!tokens.length)throw Error(`Unsupported conditional expression: ${source}`);
  if(tokens.length>128)throw Error('Conditional expression is too complex');
  let index=0;
  function atom() {
    if(tokens[index]==='!'){index++;const inner=atom();return flags=>!inner(flags);}
    if(tokens[index]==='('){index++;const inner=or();if(tokens[index++]!==')')throw Error('Unclosed conditional expression');return inner;}
    const name=tokens[index++];if(!known.has(name))throw Error(`Unknown conditional flag: ${name??'(missing)'}`);
    return flags=>flags.has(name);
  }
  function and(){let left=atom();while(tokens[index]==='&&'){index++;const a=left,b=atom();left=flags=>a(flags)&&b(flags);}return left;}
  function or(){let left=and();while(tokens[index]==='||'){index++;const a=left,b=and();left=flags=>a(flags)||b(flags);}return left;}
  const result=or();if(index!==tokens.length)throw Error('Unexpected conditional token');return result;
}
function contexts(selected) {
  const result=[];
  for(const target of selected) {
    if(!targets.includes(target))throw Error(`Unknown uni-app target: ${target}`);
    const expanded=['APP','APP-PLUS'].includes(target)?['APP-ANDROID','APP-IOS']: [target];
    for(const name of expanded) {
      const flags=new Set([name,'VUE3']);
      if(name==='H5'||name==='WEB'){flags.add('H5');flags.add('WEB');}
      if(name.startsWith('MP-'))flags.add('MP');
      if(name.startsWith('APP'))flags.add('APP');
      if(['APP-ANDROID','APP-IOS','APP-PLUS-NVUE'].includes(name))flags.add('APP-PLUS');
      if(name==='APP-PLUS-NVUE')flags.add('APP-NVUE');
      result.push({name,flags});
    }
  }
  return result.filter((context,i)=>result.findIndex(other=>other.name===context.name)===i);
}
export function conditionalSources(source, selected=['H5','MP-WEIXIN']) {
  if(!/#(?:ifdef|ifndef|endif|else|elif)\b/.test(source))return undefined;
  if(!Array.isArray(selected)||!selected.length||selected.length>16||new Set(selected).size!==selected.length)throw Error('Select 1-16 unique uni-app targets');
  const lines=source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g).filter(Boolean);
  const parsed=lines.map((line,i)=>{
    const text=line.replace(/[\r\n]+$/,'');
    const match=/^\s*(?:\/\/\s*|\/\*\s*|<!--\s*)#(ifdef|ifndef|endif|else|elif)\b(.*?)\s*(?:\*\/|-->)?\s*$/.exec(text);
    if(!match) {
      return {line,blank:line.replace(/[^\r\n]/g,' ')};
    }
    const [,kind,expression]=match;
    if(kind==='else'||kind==='elif')throw Error(`Use uni-app ifdef/ifndef/endif directives (line ${i+1})`);
    if(kind==='endif'&&expression.trim())throw Error(`Unexpected endif expression (line ${i+1})`);
    return {line,blank:line.replace(/[^\r\n]/g,' '),kind,test:kind==='endif'?undefined:condition(expression.trim())};
  });
  if(!parsed.some(row=>row.kind))return undefined;
  let depth=0;
  for(const row of parsed){if(row.kind==='endif'){if(!depth--)throw Error('Unmatched conditional endif');}else if(row.kind){if(++depth>64)throw Error('Conditional nesting is too deep');}}
  if(depth)throw Error('Unterminated conditional block');
  const unique=new Map();
  for(const {name,flags} of contexts(selected)) {
    const active=[true],parts=[];
    for(const row of parsed) {
      if(row.kind==='endif')active.pop();
      else if(row.kind)active.push(active.at(-1)&&(row.kind==='ifdef'?row.test(flags):!row.test(flags)));
      parts.push(row.kind||!active.at(-1)?row.blank:row.line);
    }
    const transformed=parts.join('');
    const item=unique.get(transformed);
    if(item)item.targets.push(name);else unique.set(transformed,{source:transformed,targets:[name]});
  }
  return [...unique.values()];
}
