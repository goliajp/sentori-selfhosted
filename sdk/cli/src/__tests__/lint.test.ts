import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isTest, parseConfig, selected } from '../lint/config.js'
import { initBaseline, lowerBaseline, makeReport, validateBaseline, validateResponse, sarif } from '../lint/report.js'
import { swiftRuleset as ruleset, kotlinRuleset } from '../lint/rules.js'

const config = () => parseConfig('version = 1\ninclude = ["**"]')
const finding = (rule = 'SWSAFE001', path = 'App.swift', line = 1) => ({ rule, path, line, column: 1 })

describe('lint policy', () => {
  test('allowance counts are strict integers and preserve old policy hashes when omitted', () => {
    const source = 'version = 1\n[[allow]]\nrule = "SWCON001"\npath = "App.swift"\nreason = "Reviewed lock"\n'
    expect(parseConfig(source).allow[0]).toEqual({ rule: 'SWCON001', path: 'App.swift', reason: 'Reviewed lock' })
    for (const n of ['0', '1', '9007199254740991']) expect(parseConfig(source + `count = ${n}`).allow[0].count).toBe(Number(n))
    for (const n of ['-1', '1.5', '"1"', 'true', '01', '1e2', '9007199254740992']) expect(() => parseConfig(source + `count = ${n}`)).toThrow('safe integer')
    expect(() => parseConfig(source + 'count = 1\ncount = 2')).toThrow('duplicate')
  })
  test('bounded allowances fail the whole rule/file group and cannot enter baselines', () => {
    const c = parseConfig('version = 1\n[[allow]]\nrule = "SWCON001"\npath = "**/*.swift"\nreason = "Reviewed lock"\ncount = 1')
    const first = finding('SWCON001'), second = finding('SWCON001', 'App.swift', 2)
    const clean = makeReport(['App.swift'], [first], c)
    expect(clean.regressions).toHaveLength(0)
    expect(clean.results[0].allowance).toBe('Reviewed lock')
    const b = initBaseline(clean, c)
    const bad = makeReport(['App.swift'], [first, second], c, b)
    expect(bad.regressions).toEqual([{ path: 'App.swift', rule: 'SWCON001', count: 2, allowed: 1, kind: 'allowance-count' }])
    expect(bad.results.every(r => !r.allowance && r.allowanceLimit === 1 && r.allowanceCount === 2)).toBe(true)
    expect(makeReport(['App.swift'], [second, first], c, b)).toEqual(bad)
    expect(() => initBaseline(bad, c)).toThrow('allowance count')
    expect(() => lowerBaseline(bad, b)).toThrow('exceed')
    const s = sarif(bad) as any
    expect(s.runs[0].results.every((r: any) => !r.suppressions && r.properties.allowanceLimit === 1)).toBe(true)
    expect((sarif(clean) as any).runs[0].results[0].suppressions[0].justification).toBe('Reviewed lock')
    const other = finding('SWCON001', 'Other.swift')
    expect(makeReport(['App.swift', 'Other.swift'], [first, other], c).regressions).toHaveLength(0)
  })
  test('overlapping allowances use the tightest budget and a baseline cannot hide overflow', () => {
    const c = config()
    c.allow = [{ rule: 'SWSAFE001', path: '**', reason: 'Legacy' }, { rule: 'SWSAFE001', path: 'App.swift', reason: 'Reviewed', count: 0 }]
    const b = initBaseline(makeReport(['App.swift'], [finding()], config()), c)
    const bad = makeReport(['App.swift'], [finding()], c, b)
    expect(bad.regressions[0]).toEqual({ path: 'App.swift', rule: 'SWSAFE001', count: 1, allowed: 0, kind: 'allowance-count' })
    expect(() => initBaseline(bad, c)).toThrow('allowance count')
    expect(makeReport(['App.swift'], [finding()], { ...c, allow: [...c.allow].reverse() }, b)).toEqual(bad)
    expect(() => validateBaseline(b, { ...c, allow: [{ ...c.allow[1], count: 1 }] })).toThrow('scope')
  })
  test('insight scopes keep test functions and skip generated paths case insensitively', () => {
    const c = parseConfig(readFileSync(resolve(import.meta.dir, '../../examples/insight-lint.toml'), 'utf8'))
    expect(selected('insight-common-ios/App.swift', c)).toBe(true)
    for (const p of ['insight-consumer-ios/A.swift', 'insight-common-ios/Theme/gEnErAtEd/Foo.swift', 'insight-ios/IconGenerated.swift']) expect(selected(p, c)).toBe(false)
    expect(selected('insight-common-ios/Tests/A.swift', c)).toBe(true)
    expect(isTest('insight-ios/FooTest.swift', c)).toBe(true)
  })
  test('allows require known rules, paths and meaningful reasons', () => {
    const prefix = 'version = 1\n[[allow]]\nrule = "SWCON001"\npath = "App.swift"\n'
    expect(() => parseConfig(prefix)).toThrow('nonempty reason')
    expect(() => parseConfig(prefix + 'reason = "   "')).toThrow('nonempty reason')
    expect(parseConfig(prefix + 'reason = "Protected by a lock # verified"').allow[0].reason).toContain('# verified')
    expect(() => parseConfig(prefix.replace('SWCON001', 'TYPO') + 'reason = "reviewed"')).toThrow('known rule')
  })
  test('rejects unsupported and duplicate configuration rather than silently weakening policy', () => {
    for (const text of ['version = 1\nversion = 1', 'version = 1\nunknown = "x"', 'version = 1\n[rules]\nTYPO = "off"', 'version = 1\n[rules]\nSWCON001 = "off"', 'version = 1\nexcludePathRegex = ["("]']) expect(() => parseConfig(text)).toThrow()
  })
  test('counts by rule and file, new files start at zero, warning is non-blocking', () => {
    const c = config(), old = makeReport(['App.swift'], [finding()], c)
    const b = initBaseline(old, c)
    expect(makeReport(['App.swift'], [finding()], c, b).regressions).toHaveLength(0)
    expect(makeReport(['App.swift'], [finding(), finding('SWSAFE001', 'App.swift', 2)], c, b).regressions).toHaveLength(1)
    expect(makeReport(['New.swift'], [finding('SWSAFE001', 'New.swift')], c, b).regressions[0].allowed).toBe(0)
    c.rules.SWSAFE001 = 'warn'
    expect(makeReport(['App.swift'], [finding()], c).regressions).toHaveLength(0)
  })
  test('baseline updates cannot add debt, and cannot absorb concurrency escape hatches', () => {
    const c = config(), b = initBaseline(makeReport(['App.swift'], [finding()], c), c)
    const clean = makeReport(['App.swift'], [], c, b)
    expect(clean.baselineCanDecrease).toBe(true)
    expect(lowerBaseline(clean, b).counts).toEqual({})
    expect(() => lowerBaseline(makeReport(['New.swift'], [finding('SWSAFE001', 'New.swift')], c, b), b)).toThrow('exceed')
    expect(() => initBaseline(makeReport(['App.swift'], [finding('SWCON001')], c), c)).toThrow('allowance')
  })
  test('configuration changes and forged baseline entries are rejected', () => {
    const c = config(), b = initBaseline(makeReport(['App.swift'], [finding()], c), c)
    expect(validateBaseline(b, c)).toEqual(b)
    expect(() => validateBaseline(b, { ...c, exclude: ['App.swift'] })).toThrow('scope')
    expect(() => validateBaseline({ ...b, counts: { 'App.swift': { SWCON001: 3 } } }, c)).toThrow('invalid baseline')
  })
  test('length targets ratchet but crossing a hard limit fails even at the same count', () => {
    const c = config(), length = { ...finding('SWMAINT001'), measured: 51 }
    const b = initBaseline(makeReport(['App.swift'], [length], c), c)
    expect(makeReport(['App.swift'], [{ ...length, measured: 200 }], c, b).regressions).toHaveLength(0)
    const hard = makeReport(['App.swift'], [{ ...length, measured: 201 }], c, b)
    expect(hard.regressions[0].kind).toBe('hard-limit')
    expect(() => initBaseline(hard, c)).toThrow('hard limits')
    expect(() => lowerBaseline(hard, b)).toThrow('exceed')
    const warningConfig = { ...c, rules: { SWMAINT001: 'warn' as const } }
    expect(makeReport(['App.swift'], [length], warningConfig).regressions).toHaveLength(0)
    expect(makeReport(['App.swift'], [{ ...length, measured: 201 }], warningConfig).regressions[0].kind).toBe('hard-limit')
  })
  test('tests participate only in function length, and Bool parameters default to warnings', () => {
    const c = parseConfig('version = 1\ntests = ["**/*Test.swift"]')
    const path = 'AppTest.swift'
    const report = makeReport([path], [finding('SWCON001', path), { ...finding('SWMAINT001', path), measured: 51 }, { ...finding('SWMAINT002', path), measured: 501 }, finding('SWAPI002', path)], c)
    expect(report.results.map(r => r.rule)).toEqual(['SWMAINT001'])
    const bool = makeReport(['App.swift'], [finding('SWAPI002')], c)
    expect(bool.results[0].level).toBe('warn')
    expect(bool.regressions).toHaveLength(0)
    const parameters = { ...finding('SWAPI001'), measured: 6 }
    const warning = makeReport(['App.swift'], [parameters], c)
    expect(warning.results[0].level).toBe('warn')
    expect(warning.regressions).toHaveLength(0)
    expect(makeReport(['App.swift'], [parameters], { ...c, rules: { SWAPI001: 'error' } }).regressions).toHaveLength(1)
  })
  test('analyzer measurements are required for threshold rules', () => {
    const response = (diagnostics: unknown[]) => ({ version: 1, ruleset, files: ['App.swift'], diagnostics })
    expect(() => validateResponse(response([finding('SWMAINT001')]), ['App.swift'])).toThrow('measurement')
    expect(() => validateResponse(response([{ ...finding('SWMAINT001'), measured: 50 }]), ['App.swift'])).toThrow('measurement')
    expect(validateResponse(response([{ ...finding('SWMAINT001'), measured: 51 }]), ['App.swift'])).toHaveLength(1)
  })
  test('allowance remains visible in SARIF with UTF-16 columns and escaped URI', () => {
    const c = parseConfig('version = 1\n[[allow]]\nrule = "SWCON001"\npath = "A #é.swift"\nreason = "Protected by Lock"')
    const r = makeReport(['A #é.swift'], [finding('SWCON001', 'A #é.swift')], c)
    expect(r.regressions).toHaveLength(0)
    const s = sarif(r) as any
    expect(s.runs[0].columnKind).toBe('utf16CodeUnits')
    expect(s.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe('A%20%23%C3%A9.swift')
    expect(s.runs[0].results[0].suppressions[0].justification).toBe('Protected by Lock')
  })
  test('analyzer omission, duplicate diagnostics and unknown rules fail closed', () => {
    const good = { version: 1, ruleset, files: ['App.swift'], diagnostics: [finding()] }
    expect(validateResponse(good, ['App.swift'])).toEqual([finding()])
    for (const bad of [{ ...good, files: [] }, { ...good, diagnostics: [finding(), finding()] }, { ...good, diagnostics: [finding('UNKNOWN')] }, { ...good, diagnostics: [{ ...finding(), line: 0 }] }]) expect(() => validateResponse(bad, ['App.swift'])).toThrow()
  })
})

let dir: string
const entry = resolve(import.meta.dir, '../index.ts')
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
describe('lint CLI failure and baseline contracts', () => {
  test('allowance overflow fails CLI and never initializes or updates a baseline', () => {
    writeFileSync(join(dir, 'sentori-lint.toml'), 'version = 1\n[[allow]]\nrule = "SWSAFE001"\npath = "App.swift"\nreason = "Reviewed"\ncount = 1\n')
    writeFileSync(join(dir, 'App.swift'), 'BAD\n')
    expect(cli(['--baseline', 'base.json', '--init-baseline']).status).toBe(0)
    const before = readFileSync(join(dir, 'base.json'), 'utf8')
    writeFileSync(join(dir, 'App.swift'), 'BAD\nBAD\n')
    const bad = cli(['--baseline', 'base.json', '--update-baseline'])
    expect(bad.status).toBe(1)
    expect(JSON.parse(bad.stdout).regressions[0].kind).toBe('allowance-count')
    expect(readFileSync(join(dir, 'base.json'), 'utf8')).toBe(before)
    expect(cli(['--baseline', 'new.json', '--init-baseline']).status).toBe(1)
    expect(existsSync(join(dir, 'new.json'))).toBe(false)
  })
  test('untracked new files fail; initialize once, then only lower', () => {
    writeFileSync(join(dir, 'App.swift'), 'BAD\nBAD\n')
    expect(cli([]).status).toBe(1)
    expect(cli(['--baseline', 'baseline.json', '--init-baseline']).status).toBe(0)
    const original = readFileSync(join(dir, 'baseline.json'), 'utf8')
    expect(cli(['--baseline', 'baseline.json', '--init-baseline']).status).toBe(2)
    writeFileSync(join(dir, 'New.swift'), 'BAD\n')
    expect(cli(['--baseline', 'baseline.json', '--update-baseline']).status).toBe(1)
    expect(readFileSync(join(dir, 'baseline.json'), 'utf8')).toBe(original)
    rmSync(join(dir, 'New.swift'))
    writeFileSync(join(dir, 'App.swift'), 'BAD\n')
    expect(cli(['--baseline', 'baseline.json', '--update-baseline']).status).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf8')).counts['App.swift'].SWSAFE001).toBe(1)
  })
  test('partial scan or analyzer failure never writes a baseline', () => {
    writeFileSync(join(dir, 'App.swift'), 'BAD\n')
    expect(cli(['App.swift', '--baseline', 'base.json', '--init-baseline']).status).toBe(2)
    expect(cli(['--changed', 'HEAD', '--baseline', 'base.json', '--init-baseline']).status).toBe(2)
    expect(cli(['--baseline', 'base.json', '--init-baseline'], { LINT_TEST_CRASH: '1' }).status).toBe(2)
    expect(existsSync(join(dir, 'base.json'))).toBe(false)
  })
  test('changed scan includes untracked files even with no tracked diff', () => {
    writeFileSync(join(dir, 'App.swift'), 'clean\n')
    spawnSync('git', ['add', '.'], { cwd: dir })
    spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial'], { cwd: dir })
    writeFileSync(join(dir, 'New.swift'), 'BAD\n')
    const r = cli(['--changed', 'HEAD'])
    expect(r.status).toBe(1)
    expect(JSON.parse(r.stdout).files).toEqual(['New.swift'])
  })
  test('source added during analysis prevents an incomplete baseline snapshot', () => {
    writeFileSync(join(dir, 'App.swift'), 'clean\n')
    expect(cli(['--baseline', 'base.json', '--init-baseline'], { LINT_TEST_ADD_FILE: '1' }).status).toBe(2)
    expect(existsSync(join(dir, 'base.json'))).toBe(false)
  })
  test('selected Kotlin files require a Kotlin analyzer', () => {
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/App.kt'), 'class App')
    expect(cli(['--kotlin-analyzer', join(dir, 'missing-analyzer')]).status).toBe(2)
  })
})

describe('Kotlin protocol and policy', () => {
  test('rejects cross-language diagnostics and mismatched analyzers', () => {
    const files = ['App.kt']
    const response = { version: 1, ruleset: kotlinRuleset, files, diagnostics: [finding('KTSAFE001', 'App.kt')] }
    expect(validateResponse(response, files, 'kotlin')).toHaveLength(1)
    expect(() => validateResponse(response, files, 'swift')).toThrow()
    expect(() => validateResponse({ ...response, diagnostics: [finding('SWSAFE001', 'App.kt')] }, files, 'kotlin')).toThrow()
  })
  test('test functions retain hard limits while main-source concurrency cannot be baselined', () => {
    const c = parseConfig('version = 1\ntests = ["**/src/test/**"]')
    const path = 'app/src/test/Test.kt'
    const r = makeReport([path], [finding('KTCON002', path), finding('KTSAFE001', path), { ...finding('KTMAINT001', path), measured: 201 }], c)
    expect(r.results).toHaveLength(1)
    expect(r.regressions[0].kind).toBe('hard-limit')
    expect(() => initBaseline(makeReport(['Main.kt'], [finding('KTCON001', 'Main.kt')], c), c)).toThrow('allowance')
    const report = makeReport(['Main.kt'], [finding('KTSAFE001', 'Main.kt')], c)
    const baseline = initBaseline(report, c)
    expect(validateBaseline(baseline, c)).toEqual(baseline)
    expect(makeReport(['Main.kt'], report.results, c, baseline).regressions).toHaveLength(0)
  })
})
