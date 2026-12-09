// Stage only verified, relocatable analyzer artifacts into their npm packages.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { values } = parseArgs({ options: {
  language: { type: 'string' }, input: { type: 'string' }, 'swift-license': { type: 'string' },
} });
assert(['swift', 'kotlin'].includes(values.language), '--language swift|kotlin is required');
assert(values.input, '--input binary|installDist-directory is required');
const language = values.language, input = resolve(values.input);
const suffix = language === 'swift' ? `swift-${process.platform}-${process.arch}` : 'kotlin';
const destination = join(root, 'sdk/cli/analyzers', suffix);
const pkg = JSON.parse(readFileSync(join(destination, 'package.json'), 'utf8'));
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024, ...options });
for (const path of ['bin', 'lib', 'licenses', 'build.json']) rmSync(join(destination, path), { recursive: true, force: true });
mkdirSync(join(destination, 'licenses'), { recursive: true });
copyFileSync(join(root, 'sdk/cli/tools/verify-analyzer-package.mjs'), join(destination, 'verify.mjs'));
for (const name of ['LICENSE-APACHE', 'LICENSE-MIT']) copyFileSync(join(root, name), join(destination, 'licenses', name));

let executable, args = [], linkage = '';
if (language === 'swift') {
  const kind = run('file', ['-b', input]);
  assert(process.arch === 'arm64' ? /arm64/.test(kind) : /x86-64|x86_64/.test(kind), `Wrong binary architecture: ${kind}`);
  linkage = run(process.platform === 'darwin' ? 'otool' : 'ldd', ['-L', input].filter(arg => process.platform === 'darwin' || arg !== '-L'));
  if (process.platform === 'darwin') linkage = linkage.split('\n').slice(1).join('\n');
  assert(!/not found|\/root\/|\/Users\/|\/Applications\/|\.build\//.test(linkage), `Non-relocatable linkage:\n${linkage}`);
  if (process.platform === 'linux') assert(!/libswift|libFoundation|libdispatch|libBlocksRuntime/.test(linkage), 'Linux must statically link the Swift runtime');
  mkdirSync(join(destination, 'bin'));
  executable = join(destination, 'bin/sentori-lint-swift');
  copyFileSync(input, executable); chmodSync(executable, 0o755);
  copyFileSync(join(root, 'sdk/native/ios/Lint/.build/checkouts/swift-syntax/LICENSE.txt'), join(destination, 'licenses/SwiftSyntax-LICENSE.txt'));
  if (process.platform === 'linux') {
    assert(values['swift-license'], 'Linux static runtime requires --swift-license');
    copyFileSync(values['swift-license'], join(destination, 'licenses/Swift-LICENSE.txt'));
  }
} else {
  cpSync(join(destination, 'upstream-licenses'), join(destination, 'licenses/kotlin'), { recursive: true });
  for (const part of ['bin', 'lib']) cpSync(join(input, part), join(destination, part), { recursive: true });
  const jars = readdirSync(join(destination, 'lib')).filter(name => name.endsWith('.jar')).sort();
  assert(jars.some(name => name.startsWith('sentori-lint-kotlin-')), 'Missing analyzer jar');
  assert(jars.some(name => name.startsWith('kotlin-compiler-embeddable-')), 'Missing PSI runtime');
  assert(existsSync(join(destination, 'bin/sentori-lint-kotlin')), 'Missing installDist launcher');
  for (const jar of jars) {
    const path = join(destination, 'lib', jar);
    const entries = run('unzip', ['-Z1', path]).trim().split('\n')
      .filter(name => !/\/$|\.class$/i.test(name) && /(^|\/)(license|notice|copying|copyright)([.\-_]|$)/i.test(name));
    for (const entry of entries) writeFileSync(join(destination, 'licenses', jar + '-' + entry.replaceAll('/', '_')), run('unzip', ['-p', path, entry]));
  }
  writeFileSync(join(destination, 'licenses/DEPENDENCIES.txt'), 'Bundled JVM artifacts (their embedded licenses are retained in the jars and copied here):\n' + jars.join('\n') + '\n');
  executable = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin/java') : 'java';
  args = ['-Xmx1g', '-Djava.awt.headless=true', '-cp', join(destination, 'lib/*'), 'jp.golia.sentori.lint.Main'];
}
const version = run(executable, [...args, '--version']).trim();
const response = JSON.parse(run(executable, args, { input: JSON.stringify({ version: 1, files: [] }) }));
assert.equal(response.version, 1); assert.deepEqual(response.files, []); assert.deepEqual(response.diagnostics, []);
const files = {};
function hashes(path) {
  for (const entry of readdirSync(join(destination, path), { withFileTypes: true })) {
    const name = join(path, entry.name);
    if (entry.isDirectory()) hashes(name);
    else { assert(entry.isFile(), `Unexpected symlink: ${name}`); files[name] = createHash('sha256').update(readFileSync(join(destination, name))).digest('hex'); }
  }
}
hashes('bin'); if (existsSync(join(destination, 'lib'))) hashes('lib'); hashes('licenses');
writeFileSync(join(destination, 'build.json'), JSON.stringify({ package: pkg.name, version: pkg.version, analyzer: version, ruleset: response.ruleset, linkage, sha256: files }, null, 2) + '\n');
console.log(`PASS staged ${pkg.name}@${pkg.version}: ${version}, protocol 1, ${Object.keys(files).length} files`);
