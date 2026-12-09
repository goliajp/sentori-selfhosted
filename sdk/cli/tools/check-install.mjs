#!/usr/bin/env node
// Test the consumer artifact, including executable links. Optional registry spec
// is used after publishing; default packs the already-built working tree.
import assert from 'node:assert/strict';
import { webAnalyzerVersion } from '../lib/lint/web-rules.js';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
assert.equal(readFileSync(resolve(pkg, '../../docs/cli.md'), 'utf8'),
  readFileSync(join(pkg, 'README.md'), 'utf8')
    .replaceAll('../../LICENSE-', '../LICENSE-')
    .replaceAll('(../../docs/', '(')
    .replaceAll('(LINT.md)', '(cli-lint.md)')
    .replaceAll('(WEB_LINT.md)', '(cli-web-lint.md)'),
  'Published CLI README and /docs/cli must describe the same workflow');
const manifest = JSON.parse(readFileSync(join(pkg, 'package.json')));
const version = manifest.version;
for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies']) assert(!manifest[key]?.['@goliapkg/sentori-lint-web'], 'Web analyzer must stay outside the default dependency graph');
const root = mkdtempSync(join(tmpdir(), 'sentori-cli-install-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('SENTORI_')));
function run(command, args, expected = 0) {
  const r = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', timeout: 180_000 });
  assert.equal(r.status, expected, `${command} ${args.join(' ')}\n${r.error ?? ''}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}
function cli(...args) { return run('npx', ['--no-install', 'sentori', ...args]); }
function pack(directory) {
  const result = JSON.parse(run('npm', ['pack', directory, '--ignore-scripts', '--json', '--pack-destination', root]));
  const entries = Array.isArray(result) ? result : Object.values(result);
  assert.equal(entries.length, 1, 'npm pack must produce exactly one package');
  return join(root, entries[0].filename);
}
try {
  writeFileSync(join(root, 'package.json'), '{"name":"sentori-install-check","private":true}');
  let spec = process.argv[2];
  if (spec && existsSync(spec)) spec = resolve(spec);
  // Optional additional tarballs exercise an exact cross-platform release bundle.
  const supplied = process.argv.slice(3).map(path => resolve(path));
  const webArtifact = supplied.find(path => /^goliapkg-sentori-lint-web-/.test(basename(path)));
  const artifacts = supplied.filter(path => path !== webArtifact);
  if (!spec) {
    spec = pack(pkg);
    // Source release validation uses the actual staged native artifacts. A
    // registry acceptance run never substitutes local dependencies.
    for (const name of ['kotlin', `swift-${process.platform}-${process.arch}`]) {
      const directory = join(pkg, 'analyzers', name);
      if (existsSync(join(directory, 'build.json'))) artifacts.push(pack(directory));
    }
  }
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', spec, ...artifacts]);
  const installed = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  for (const name of ['@goliapkg/sentori-lint-web', 'eslint', 'oxlint']) assert(!Object.keys(installed.packages).some(path => path.endsWith(`node_modules/${name}`)), `${name} leaked into native-only install`);
  const dependencies = run('npm', ['ls', '--all', '--parseable']).trim().split(/\r?\n/).length - 1;
  console.log(`PASS native-only default install: ${dependencies} packages; web analyzer, ESLint and Oxlint absent`);
  assert.equal(cli('--version').trim(), `sentori ${version}`);
  assert.equal(run('npx', ['--no-install', 'sentori-cli', '--version']).trim(), `sentori ${version}`);
  assert.match(cli('--help'), /upload all/);
  assert.match(cli('lint', '--help'), /Kotlin/);
  assert.match(cli('lint', '--version'), /0\.3\.0/);
  assert.equal(JSON.parse(cli('lint', '--explain', 'KTSAFE001')).id, 'KTSAFE001');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/app.ts'), 'export const value = 42\n');
  writeFileSync(join(root, 'app.map'), JSON.stringify({ version: 3, sources: ['src/app.ts'], names: [], mappings: 'AAAA' }));
  cli('init', '--api-url', 'http://127.0.0.1:1', '--release', 'install-check@1+1', '--sources', 'src', '--sourcemap', 'app.map');
  cli('config', 'validate');
  cli('upload', 'all', '--dry-run');
  cli('sources', 'pack', '--root', '.', '--release', 'install-check@1+1', '--output', 'sources.zip', 'src');
  assert.equal(readFileSync(join(root, 'sources.zip')).subarray(0, 2).toString(), 'PK');
  // With no credential, these gates must fail rather than report success.
  run('npx', ['--no-install', 'sentori', 'doctor'], 1);
  run('npx', ['--no-install', 'sentori', 'verify'], 1);
  run('git', ['init', '-q']);
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  mkdirSync(join(root, 'lint-fixture'));
  writeFileSync(join(root, 'lint-fixture/App.kt'), 'fun forced(value: String?): String = value!!\n');
  const swift = ['darwin-arm64', 'linux-x64'].includes(`${process.platform}-${process.arch}`);
  if (swift) writeFileSync(join(root, 'lint-fixture/App.swift'), 'func forced(_ value: String?) -> String { return value! }\n');
  writeFileSync(join(root, 'sentori-lint.toml'), 'version = 1\ninclude = ["lint-fixture/**"]\n');
  const report = JSON.parse(run('npx', ['--no-install', 'sentori', 'lint', '--format', 'json'], 1));
  assert.deepEqual(report.results.map(result => result.rule).sort(), swift ? ['KTSAFE001', 'SWSAFE003'] : ['KTSAFE001']);
  cli('lint', '--baseline', 'lint-baseline.json', '--init-baseline');
  const sarif = JSON.parse(cli('lint', '--baseline', 'lint-baseline.json', '--format', 'sarif'));
  assert.equal(sarif.runs[0].results.length, swift ? 2 : 1);
  if (swift) {
    writeFileSync(join(root, 'lint-fixture/Unsafe.swift'), 'nonisolated(unsafe) var reviewedValue = 0\n');
    writeFileSync(join(root, 'allowance.toml'), 'version = 1\ninclude = ["lint-fixture/Unsafe.swift"]\n[[allow]]\nrule = "SWCON001"\npath = "lint-fixture/Unsafe.swift"\nreason = "Reviewed fixture"\ncount = 1\n');
    cli('lint', '--config', 'allowance.toml', '--baseline', 'capped.json', '--init-baseline');
    const before = readFileSync(join(root, 'capped.json'), 'utf8');
    writeFileSync(join(root, 'lint-fixture/Unsafe.swift'), 'nonisolated(unsafe) var reviewedValue = 0\nnonisolated(unsafe) var newValue = 0\n');
    const capped = JSON.parse(run('npx', ['--no-install', 'sentori', 'lint', '--config', 'allowance.toml', '--baseline', 'capped.json', '--update-baseline', '--format', 'json'], 1));
    assert.equal(capped.regressions[0].kind, 'allowance-count');
    assert.equal(capped.regressions[0].allowed, 1); assert.equal(capped.regressions[0].count, 2);
    assert.equal(readFileSync(join(root, 'capped.json'), 'utf8'), before);
  }
  const [major,minor] = process.versions.node.split('.').map(Number);
  if (major === 22 && minor >= 18 || major === 24 && minor >= 11 || major > 24) {
    writeFileSync(join(root, 'lint-fixture/App.vue'), '<script setup lang="ts">defineProps<{name:string}>()</script><template><div v-for="n in [1,2]">{{name}} {{n}}</div></template>');
    writeFileSync(join(root, 'lint-fixture/Page.wxml'), '<view wx:for="{{items}}">{{item.name}}</view>');
    writeFileSync(join(root, 'web-lint.toml'), 'version = 1\nlanguages = ["web"]\ninclude = ["lint-fixture/**"]\n');
    const missing = spawnSync('npx', ['--no-install', 'sentori', 'lint', '--config', 'web-lint.toml'], { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(missing.status, 2, missing.stderr);
    assert(missing.stderr.includes(`npm install --save-dev --save-exact @goliapkg/sentori-lint-web@${webAnalyzerVersion}`), missing.stderr);
    const addon = webArtifact ?? (process.argv[2] ? `@goliapkg/sentori-lint-web@${webAnalyzerVersion}` : pack(join(pkg, 'analyzers/web')));
    run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-dev', '--save-exact', addon]);
    const web = JSON.parse(run('npx', ['--no-install', 'sentori', 'lint', '--config', 'web-lint.toml', '--format', 'json'], 1));
    assert.equal(web.files.length, 2); assert.equal(web.web.profiles['lint-fixture/App.vue'], 'vue');
    assert(web.results.some(result => result.rule === 'MINI004'));
    assert(web.results.some(result => result.rule.startsWith('VUE')));
    cli('lint', '--config', 'web-lint.toml', '--baseline', 'web-baseline.json', '--init-baseline');
    cli('lint', '--config', 'web-lint.toml', '--baseline', 'web-baseline.json', '--cache', 'web-cache');
    const warm = JSON.parse(cli('lint', '--config', 'web-lint.toml', '--baseline', 'web-baseline.json', '--cache', 'web-cache', '--format', 'json'));
    assert.equal(warm.web.stats.cacheHits, 2);
    writeFileSync(join(root,'lint-fixture/dep.ts'),'export async function load(){return 1}');
    writeFileSync(join(root,'lint-fixture/caller.ts'),'import{load}from"./dep";load();');
    writeFileSync(join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{strict:true,target:'ESNext',module:'ESNext',moduleResolution:'Bundler',noEmit:true},include:['lint-fixture/**/*.ts']}));
    writeFileSync(join(root,'typed-lint.toml'),'version=1\nlanguages=["web"]\ntype_aware=true\ninclude=["lint-fixture/**/*.ts"]\n');
    const typed=JSON.parse(run('npx',['--no-install','sentori','lint','--config','typed-lint.toml','--format','json'],1));
    assert(typed.results.some(r=>r.rule==='TSTYPE001'&&r.path==='lint-fixture/caller.ts'));
    assert.deepEqual(typed.web.typeAnalysis.checkedFiles,['lint-fixture/caller.ts','lint-fixture/dep.ts']);
    console.log('PASS explicit web addon resolves its bundled type-analysis binary outside the source checkout');
  }
  console.log(`PASS installed CLI ${version}: both bins, upload workflows, native-only default install, explicit web addon, native/web baseline, SARIF and web cache; no analyzer environment overrides`);
} finally { rmSync(root, { recursive: true, force: true }); }
