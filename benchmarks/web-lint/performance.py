#!/usr/bin/env python3
"""Fresh-process and diagnostic-cache measurements under bench-lock bench.
Reports sampled process-tree RSS (not PSS), source digests and runner load.
"""
import argparse,hashlib,json,os,pathlib,random,statistics,subprocess,time
import psutil,tempfile
p=argparse.ArgumentParser();p.add_argument('--output',required=True);p.add_argument('--only',help='Comma-separated variant names for an additional configuration lane');p.add_argument('--samples',type=int,default=3);p.add_argument('--threads',type=int,default=2);p.add_argument('--max-load',type=float,default=5.0);p.add_argument('--max-background-cores',type=float,default=0.5);p.add_argument('--workload',choices=['plain','react','vue','solid','preact','real-react'],default='plain');a=p.parse_args()
repo=pathlib.Path.cwd();out=pathlib.Path(a.output).resolve();out.parent.mkdir(parents=True,exist_ok=True)
if out.exists():raise SystemExit('Refusing to replace a measurement report; choose a new output filename')
if os.getloadavg()[0]>=1:raise SystemExit('Runner must be idle before measuring; current load='+str(os.getloadavg()[0]))
worker=repo/'benchmarks/web-lint/worker.mjs';modern=repo/'benchmarks/web-lint/tools/modern/node_modules';corpus=repo/'output/web-lint-performance'/a.workload;corpus.mkdir(parents=True,exist_ok=True)
profile='javascript' if a.workload=='plain' else a.workload
if a.workload=='real-react':
 root=repo/'webapp';files=sorted(str(f.relative_to(root)) for f in (root/'src').rglob('*') if f.is_file() and f.suffix in ['.js','.jsx','.ts','.tsx'] and not any(x in f.parts for x in ['__tests__','node_modules']) and not f.name.endswith(('.test.ts','.test.tsx','.d.ts')));profile='react'
else:
 root=corpus;files=[];count=1000 if a.workload=='plain' else 200
 (root/'package.json').write_text(json.dumps({'name':'sentori-perf-'+profile,'private':True,'type':'module','dependencies':{'solid-js':'1.9.18'} if profile=='solid' else {'preact':'11.2.0'} if profile=='preact' else {'vue':'3.5.45'} if profile=='vue' else {'react':'19.3.1'} if profile=='react' else {}}))
 (root/'tsconfig.json').write_text(json.dumps({'compilerOptions':{'strict':True,'target':'ESNext','module':'ESNext','moduleResolution':'Bundler','jsx':'preserve' if profile in ['solid','vue'] else 'react-jsx','jsxImportSource':'solid-js' if profile=='solid' else 'vue' if profile=='vue' else 'preact' if profile=='preact' else 'react','allowJs':True,'checkJs':True,'noEmit':True,'types':[],'skipLibCheck':True,'moduleDetection':'force'},'include':['**/*']}))
 if not (root/'node_modules').exists():(root/'node_modules').symlink_to(modern,target_is_directory=True)
 for i in range(count):
  ext='js' if profile=='javascript' else 'vue' if profile=='vue' else 'tsx';name=f'App{i:04d}.{ext}'
  if profile=='javascript':code='\n'.join(f'export function sum{j}(value) {{ const mapped = value.map(n => n * 2); return mapped.reduce((a,b)=>a+b,0); }}' for j in range(20))
  elif profile=='vue':code='<script setup lang="ts">import{computed}from"vue";const props=defineProps<{name:string;items:number[]}>();const title=computed(()=>props.name.toUpperCase());</script><template><section><h1>{{title}}</h1><div v-for="n in props.items" :key="n">{{n}}</div></section></template>'
  elif profile=='solid':code='import{For}from"solid-js";export function App(props:{name:string;items:number[]}){return <section><h1>{props.name}</h1><For each={props.items}>{n=><div>{n}</div>}</For></section>}'
  else:code=f'import{{useState,useMemo}}from"{"preact/hooks" if profile=="preact" else "react"}";export function App(props:{{name:string;items:number[]}}){{const[n,setN]=useState(0);const total=useMemo(()=>props.items.reduce((a,b)=>a+b,0),[props.items]);return <section><h1>{{props.name}}</h1><button type="button" onClick={{()=>setN(n+1)}}>{{n+total}}</button>{{props.items.map(item=><div key={{item}}>{{item}}</div>)}}</section>}}'
  (root/name).write_text(code);files.append(name)
assert files
cache_parent=out.parent/'caches';cache_parent.mkdir(exist_ok=True);cache_root=pathlib.Path(tempfile.mkdtemp(prefix=out.stem+'-',dir=cache_parent))
code_inputs=sorted(set([*list((repo/'benchmarks/web-lint').glob('*.mjs')),*list((repo/'sdk/cli/analyzers/web/src').glob('*.mjs')),*list((repo/'output/comparison-before/src').glob('*.mjs')),*list((repo/'output/comparison-optimized63/src').glob('*.mjs')),*list((repo/'output/comparison-js75/src').glob('*.mjs')),repo/'sdk/cli/analyzers/web/package.json',*list((repo/'benchmarks/web-lint/tools').glob('*/package-lock.json'))]))
def code_digest():return hashlib.sha256(b''.join(str(p.relative_to(repo)).encode()+b'\0'+p.read_bytes() for p in code_inputs)).hexdigest()
initial_code_digest=code_digest()
source_digest=hashlib.sha256()
for name in files:source_digest.update(name.encode()+b'\0'+(root/name).read_bytes())
initial_digest=source_digest.hexdigest()
affinity=os.sched_getaffinity(0);capacities={n:int(pathlib.Path(f'/sys/devices/system/cpu/cpu{n}/cpu_capacity').read_text()) if pathlib.Path(f'/sys/devices/system/cpu/cpu{n}/cpu_capacity').exists() else 0 for n in affinity};selected=sorted(affinity,key=lambda n:(capacities[n],n),reverse=True)[:a.threads]
node=subprocess.check_output(['which','node'],text=True).strip();samples=[];failed_variants=set()
variants=[('sentori-1.13.1','sentori','matched',str(repo/'output/comparison-before/src/main.mjs'),False),('sentori-optimized-same63','sentori','matched',str(repo/'output/comparison-optimized63/src/main.mjs'),False),('sentori-new-ast','sentori','strong',None,False),('sentori-new-typed','sentori','strong',None,profile!='vue'),('eslint-strongest','eslint','strong',None,False),('oxlint-strongest','oxlint','strong',None,False),('oxlint-maximal','oxlint','maximal',None,False),('biome-strongest','biome','strong',None,False)]
if profile=='react' and (repo/'output/comparison-js75/src/main.mjs').exists():variants.append(('sentori-js-compiler-reference','sentori','strong',str(repo/'output/comparison-js75/src/main.mjs'),False))
if profile=='vue':variants=[v for v in variants if v[0]!='sentori-new-typed']
if profile=='javascript':variants += [('eslint-same-core','eslint','matched',None,False),('oxlint-same-core','oxlint','matched',None,False),('biome-same-core','biome','matched',None,False)]
if a.only:variants=[v for v in variants if v[0] in a.only.split(',')]
assert variants,'No selected variants'
def run(variant,iteration,cache=False):
 name,tool,config,entry,typed=variant
 if name in failed_variants:return
 request={'root':str(root),'files':files,'profile':profile,'configuration':config,'threads':a.threads,'typeAware':typed,'concurrency':'auto'}
 if entry:request['entry']=entry
 if cache:request['cache']=str(cache_root/name)
 own=out.parent/'streams'/out.stem;own.mkdir(parents=True,exist_ok=True);stamp=f'{a.workload}-{name}-{iteration}';stdout=own/(stamp+'.json');stderr=own/(stamp+'.stderr')
 start=time.perf_counter();peak=0;loads=[];owned_cpu=0;previous_cpu={}
 system_start=psutil.cpu_times();busy=lambda t:sum(t)-t.idle-getattr(t,'iowait',0)
 with stdout.open('wb') as so,stderr.open('wb') as se:
  child=subprocess.Popen(['taskset','-c',','.join(map(str,selected)),node,str(worker),tool],stdin=subprocess.PIPE,stdout=so,stderr=se,env={**os.environ,'GOMAXPROCS':str(a.threads),'BIOME_MAX_THREADS':str(a.threads),'RAYON_NUM_THREADS':str(a.threads)})
  child.stdin.write(json.dumps(request).encode());child.stdin.close()
  while child.poll() is None:
   if time.perf_counter()-start>300:
    process=psutil.Process(child.pid);descendants=process.children(recursive=True)
    for item in reversed(descendants):
     try:item.terminate()
     except psutil.Error:pass
    process.terminate();psutil.wait_procs([process,*descendants],timeout=5)
    for item in [process,*descendants]:
     try:
      if item.is_running():item.kill()
     except psutil.Error:pass
    break
   try:
    process=psutil.Process(child.pid);tree=[process,*process.children(recursive=True)];rss=0
    for item in tree:
     try:
      rss+=item.memory_info().rss
      usage=item.cpu_times();current=usage.user+usage.system;owned_cpu+=max(0,current-previous_cpu.get(item.pid,0));previous_cpu[item.pid]=current
     except psutil.Error:pass
    peak=max(peak,rss)
   except psutil.Error:pass
   loads.append(os.getloadavg()[0]);time.sleep(.05)
  result=child.wait()
 elapsed=(time.perf_counter()-start)*1000;system_busy=max(0,busy(psutil.cpu_times())-busy(system_start));background_cpu=max(0,system_busy-owned_cpu)
 entry={'name':name,'iteration':iteration,'cache':cache,'wallMs':elapsed,'peakProcessTreeRssBytes':peak,'exitCode':result,'maxSampledLoad':max(loads,default=os.getloadavg()[0]),'systemBusyCpuSeconds':system_busy,'ownedCpuSeconds':owned_cpu,'estimatedBackgroundCpuSeconds':background_cpu,'stdout':str(stdout),'stderr':str(stderr)}
 if result==0:
  report=json.loads(stdout.read_text());entry['diagnostics']=len(report['diagnostics']);entry['fatalDiagnostics']=sum(d.get('fatal',False) or d.get('rule')=='parse-error' for d in report['diagnostics']);entry['metadata']=report['metadata']
 else:
  entry['error']=stderr.read_text()[:1500];failed_variants.add(name)
 samples.append(entry);print(name,iteration,round(elapsed),'ms',round(peak/1048576),'MiB','status',result,flush=True)
# Balanced deterministic order; no tool always benefits from the first/last slot.
for iteration in range(a.samples):
 order=variants[iteration%len(variants):]+variants[:iteration%len(variants)]
 for v in order:run(v,iteration)
# Persistent diagnostic caches are compared only where the configuration supports them.
for v in variants:
 if v[1]=='sentori' and not v[4] or v[0]=='eslint-same-core':
  run(v,'cache-fill',True)
  for iteration in range(a.samples):run(v,'cache-hit-'+str(iteration),True)
summary={}
for name in sorted({s['name'] for s in samples}):
 rows=[s for s in samples if s['name']==name and not s['cache']];ok=[s for s in rows if s['exitCode']==0 and not s.get('fatalDiagnostics')]
 summary[name]={'successfulRuns':len(ok),'runs':len(rows),'medianMs':statistics.median([s['wallMs'] for s in ok]) if ok else None,'maxRssBytes':max((s['peakProcessTreeRssBytes'] for s in ok),default=None),'diagnostics':ok[0].get('diagnostics') if ok else None}
final_digest=hashlib.sha256()
for name in files:final_digest.update(name.encode()+b'\0'+(root/name).read_bytes())
assert final_digest.hexdigest()==initial_digest,'source corpus changed during measurements'
assert code_digest()==initial_code_digest,'analyzer, toolchain locks or harness changed during measurements'
report={'workload':a.workload,'profile':profile,'files':len(files),'sourceDigest':initial_digest,'allCodeAndLocksDigest':initial_code_digest,'harnessDigest':hashlib.sha256(b''.join(p.read_bytes() for p in sorted((repo/'benchmarks/web-lint').glob('*.mjs')))).hexdigest(),'analyzerDigest':hashlib.sha256(b''.join(p.read_bytes() for p in sorted((repo/'sdk/cli/analyzers/web/src').glob('*.mjs')))).hexdigest(),'node':subprocess.check_output([node,'--version'],text=True).strip(),'machine':os.uname().machine,'cpuAffinity':selected,'cpuCapacities':capacities,'threads':a.threads,'samplesPerTool':a.samples,'summary':summary,'samples':samples,'maxLoadThreshold':a.max_load,'maxBackgroundCoresThreshold':a.max_background_cores,'estimatedMeanBackgroundCores':sum(s['estimatedBackgroundCpuSeconds'] for s in samples)/(sum(s['wallMs'] for s in samples)/1000),'valid':max(s['maxSampledLoad'] for s in samples)<a.max_load and sum(s['estimatedBackgroundCpuSeconds'] for s in samples)/(sum(s['wallMs'] for s in samples)/1000)<a.max_background_cores,'maxSampledLoad':max(s['maxSampledLoad'] for s in samples),'notes':['Fresh-process times include process startup; filesystem caches are not globally flushed.','RSS is the sampled sum over the complete owned process tree, not PSS.','Strongest configurations have different rule coverage; compare detection results alongside timings.','sentori-optimized-same63 isolates implementation changes from new rule coverage.','Pinned identical CPU affinity for every tool; 50ms process-tree sampling.']}
out.write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(summary,indent=2),flush=True)
if not report['valid']:raise SystemExit('Load threshold exceeded; measurement invalid')
