import { createHash } from 'node:crypto'
import { glob, isTest } from './config.js'
import { frameworks, type Config } from './config.js'
import { ruleById, rules, swiftRuleset, kotlinRuleset, webRuleset, policyRuleset, ruleLanguage, fileLanguage } from './rules.js'
import type { Level, Language } from './rules.js'
import { webTargets } from './web-rules.js'
export type Finding = { rule: string; path: string; line: number; column: number; measured?: number; message?: string; targets?: string[] }
export type Result = Finding & { level: Level; message: string; allowance?: string; hardLimitExceeded?: boolean; allowanceLimit?: number; allowanceCount?: number }
export type Baseline = { version: 1; ruleset: string; scope: string; counts: Record<string, Record<string, number>>; frameworks?: Record<string, string> }
export type Regression = { path: string; rule: string; count: number; allowed: number; kind: 'count' | 'hard-limit' | 'allowance-count' }
export type Report = {
  version: 1; ruleset: string; language: Language | 'mixed'; fullScan: boolean; files: string[]; results: Result[]
  regressions: Regression[]; baselineCanDecrease: boolean
  web?: WebDetails
}
export type WebDetails = { profiles: Record<string, string>; stats: { files: number; cacheHits: number }; typeAnalysis?: { checkedFiles: string[]; uncheckedFiles: string[] } }
export function webDetails(value: unknown, files: string[], typeAware=false): WebDetails {
  const d = value as WebDetails
  if (!d?.profiles || typeof d.profiles !== 'object' || Array.isArray(d.profiles)
    || JSON.stringify(Object.keys(d.profiles).sort()) !== JSON.stringify([...files].sort())
    || Object.values(d.profiles).some(p => !frameworks.includes(p as typeof frameworks[number]))
    || d.stats?.files !== files.length || !Number.isSafeInteger(d.stats?.cacheHits) || d.stats.cacheHits < 0 || d.stats.cacheHits > files.length) throw Error('invalid web analyzer coverage/profile metadata')
  if(typeAware||d.typeAnalysis!==undefined){const t=d.typeAnalysis;if(!t||!Array.isArray(t.checkedFiles)||!Array.isArray(t.uncheckedFiles)||t.checkedFiles.some(p=>typeof p!=='string'||!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(p))||t.uncheckedFiles.some(p=>typeof p!=='string')||JSON.stringify([...t.checkedFiles,...t.uncheckedFiles].sort())!==JSON.stringify([...files].sort()))throw Error('invalid or missing type-analysis coverage metadata');}
  return { profiles: d.profiles, stats: { files: d.stats.files, cacheHits: d.stats.cacheHits },...(d.typeAnalysis?{typeAnalysis:d.typeAnalysis}:{}) }
}
export function scope(config: Config): string {
  // A different policy is a migration, not an improvement. This also prevents
  // disabling/excluding rules or files from silently erasing baseline debt.
  return createHash('sha256').update(JSON.stringify({ ...config, rules: Object.fromEntries(Object.entries(config.rules).sort()) })).digest('hex')
}
export function validateBaseline(value: unknown, config: Config): Baseline {
  const b = value as Baseline
  if (!b || b.version !== 1 || b.ruleset !== policyRuleset(config.languages) || b.scope !== scope(config) || !b.counts || typeof b.counts !== 'object' || Array.isArray(b.counts)) {
    throw Error('baseline version/ruleset/scope mismatch; policy changes require an explicit baseline migration')
  }
  for (const [path, counts] of Object.entries(b.counts)) {
    if (!path || path.startsWith('/') || path.split('/').includes('..') || !/\.(swift|kt|[cm]?[jt]s|[jt]sx|vue|wxml|wxs)$/.test(path) || !counts || typeof counts !== 'object' || Array.isArray(counts)) throw Error('invalid baseline path/counts')
    for (const [id, count] of Object.entries(counts)) {
      if (!ruleById.has(id) || ruleLanguage(id) !== fileLanguage(path) || ruleById.get(id)!.allowlistOnly || !Number.isSafeInteger(count) || count < 0) throw Error(`invalid baseline count for ${path}: ${id}`)
    }
  }
  if (config.languages?.includes('web') || b.frameworks !== undefined) {
    if (!b.frameworks || typeof b.frameworks !== 'object' || Array.isArray(b.frameworks)) throw Error('web baseline requires framework metadata; initialize a reviewed baseline')
    for (const [path, framework] of Object.entries(b.frameworks)) {
      if (!path || path.startsWith('/') || path.split('/').includes('..') || !/\.(?:[cm]?[jt]s|[jt]sx|vue|wxml|wxs)$/.test(path)
        || !frameworks.includes(framework as typeof frameworks[number])) throw Error('invalid baseline framework metadata')
    }
  }
  return b
}
export function validateFrameworkPolicy(baseline: Baseline | undefined, details: WebDetails | undefined): void {
  if (!baseline?.frameworks || !details) return
  for (const [path, framework] of Object.entries(details.profiles)) {
    const previous = baseline.frameworks[path]
    if (previous !== undefined && previous !== framework) throw Error(`framework policy changed for ${path}: ${previous} -> ${framework}; initialize a reviewed baseline in a different file`)
  }
}
export function validateResponse(value: unknown, files: string[], language: Language = 'swift'): Finding[] {
  const response = value as { version: number; ruleset: string; files: string[]; diagnostics: Finding[] }
  if (!response || response.version !== 1 || response.ruleset !== ({ swift: swiftRuleset, kotlin: kotlinRuleset, web: webRuleset }[language]) || !Array.isArray(response.files)
      || JSON.stringify([...response.files].sort()) !== JSON.stringify([...files].sort()) || !Array.isArray(response.diagnostics)) throw Error('incomplete or incompatible analyzer response')
  const paths = new Set(files), seen = new Set<string>()
  for (const d of response.diagnostics) {
    if (!d || !ruleById.has(d.rule) || ruleLanguage(d.rule) !== language || fileLanguage(d.path) !== language || !paths.has(d.path) || !Number.isSafeInteger(d.line) || d.line < 1 || !Number.isSafeInteger(d.column) || d.column < 1) throw Error('invalid analyzer diagnostic')
    if (d.message !== undefined && (typeof d.message !== 'string' || !d.message.trim())) throw Error('invalid analyzer message')
    if (d.targets !== undefined && (language !== 'web' || !Array.isArray(d.targets) || !d.targets.length || new Set(d.targets).size !== d.targets.length
      || d.targets.some(t => !webTargets.includes(t as typeof webTargets[number])))) throw Error('invalid analyzer target context')
    const thresholds = ruleById.get(d.rule)!.thresholds
    if (thresholds && (!Number.isSafeInteger(d.measured) || d.measured! <= thresholds.target)) throw Error('missing or invalid analyzer measurement')
    if (!thresholds && d.measured !== undefined) throw Error('unexpected analyzer measurement')
    const key = JSON.stringify([d.rule, d.path, d.line, d.column])
    if (seen.has(key)) throw Error('duplicate analyzer diagnostic')
    seen.add(key)
  }
  // Diagnostics describe source facts; they cannot carry policy decisions from
  // an analyzer/cache (for example an old allowance or a forged severity).
  return response.diagnostics.map(d => ({ rule: d.rule, path: d.path, line: d.line, column: d.column,
    ...(d.measured !== undefined ? { measured: d.measured } : {}), ...(d.message !== undefined ? { message: d.message } : {}),
    ...(d.targets ? { targets: [...d.targets] } : {}) }))
}
export function makeReport(files: string[], findings: Finding[], config: Config, baseline?: Baseline, fullScan = true): Report {
  const applicable = findings.filter(d => !isTest(d.path, config) || ruleById.get(d.rule)!.tests)
  const totals = new Map<string, number>()
  const bucket = (d: Finding) => JSON.stringify([d.path, d.rule])
  for (const d of applicable) totals.set(bucket(d), (totals.get(bucket(d)) ?? 0) + 1)
  const results = applicable.map(d => {
    const rule = ruleById.get(d.rule)!
    const matches = config.allow.filter(a => a.rule === d.rule && glob(a.path).test(d.path))
    // Overlapping allowances never add budgets or bypass a narrower cap. Apply
    // the strictest match to the entire rule/file bucket, independent of order.
    const chosen = matches.reduce<Config['allow'][number] | undefined>((best, a) =>
      !best || (a.count ?? Infinity) < (best.count ?? Infinity) ? a : best, undefined)
    const allowanceCount = totals.get(bucket(d))!
    const allowance = chosen && (chosen.count === undefined || allowanceCount <= chosen.count) ? chosen.reason : undefined
    const capped = chosen?.count !== undefined ? { allowanceLimit: chosen.count, allowanceCount } : {}
    const hardLimitExceeded = rule.thresholds?.hard !== undefined && d.measured! > rule.thresholds.hard
    const configured = config.rules[d.rule] ?? rule.level
    const level: Level = configured === 'off' ? 'off' : hardLimitExceeded ? 'error' : configured
    const measured = rule.thresholds ? ` Measured ${d.measured} ${rule.thresholds.unit}; target ${rule.thresholds.target}${rule.thresholds.hard !== undefined ? `; hard limit ${rule.thresholds.hard}` : ''}.` : ''
    return { ...d, level, message: (d.message ?? rule.message) + measured, ...capped, ...(hardLimitExceeded ? { hardLimitExceeded: true } : {}), ...(allowance ? { allowance } : {}) }
  }).filter(d => d.level !== 'off').sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column || a.rule.localeCompare(b.rule))
  const counts = countResults(results)
  const regressions: Regression[] = []
  for (const [path, byRule] of Object.entries(counts)) {
    for (const [rule, count] of Object.entries(byRule)) {
      const allowed = ruleById.get(rule)!.allowlistOnly ? 0 : baseline?.counts[path]?.[rule] ?? 0
      const capped = results.find(d => d.path === path && d.rule === rule && d.allowanceLimit !== undefined)
      if (capped && capped.allowanceCount! > capped.allowanceLimit!) {
        regressions.push({ path, rule, count: capped.allowanceCount!, allowed: capped.allowanceLimit!, kind: 'allowance-count' })
        continue
      }
      const hard = results.some(d => d.path === path && d.rule === rule && d.hardLimitExceeded && !d.allowance)
      if (hard || count > allowed) regressions.push({ path, rule, count, allowed, kind: hard ? 'hard-limit' : 'count' })
    }
  }
  const scanned = new Set(files)
  const baselineCanDecrease = !!baseline && Object.entries(baseline.counts).some(([path, byRule]) => (fullScan || scanned.has(path)) && Object.entries(byRule).some(([rule, count]) => (counts[path]?.[rule] ?? 0) < count))
  const languages = new Set(files.map(fileLanguage))
  return { version: 1, ruleset: policyRuleset(config.languages), language: languages.size === 1 ? [...languages][0] : files.length ? 'mixed' : config.languages?.length === 1 ? config.languages[0] : 'swift', fullScan, files, results, regressions, baselineCanDecrease }
}
export function countResults(results: Result[]): Record<string, Record<string, number>> {
  const counts: Record<string, Record<string, number>> = Object.create(null)
  for (const d of results) {
    if (d.allowance || d.level !== 'error') continue
    const byRule = counts[d.path] ??= Object.create(null) as Record<string, number>
    byRule[d.rule] = (byRule[d.rule] ?? 0) + 1
  }
  return counts
}
export function initBaseline(report: Report, config: Config): Baseline {
  if (!report.fullScan) throw Error('cannot initialize baseline from a partial scan')
  if (report.regressions.some(r => r.kind === 'hard-limit' || r.kind === 'allowance-count' || ruleById.get(r.rule)!.allowlistOnly)) throw Error('hard limits, allowance count limits and concurrency escape hatches require an allowance; they cannot enter a baseline')
  return { version: 1, ruleset: policyRuleset(config.languages), scope: scope(config), counts: countResults(report.results),
    ...(config.languages?.includes('web') ? { frameworks: report.web?.profiles ?? {} } : {}) }
}
export function lowerBaseline(report: Report, baseline: Baseline): Baseline {
  if (!report.fullScan) throw Error('cannot update baseline from a partial scan')
  if (report.regressions.length) throw Error('cannot update baseline while violations exceed it')
  const current = countResults(report.results)
  const counts: Baseline['counts'] = Object.create(null)
  for (const [path, byRule] of Object.entries(baseline.counts)) {
    for (const [id, previous] of Object.entries(byRule)) {
      const count = Math.min(previous, current[path]?.[id] ?? 0)
      if (count) (counts[path] ??= Object.create(null) as Record<string, number>)[id] = count
    }
  }
  validateFrameworkPolicy(baseline, report.web)
  return { ...baseline, counts, ...(baseline.frameworks ? { frameworks: report.web?.profiles ?? {} } : {}) }
}
export function sarif(report: Report): unknown {
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'sentori-lint', semanticVersion: '0.3.0', rules: rules.map(r => ({
        id: r.id, name: r.name, shortDescription: { text: r.message }, fullDescription: { text: r.rationale },
        helpUri: r.reference, defaultConfiguration: { level: r.level === 'warn' ? 'warning' : 'error' },
        properties: { group: r.group, basis: r.basis, section: r.section, fixable: r.fixable, allowlistOnly: r.allowlistOnly, tests: !!r.tests, ...(r.thresholds ? { thresholds: r.thresholds } : {}) },
      })) } },
      columnKind: 'utf16CodeUnits',
      results: report.results.map(d => ({
        ruleId: d.rule, ruleIndex: rules.findIndex(r => r.id === d.rule),
        level: d.level === 'warn' ? 'warning' : 'error', message: { text: d.message },
        locations: [{ physicalLocation: {
          artifactLocation: { uri: d.path.split('/').map(encodeURIComponent).join('/') },
          region: { startLine: d.line, startColumn: d.column },
        } }],
        ...((d.measured !== undefined || d.allowanceLimit !== undefined || d.targets) ? { properties: {
          ...(d.measured !== undefined ? { measured: d.measured, hardLimitExceeded: !!d.hardLimitExceeded } : {}),
          ...(d.allowanceLimit !== undefined ? { allowanceLimit: d.allowanceLimit, allowanceCount: d.allowanceCount } : {}),
          ...(d.targets ? { targets: d.targets } : {}),
        } } : {}),
        ...(d.allowance ? { suppressions: [{ kind: 'external', justification: d.allowance, status: 'accepted' }] } : {}),
      })),
      properties: { language: report.language, fullScan: report.fullScan, filesScanned: report.files.length, regressions: report.regressions, baselineCanDecrease: report.baselineCanDecrease, ...(report.web ? { web: report.web } : {}) },
      invocations: [{ executionSuccessful: true }],
    }],
  }
}
export function textReport(report: Report): string {
  const lines = report.results.map(d => `${d.path}:${d.line}:${d.column}: ${d.level} ${d.rule} ${d.message}${d.allowance ? ` [allowed: ${d.allowance}]` : ''}${d.allowanceLimit !== undefined ? ` [allowance count: ${d.allowanceCount}/${d.allowanceLimit}]` : ''}${d.targets ? ` [targets: ${d.targets.join(', ')}]` : ''}`)
  for (const r of report.regressions) lines.push(r.kind === 'hard-limit' ? `hard limit exceeded: ${r.path} ${r.rule}` : `${r.kind === 'allowance-count' ? 'allowance count exceeded' : 'regression'}: ${r.path} ${r.rule}: ${r.count} > ${r.allowed}`)
  lines.push(`${report.language}: ${report.files.length} files, ${report.results.length} findings, ${report.regressions.length} failing rule/file groups.`)
  if (report.web) lines.push(`Web: ${report.web.stats.files} files, ${report.web.stats.cacheHits} cache hits; frameworks: ${[...new Set(Object.values(report.web.profiles))].sort().join(', ')}.`)
  if (report.baselineCanDecrease) lines.push('Baseline can decrease; run a full scan with --update-baseline.')
  if(report.web?.typeAnalysis)lines.push(`Type-aware: ${report.web.typeAnalysis.checkedFiles.length} JavaScript/TypeScript inputs; ${report.web.typeAnalysis.uncheckedFiles.length} other inputs checked without type information.`);
  return lines.join('\n')
}
