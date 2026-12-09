import { expect, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { swiftRuleset } from '../lint/rules.js'

// Exercise Node's real async pipe, including backpressure, against the artifact
// consumers execute. A file redirect or Bun-only test misses process.exit loss.
for (const format of ['json', 'sarif']) for (const level of ['error', 'warn']) {
  test(`large ${format} report drains a slow pipe before exit (${level})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sentori-stdout-'))
    try {
      expect(spawnSync('git', ['init', '-q', dir]).status).toBe(0)
      writeFileSync(join(dir, 'App.swift'), 'try! operation()\n'.repeat(10000))
      writeFileSync(join(dir, 'sentori-lint.toml'), `version = 1\n[rules]\nSWSAFE001 = "${level}"\n`)
      writeFileSync(join(dir, 'analyzer.cjs'), `#!/usr/bin/env node
const fs = require('node:fs');
const { files } = JSON.parse(fs.readFileSync(0, 'utf8'));
const diagnostics = Array.from({ length: 10000 }, (_, i) => ({ path: 'App.swift', rule: 'SWSAFE001', line: i + 1, column: 1 }));
console.log(JSON.stringify({ version: 1, ruleset: ${JSON.stringify(swiftRuleset)}, files, diagnostics }));
`, { mode: 0o755 })
      const child = spawn('node', [resolve(import.meta.dir, '../../lib/index.js'), 'lint', '--format', format,
        '--swift-analyzer', join(dir, 'analyzer.cjs')], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = '', stderr = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => { stdout += chunk; child.stdout.pause(); setTimeout(() => child.stdout.resume(), 2) })
      child.stderr.on('data', chunk => { stderr += chunk })
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject); child.once('close', resolve)
      })
      expect(stderr).toBe('')
      expect(code).toBe(level === 'error' ? 1 : 0)
      expect(stdout.length).toBeGreaterThan(1024 * 1024)
      const report = JSON.parse(stdout)
      expect(format === 'json' ? report.results.length : report.runs[0].results.length).toBe(10000)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 20_000)
}
