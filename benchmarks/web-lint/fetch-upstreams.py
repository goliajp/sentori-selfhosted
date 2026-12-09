#!/usr/bin/env python3
"""Fetch official source snapshots for inspection; never build upstream projects."""
import concurrent.futures,json,pathlib,subprocess,sys
manifest=pathlib.Path(__file__).with_name('upstreams.json')
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'output/lint-upstreams').resolve();root.mkdir(parents=True,exist_ok=True)
def fetch(item):
 name=item['name'].replace('@','').replace('/','-');directory=root/name
 def git(*args):return subprocess.check_output(['git',*args],cwd=directory,text=True,stderr=subprocess.STDOUT).strip()
 if not directory.exists():
  directory.mkdir();git('init','-q');git('remote','add','origin',item['repository'])
 git('fetch','--depth=1','--filter=blob:none','origin',item['ref'])
 if item['sourcePaths']:
  git('sparse-checkout','init','--cone');git('sparse-checkout','set',*item['sourcePaths'])
 git('checkout','--detach','FETCH_HEAD')
 result={**item,'commit':git('rev-parse','HEAD'),'path':str(directory)}
 print(name,result['commit'],flush=True);return result
with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
 results=list(pool.map(fetch,json.loads(manifest.read_text())))
(root/'manifest.json').write_text(json.dumps(results,indent=2)+'\n')
