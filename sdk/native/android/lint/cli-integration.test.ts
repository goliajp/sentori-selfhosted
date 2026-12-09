import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { swiftRuleset as ruleset } from '../../../cli/src/lint/rules.js'

// These tests launch real toolchains; include JVM/container startup on shared runners.
setDefaultTimeout(30_000)

if (!process.env.SENTORI_LINT_KOTLIN) throw Error('SENTORI_LINT_KOTLIN must point to the built analyzer')

let dir: string
const entry = resolve(import.meta.dir, '../../../cli/src/index.ts')
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sentori-lint-'))
  spawnSync('git', ['init', '-q', dir])
  writeFileSync(join(dir, 'sentori-lint.toml'), 'version = 1\n')
  // This protocol peer intentionally uses markers, not Swift parsing. Actual
  // grammar and source locations are exercised by the Swift package tests.
  writeFileSync(join(dir, 'analyzer.cjs'), `#!${process.execPath}
const fs = require('node:fs'); const request = JSON.parse(fs.readFileSync(0, 'utf8'));
if (process.env.LINT_TEST_CRASH) process.exit(2);
if (process.env.LINT_TEST_ADD_FILE) fs.writeFileSync('Added.swift', 'BAD');
const diagnostics = request.files.flatMap(path => fs.readFileSync(path, 'utf8').split('\\n').flatMap((line, i) => line.startsWith('BAD') ? [{path, rule: 'SWSAFE001', line: i + 1, column: 1}] : []));
console.log(JSON.stringify({version: 1, ruleset: ${JSON.stringify(ruleset)}, files: request.files, diagnostics}));
`, { mode: 0o755 })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
function cli(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [entry, 'lint', '--swift-analyzer', join(dir, 'analyzer.cjs'), '--format', 'json', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } })
}
describe('real Kotlin analyzer integration', () => {
  function real(args: string[] = []) {
    return cli(['--kotlin-analyzer', process.env.SENTORI_LINT_KOTLIN!, ...args])
  }
  test('not-null debt can only decrease; SARIF preserves rule and UTF-16 coordinates', () => {
    writeFileSync(join(dir, 'App.kt'), 'val label = "🦊"; val value = item!!\r\n')
    const report = real(['--format', 'sarif'])
    expect(report.status).toBe(1)
    const result = JSON.parse(report.stdout).runs[0].results[0]
    expect(result.ruleId).toBe('KTSAFE001')
    expect(result.locations[0].physicalLocation.region.startColumn).toBe(35)
    expect(real(['--baseline', 'baseline.json', '--init-baseline']).status).toBe(0)
    writeFileSync(join(dir, 'App.kt'), 'val value = item!!; val other = another!!\n')
    expect(real(['--baseline', 'baseline.json', '--update-baseline']).status).toBe(1)
    writeFileSync(join(dir, 'App.kt'), 'val value = item\n')
    expect(real(['--baseline', 'baseline.json', '--update-baseline']).status).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf8')).counts).toEqual({})
  })
  test('main runBlocking fails; test runBlocking is exempt; syntax errors fail closed', () => {
    writeFileSync(join(dir, 'App.kt'), 'import kotlinx.coroutines.runBlocking\nfun main() { runBlocking {} }')
    expect(real([]).status).toBe(1)
    expect(real(['--baseline', 'base.json', '--init-baseline']).status).toBe(1)
    expect(existsSync(join(dir, 'base.json'))).toBe(false)
    writeFileSync(join(dir, 'sentori-lint.toml'), 'version = 1\ntests = ["App.kt"]')
    expect(real([]).status).toBe(0)
    writeFileSync(join(dir, 'App.kt'), 'fun broken( {')
    expect(real([]).status).toBe(2)
  })
  test('mixed scans include both languages and reject fix before changing sources', () => {
    writeFileSync(join(dir, 'App.swift'), 'BAD\n')
    writeFileSync(join(dir, 'App.kt'), 'val value = item!!\n')
    const result = real([])
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout).language).toBe('mixed')
    expect(JSON.parse(result.stdout).results.map((r: {rule: string}) => r.rule).sort()).toEqual(['KTSAFE001', 'SWSAFE001'])
    expect(real(['--fix']).status).toBe(2)
    expect(readFileSync(join(dir, 'App.swift'), 'utf8')).toBe('BAD\n')
  })
})
