#!/usr/bin/env python3
"""Reconstruct released and equal-catalog analyzer snapshots from version control."""
import pathlib,subprocess,shutil
repo=pathlib.Path.cwd();prefix='sdk/cli/analyzers/web';revision='830c0d6e'
files=subprocess.check_output(['git','ls-tree','-r','--name-only',revision,'--',prefix+'/src',prefix+'/package.json'],text=True).splitlines()
for kind in ['comparison-before','comparison-optimized63']:
 out=repo/'output'/kind;out.mkdir(parents=True,exist_ok=True)
 for name in files:
  relative=pathlib.Path(name).relative_to(prefix);target=out/relative;target.parent.mkdir(parents=True,exist_ok=True)
  target.write_bytes(subprocess.check_output(['git','show',revision+':'+name]))
 if kind=='comparison-optimized63':
  for source in (repo/prefix/'src').glob('*.mjs'):
   if source.name!='catalog.mjs':shutil.copyfile(source,out/'src'/source.name)
 link=out/'node_modules'
 if not link.exists():link.symlink_to(pathlib.Path('../../sdk/cli/analyzers/web/node_modules'),target_is_directory=True)
 print(kind,revision)
