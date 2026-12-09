#!/usr/bin/env python3
"""Install locked, isolated peer-compatible upstream toolchains (development only)."""
import json,pathlib,subprocess,sys
root=pathlib.Path(__file__).parent
specs={
 'modern':{'eslint-plugin-unicorn':'79.0.0','eslint':'10.14.0','@eslint/js':'10.0.1','typescript-eslint':'8.72.1','typescript':'6.0.3','@biomejs/biome':'2.6.6','oxlint':'1.92.0','oxlint-tsgolint':'7.0.2006','eslint-plugin-vue':'10.12.0','vue-eslint-parser':'10.4.2','eslint-plugin-solid':'0.18.1','eslint-plugin-react-hooks':'7.1.1','@babel/parser':'8.1.0','@babel/eslint-parser':'8.0.7','@babel/core':'8.1.0','@eslint-react/eslint-plugin':'5.28.8','stylelint':'18.0.0','stylelint-config-standard':'41.0.0','globals':'17.14.0','react':'19.3.1','@types/react':'19.3.0','solid-js':'1.9.18','preact':'11.2.0','vue':'3.5.45'},
 'typescript-latest':{'typescript':'7.0.2','oxlint':'1.92.0','oxlint-tsgolint':'7.0.2006'},

}
for name,dependencies in specs.items():
 p=root/'tools'/name;p.mkdir(parents=True,exist_ok=True)
 manifest={'name':'sentori-comparison-'+name,'private':True,'type':'module','dependencies':dependencies}
 package=p/'package.json'
 if not package.exists() or '--manifests-only' in sys.argv:package.write_text(json.dumps(manifest,indent=2)+'\n')
 if json.loads(package.read_text())!=manifest:raise RuntimeError(f'{package}: dependency manifest drift')
 command=['npm','ci' if (p/'package-lock.json').exists() and '--update-lock' not in sys.argv else 'install','--ignore-scripts','--no-audit','--no-fund','--prefix',str(p)]
 if '--manifests-only' not in sys.argv:
  if '--lock' in sys.argv:command=['/usr/local/bin/bench-lock','heavy','--max-wait','600',*command]
  subprocess.run(command,check=True)
