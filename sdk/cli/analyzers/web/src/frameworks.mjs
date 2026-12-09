import { dirname, join, relative } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
export const frameworks = ['javascript','react','preact','solid','vue','wechat','uniapp','taro'];
export function projectResolver(root, projects = []) {
  const cache = new Map();
  const metadata = new Map();
  function nearest(directory) {
    if (cache.has(directory)) return cache.get(directory);
    const path = join(directory, 'package.json');
    if (existsSync(path)) {
      const source = readFileSync(path, 'utf8');
      let pkg; try { pkg = JSON.parse(source); } catch { throw Error(`Invalid package manifest: ${relative(root,path)}`); }
      metadata.set(relative(root,path), source);
      const deps = {...pkg.dependencies,...pkg.devDependencies,...pkg.peerDependencies};
      let found = [];
      if (deps['@tarojs/taro']) found.push(deps.vue && !deps.react ? 'vue' : 'taro');
      else if (deps['@dcloudio/uni-app']) found.push('uniapp');
      else for (const [key, framework] of [['solid-js','solid'],['preact','preact'],['react','react'],['vue','vue']]) if (deps[key]) found.push(framework);
      if (pkg.miniprogram) found.push('wechat');
      if (!found.length && directory !== root) found=nearest(dirname(directory));
      cache.set(directory,found); return found;
    }
    metadata.set(relative(root,path),null);
    const found = directory === root ? [] : nearest(dirname(directory));
    cache.set(directory,found); return found;
  }
  return {
    resolve(file, match) {
      const configured = projects.filter(p => match(p.path,file));
      if (configured.length > 1 && new Set(configured.map(p=>p.framework)).size > 1) throw Error(`Conflicting framework projects for ${file}; use disjoint paths.`);
      if (configured.length) return configured[0].framework;
      if (file.endsWith('.wxml') || file.endsWith('.wxs')) return 'wechat';
      const found = nearest(dirname(join(root,file)));
      if (file.endsWith('.vue')) return found.includes('uniapp') ? 'uniapp' : 'vue';
      const jsx = /\.[jt]sx$/.test(file);
      const relevant = jsx ? found.filter(f=>f!=='vue' && f!=='wechat') : found;
      if (relevant.length > 1 && jsx) throw Error(`Ambiguous JSX framework for ${file}; configure [[project]] with an explicit framework.`);
      return relevant.length === 1 ? relevant[0] : 'javascript';
    }, metadata,
    targets(file,match) {
      const configured=projects.filter(p=>match(p.path,file)&&p.targets!==undefined);
      if(new Set(configured.map(p=>JSON.stringify([...p.targets].sort()))).size>1)throw Error(`Conflicting target selections for ${file}`);
      return configured[0]?.targets??['H5','MP-WEIXIN'];
    },
  };
}
