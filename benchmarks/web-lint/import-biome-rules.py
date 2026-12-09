#!/usr/bin/env python3
"""Read Biome's Rust rule metadata without executing upstream code."""
import pathlib,re,json
base=pathlib.Path('output/lint-upstreams/biomejs-biome');rows=[]
for language,crate in [('javascript','biome_js_analyze'),('html','biome_html_analyze'),('css','biome_css_analyze')]:
 root=base/'crates'/crate/'src/lint'
 for p in sorted(root.glob('*/*.rs')):
  source=p.read_text();match=re.search(r'pub\s+\w+\s*\{\s*version:\s*"[^"]+",\s*name:\s*"([^"]+)"',source)
  if not match:continue
  tail=source[match.start():];tail=tail[:tail.find('\n    }')+6];domains=re.search(r'domains:\s*&\[([^\]]+)\]',tail,re.S)
  rows.append({'name':match[1],'group':p.parent.name,'language':language,'domains':re.findall(r'RuleDomain::(\w+)',domains[1]) if domains else [],'source':str(p.relative_to(base)),'sources':[{'kind':kind,'name':name} for kind,name in re.findall(r'RuleSource::(Eslint\w*)\("([^"]+)"\)',tail)]})
manifest=json.loads(pathlib.Path('benchmarks/web-lint/upstreams.json').read_text());commit=next(x['ref'] for x in manifest if x['name']=='@biomejs/biome')
pathlib.Path('benchmarks/web-lint/biome-rules.json').write_text(json.dumps({'sourceCommit':commit,'rules':rows},indent=2)+'\n');print(len(rows),'source rule declarations, filtered against the installed schema at runtime')
