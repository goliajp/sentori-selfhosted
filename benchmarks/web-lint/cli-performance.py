#!/usr/bin/env python3
"""End-to-end CLI timing; run under an exclusive bench lock on an idle runner."""
import hashlib,json,os,pathlib,shutil,statistics,subprocess,time
import psutil
repo=pathlib.Path.cwd();out=repo/'output/web-lint-comparison/cli-end-to-end.json'
if out.exists():raise SystemExit('Refusing to overwrite CLI measurement')
if os.getloadavg()[0]>=1:raise SystemExit('Runner must be idle before measuring')
root=repo/'output/web-lint-performance/cli-e2e'
if root.exists():raise SystemExit('Refusing to replace an existing CLI corpus')
(root/'src').mkdir(parents=True)
for f in (repo/'output/web-lint-performance/plain').glob('App*.js'):shutil.copyfile(f,root/'src'/f.name)
assert len(list((root/'src').glob('*.js')))==1000
(root/'package.json').write_text('{"name":"sentori-cli-perf","private":true,"type":"module"}')
(root/'.gitignore').write_text('.cache/\nnode_modules/\n')
(root/'sentori-lint.toml').write_text('version=1\nlanguages=["web"]\ninclude=["src/**"]\n')
for args in [['init','-q'],['add','.'],['-c','user.name=Benchmark','-c','user.email=benchmark@example.invalid','commit','-qm','corpus']]:subprocess.run(['git',*args],cwd=root,check=True)
node=shutil.which('node');entry=repo/'sdk/cli/lib/index.js';samples=[]
def run(label,extra=(),expected=0):
 target=out.parent/('cli-'+label+'.json');error=out.parent/('cli-'+label+'.stderr');start=time.perf_counter();peak=0;loads=[]
 with target.open('wb') as so,error.open('wb') as se:
  p=subprocess.Popen(['taskset','-c','6,7',node,str(entry),'lint','--format','json','--threads','2',*extra],cwd=root,stdout=so,stderr=se,env={k:v for k,v in os.environ.items() if not k.startswith('SENTORI_')})
  while p.poll() is None:
   try:
    process=psutil.Process(p.pid);rss=0
    for child in [process,*process.children(recursive=True)]:
     try:rss+=child.memory_info().rss
     except psutil.Error:pass
    peak=max(peak,rss)
   except psutil.Error:pass
   loads.append(os.getloadavg()[0]);time.sleep(.025)
  code=p.wait()
 elapsed=(time.perf_counter()-start)*1000;assert code==expected,error.read_text();report=json.loads(target.read_text());samples.append({'label':label,'wallMs':elapsed,'peakProcessTreeRssBytes':peak,'maxLoad':max(loads,default=os.getloadavg()[0]),'files':len(report['files']),'cacheHits':report['web']['stats']['cacheHits'],'exitCode':code,'results':len(report['results'])});print(json.dumps(samples[-1]),flush=True)
for i in range(3):run('full-'+str(i))
run('cache-fill',['--cache','.cache'])
for i in range(3):run('cache-hit-'+str(i),['--cache','.cache']);assert samples[-1]['cacheHits']==1000
file=next((root/'src').glob('*.js'));file.write_text(file.read_text()+'\nexport const bad = NaN === NaN;\n')
run('changed',['--cache','.cache','--changed','HEAD'],1);assert samples[-1]['files']==1
report={'cliVersion':json.loads((repo/'sdk/cli/package.json').read_text())['version'],'files':1000,'node':subprocess.check_output([node,'--version'],text=True).strip(),'cpuAffinity':[6,7],'fullMedianMs':statistics.median(s['wallMs'] for s in samples if s['label'].startswith('full-')),'cacheHitMedianMs':statistics.median(s['wallMs'] for s in samples if s['label'].startswith('cache-hit-')),'samples':samples,'valid':max(s['maxLoad'] for s in samples)<5,'notes':['Measures Git discovery, analyzer, policy and JSON serialization together.','Fresh process for every command; filesystem caches are not globally flushed.','Changed-source measurement deliberately introduces one real lint error and requires exit code 1.']}
out.write_text(json.dumps(report,indent=2)+'\n')
if not report['valid']:raise SystemExit('Load threshold exceeded; measurements invalid')
