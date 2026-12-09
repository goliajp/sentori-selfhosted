#!/usr/bin/env python3
"""Verify the compared tools are current stable registry releases; retain integrity."""
import concurrent.futures,datetime,json,pathlib,urllib.request,urllib.parse
root=pathlib.Path(__file__).parent
items=json.loads((root/'upstreams.json').read_text())
for name,version in {'oxlint-tsgolint':'7.0.2006','typescript':'7.0.2','stylelint':'18.0.0'}.items():
 if not any(x['name']==name for x in items):items.append({'name':name,'version':version})
def fetch(item):
 with urllib.request.urlopen('https://registry.npmjs.org/'+urllib.parse.quote(item['name'],safe='@'),timeout=60) as response:d=json.load(response)
 latest=d['dist-tags']['latest'];v=d['versions'][latest]
 return {**item,'latest':latest,'matches':latest==item['version'],'integrity':v['dist'].get('integrity'),'gitHead':v.get('gitHead'),'peerDependencies':v.get('peerDependencies',{})}
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:results=list(pool.map(fetch,items))
out=pathlib.Path('output/web-lint-comparison/stable-latest.json');out.parent.mkdir(parents=True,exist_ok=True)
out.write_text(json.dumps({'checkedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'tools':results},indent=2)+'\n')
for r in results:print(r['name'],r['version'],'latest='+r['latest'],'OK' if r['matches'] else 'STALE')
if not all(r['matches'] for r in results):raise SystemExit('Refresh the pinned versions and sources before benchmarking')
