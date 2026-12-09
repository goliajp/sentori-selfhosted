import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { swiftRuleset as ruleset } from '../../../cli/src/lint/rules.js'

// These tests launch real toolchains; include JVM/container startup on shared runners.
setDefaultTimeout(30_000)

if (!process.env.SENTORI_LINT_SWIFT) throw Error('SENTORI_LINT_SWIFT must point to the built analyzer')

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
describe('real Swift analyzer integration', () => {
  function real(args: string[] = []) {
    return spawnSync(process.execPath, [entry, 'lint', '--swift-analyzer', process.env.SENTORI_LINT_SWIFT!, '--format', 'json', ...args], { cwd: dir, encoding: 'utf8' })
  }
  test('all five rules cross the JSON boundary with correct Unicode/CRLF positions', () => {
    writeFileSync(join(dir, 'App.swift'), 'nonisolated(unsafe) var x = 0\r\nfinal class C: @unchecked Swift.Sendable {}\r\nlet label = "🦊"; let x = try! f()\r\nlet y = x as! String\r\nSwift.Task<Void, Never>.detached {}\r\n')
    const r = real()
    expect(r.status).toBe(1)
    const report = JSON.parse(r.stdout)
    expect(report.results.map((d: any) => d.rule)).toEqual(['SWCON001', 'SWCON002', 'SWSAFE001', 'SWSAFE002', 'SWCON003'])
    expect(report.results[2].line).toBe(3)
    expect(report.results[2].column).toBe(27)
  })
  test('a baselined long function cannot cross the hard limit at the same finding count', () => {
    const source = (lines: number) => ['func f() {', ...Array(lines - 2).fill('work()'), '}'].join('\n')
    writeFileSync(join(dir, 'App.swift'), source(51))
    expect(real(['--baseline', 'baseline.json', '--init-baseline']).status).toBe(0)
    const baseline = readFileSync(join(dir, 'baseline.json'), 'utf8')
    writeFileSync(join(dir, 'App.swift'), source(201))
    const result = real(['--baseline', 'baseline.json', '--update-baseline'])
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout).regressions[0].kind).toBe('hard-limit')
    expect(readFileSync(join(dir, 'baseline.json'), 'utf8')).toBe(baseline)
  })
  test('fix delegates formatting without removing a forced-try finding', () => {
    writeFileSync(join(dir, 'App.swift'), 'let x=try! f()\n')
    const r = real(['--fix'])
    expect(r.status).toBe(1)
    expect(readFileSync(join(dir, 'App.swift'), 'utf8')).toBe('let x = try! f()\n')
    expect(JSON.parse(r.stdout).results[0].rule).toBe('SWSAFE001')
  })
  test('malformed Swift cannot create a clean baseline', () => {
    writeFileSync(join(dir, 'App.swift'), 'func broken( {')
    const r = real(['--baseline', 'baseline.json', '--init-baseline'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('parse failed')
    expect(existsSync(join(dir, 'baseline.json'))).toBe(false)
  })
  test('source suppression comments have no effect; strings and checked operations are ignored', () => {
    writeFileSync(join(dir, 'App.swift'), '// sentori-lint: disable SWSAFE001\nlet x = try! f()\nlet text = "try! f()"\nlet y = try? f()\n')
    const r = real()
    expect(r.status).toBe(1)
    expect(JSON.parse(r.stdout).results).toHaveLength(1)
  })
})


