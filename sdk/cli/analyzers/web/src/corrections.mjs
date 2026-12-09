// Select AST validation for the shared rules whose upstream fixtures expose
// scope/numeric/control-flow differences in the fast provider. These guards
// only select work: diagnostics always come from the maintained AST rule.
export function correctionRules(source) {
  const escaped=source.includes('\\u'),names=[];
  if(escaped||/\bPromise\b/.test(source))names.push('no-async-promise-executor','no-promise-executor-return');
  if(escaped||/\bNaN\b/.test(source))names.push('use-isnan');
  if(escaped||/\bBoolean\b/.test(source))names.push('no-constant-condition');
  if(/\bfinally\b/.test(source))names.push('no-unsafe-finally');
  if(/(?:\d_?){16}|0[xX][\da-fA-F_]{14,}/.test(source))names.push('no-loss-of-precision');
  return names;
}
