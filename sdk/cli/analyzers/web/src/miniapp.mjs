let parse;
export async function prepareMarkup(){parse??=(await import('@vue/compiler-dom')).parse;}
const runtimeBinding=variable=>variable.defs.some(def=>!def.node?.declare&&!def.parent?.declare
  &&def.node?.importKind!=='type'&&def.parent?.importKind!=='type');
function shadowed(context, node, name) {
  for (let scope=context.sourceCode.getScope(node); scope; scope=scope.upper) {
    const variable=scope.set.get(name);
    if (variable) return runtimeBinding(variable);
  }
  return false;
}
const rule = (message, create) => ({ meta: { type:'problem', schema:[], messages:{problem:message} }, create });
const propertyName=member=>!member.computed ? member.property.name
  : member.property.type==='Literal'&&typeof member.property.value==='string' ? member.property.value : undefined;
export const miniPlugin = { rules: {
  'supported-sfc': rule('Unsupported Vue source block.', context => ({
    Program() {
      const errors=(context.sourceCode.ast.templateBody?.errors??[]).filter(error=>error.code!=='non-void-html-element-start-tag-with-trailing-solidus');
      if(errors.length)throw Error(`Invalid Vue template: ${errors[0].message}`);
      const fragment=context.sourceCode.parserServices.getDocumentFragment?.();
      const blocks=new Set();let sourceBlocks=0;
      for(const element of fragment?.children??[]) {
        if(element.type!=='VElement')continue;
        const attrs=element.startTag.attributes;
        const attr=name=>attrs.find(a=>!a.directive&&a.key.name===name)?.value?.value;
        if(['script','template'].includes(element.name)) {
          sourceBlocks++;
          const key=element.name+(attrs.some(a=>!a.directive&&a.key.name==='setup')?'-setup':'');
          if(blocks.has(key))throw Error(`Duplicate Vue ${key} block`);
          blocks.add(key);
        }
        if(element.name==='script') {
          if(attrs.some(a=>!a.directive&&a.key.name==='src'))throw Error('External Vue script src is unsupported; lint the script directly and keep source blocks inline for SFC checking.');
          const lang=attr('lang');
          if(lang&&!['js','jsx','ts','tsx','javascript','typescript'].includes(lang))throw Error(`Unsupported Vue script language: ${lang}`);
        }
        if(element.name==='template'&&attrs.some(a=>!a.directive&&a.key.name==='src'))throw Error('External Vue template src is unsupported; inline the template for SFC checking.');
        if(element.name==='template'&&attr('lang')&&attr('lang')!=='html')throw Error(`Unsupported Vue template language: ${attr('lang')}`);
        if(element.name==='template') {
          const source=context.sourceCode.text.slice(element.startTag.range[1],element.endTag?.range[0]??element.range[1]);
          try{parse(source);}catch(error){throw Error(`Invalid Vue template: ${error.message}`);}
        }
      }
      if(!sourceBlocks)throw Error('Vue SFC requires a script or template block.');
    },
  })),
  'no-browser-globals': rule('Browser global {{name}} is unavailable in a mini-program.', context => ({
    'Program:exit'() {
      for (const scope of context.sourceCode.scopeManager.scopes) for (const reference of scope.references) {
        const node=reference.identifier;
        if(node.parent?.type==='UnaryExpression'&&node.parent.operator==='typeof')continue;
        if (['window','document','navigator','localStorage','sessionStorage'].includes(node.name)
          && (!reference.resolved || !runtimeBinding(reference.resolved))) context.report({node,messageId:'problem',data:{name:node.name}});
      }
    },
  })),
  'no-sync-wx-api': rule('Synchronous wx.{{name}} blocks execution; prefer its asynchronous API.', context => ({
    CallExpression(node) {
      const c=node.callee;
      if (c.type==='MemberExpression' && c.object.type==='Identifier' && c.object.name==='wx'
        && /Sync$/.test(propertyName(c)??'') && !shadowed(context,node,'wx')) context.report({node:c,messageId:'problem',data:{name:propertyName(c)}});
    },
  })),
  'no-direct-data-mutation': rule('Update rendered state through setData instead of assigning this.data.', context => {
    function check(node) {
      let target=node.type==='AssignmentExpression' ? node.left : node.argument;
      if (node.type==='UnaryExpression' && node.operator!=='delete') return;
      while(target?.type==='MemberExpression') {
        if (target.object.type==='ThisExpression' && propertyName(target)==='data') {
          for(let parent=node.parent;parent;parent=parent.parent) {
            if (parent.type!=='FunctionExpression'&&parent.type!=='FunctionDeclaration')continue;
            if(parent.parent?.type!=='Property'||parent.parent.value!==parent)return;
            let owner=parent.parent.parent;
            if(owner?.parent?.type==='Property'&&['methods','lifetimes','pageLifetimes'].includes(owner.parent.key.name))owner=owner.parent.parent;
            const call=owner?.parent;
            if(call?.type==='CallExpression'&&call.arguments.includes(owner)&&call.callee.type==='Identifier'
              &&['Page','Component'].includes(call.callee.name)&&!shadowed(context,call,call.callee.name))context.report({node,messageId:'problem'});
            return;
          }
          return;
        }
        target=target.object;
      }
    }
    return {AssignmentExpression:check,UpdateExpression:check,UnaryExpression:check};
  }),
} };

function tagEnd(source, start) {
  let quote='';
  for(let i=start;i<source.length;i++) {
    const c=source[i];
    if(quote) { if(c===quote)quote=''; }
    else if(c==='"'||c==="'")quote=c;
    else if(c==='>')return i+1;
  }
  return source.length;
}
// WXS bodies are raw script. Mask them without changing UTF-16 offsets before
// using Vue's maintained template parser for WXML markup and expressions.
export function wxml(source, file) {
  const scripts=[], ranges=[];
  for(let i=0;i<source.length;) {
    const open=source.indexOf('<',i); if(open<0)break;
    if(source.startsWith('<!--',open)) {const end=source.indexOf('-->',open+4);i=end<0?source.length:end+3;continue;}
    const end=tagEnd(source,open+1);
    if(/^<wxs(?:\s|>|\/)/.test(source.slice(open,end))&&!/\/\s*>$/.test(source.slice(open,end))) {
      const match=/<\/wxs\s*>/g;match.lastIndex=end;const closing=match.exec(source);
      if(!closing)throw Error(`${file}: unclosed wxs block`);
      scripts.push({source:source.slice(end,closing.index),offset:end});ranges.push([end,closing.index]);i=match.lastIndex;
    } else i=end;
  }
  let masked=source;
  for(const [a,b] of ranges)masked=masked.slice(0,a)+masked.slice(a,b).replace(/[^\r\n]/g,' ')+masked.slice(b);
  const findings=[],errors=[];
  const ast=parse(masked,{comments:true,parseMode:'base',isVoidTag:()=>false,onError:error=>errors.push(error)});
  for(const error of errors) {
    if(error.code===2)findings.push({rule:'MINI006',offset:error.loc.start.offset,message:'Duplicate WXML attribute.'});
    else throw Error(`${file}:${error.loc?.start.line ?? 1}:${error.loc?.start.column ?? 1}: ${error.message}`);
  }
  function walk(node) {
    if(node.type===1) {
      const attrs=node.props.filter(p=>p.type===6);
      const get=name=>attrs.find(p=>p.name===name);
      const each=get('wx:for'),key=get('wx:key');
      const booleanProps={view:['hidden'],text:['hidden'],button:['hidden','disabled','loading'],input:['hidden','disabled','focus','password'],checkbox:['hidden','checked','disabled'],radio:['hidden','checked','disabled'],switch:['hidden','checked','disabled'],'scroll-view':['hidden','scroll-x','scroll-y']};
      for(const attr of attrs){
        if(attr.value?.content==='false'&&booleanProps[node.tag]?.includes(attr.name))findings.push({rule:'MINI008',offset:attr.loc.start.offset,message:'Use {{false}}; the literal false string is truthy for this Boolean property.'});
        if(attr.value?.content==='false'&&['wx:if','wx:elif'].includes(attr.name))findings.push({rule:'MINI009',offset:attr.loc.start.offset,message:'Use {{false}}; the literal false string makes this condition truthy.'});
      }
      if(each&&!key)findings.push({rule:'MINI004',offset:each.loc.start.offset,message:'wx:for requires a stable wx:key.'});
      if(key&&(!key.value?.content || key.value.content.includes('{{')))
        findings.push({rule:'MINI005',offset:key.loc.start.offset,message:'wx:key must be a property name or *this, without interpolation.'});
      if(attrs.filter(p=>['wx:if','wx:elif','wx:else'].includes(p.name)).length>1)
        findings.push({rule:'MINI007',offset:node.loc.start.offset,message:'Conditional directives on one element are mutually exclusive.'});
    }
    for(const child of node.children??[])walk(child);
  }
  walk(ast);
  return {findings,scripts};
}
