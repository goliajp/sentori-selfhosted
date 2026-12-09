import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const build = JSON.parse(readFileSync('build.json', 'utf8'));
assert.equal(build.package, pkg.name);
assert.equal(build.version, pkg.version);
assert(Object.keys(build.sha256).some(path => path.startsWith('bin/')), 'No analyzer artifacts');
for (const [path, hash] of Object.entries(build.sha256)) {
  assert(!path.startsWith('/') && !path.split('/').includes('..'), `Invalid artifact path: ${path}`);
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), hash, `Artifact changed: ${path}`);
}
console.log(`Verified ${pkg.name}@${pkg.version}: ${build.analyzer}`);
