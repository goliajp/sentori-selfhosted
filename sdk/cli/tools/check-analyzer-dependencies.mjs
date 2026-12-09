// Publishing a CLI before an optional platform package exists silently leaves
// that platform without its analyzer. Require every pinned package first.
import assert from 'node:assert/strict';
import { webAnalyzerVersion } from '../lib/lint/web-rules.js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dependencies = { ...pkg.dependencies, ...pkg.optionalDependencies, '@goliapkg/sentori-lint-web': webAnalyzerVersion };
for (const [name, version] of Object.entries(dependencies)) {
  if (!name.startsWith('@goliapkg/sentori-lint-')) continue;
  assert(/^\d+\.\d+\.\d+$/.test(version), `${name} must have an exact version`);
  let published;
  try {
    published = JSON.parse(execFileSync('npm', ['view', `${name}@${version}`, 'version', '--json'], { encoding: 'utf8', timeout: 60_000 }));
  } catch {
    throw Error(`${name}@${version} is unavailable. Publish and verify the lint analyzer packages before publishing the CLI.`);
  }
  assert.equal(Array.isArray(published) ? published[0] : published, version);
  console.log(`Verified registry dependency ${name}@${version}`);
}
