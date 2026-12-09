import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { parseConfig, selected } from './config.js';
import { initBaseline, lowerBaseline, makeReport, sarif, textReport, validateBaseline, validateResponse, webDetails, validateFrameworkPolicy } from './report.js';
import { ruleById, ruleset, fileLanguage } from './rules.js';
import { analyzerCommand } from './analyzers.js';
const help = `sentori lint [paths...] [options]
Swift, Kotlin, web and mini-program checks (native preview 0.3.0; web 0.2.0).
  --config FILE          default: <git-root>/sentori-lint.toml
  --swift-analyzer FILE  override the bundled analyzer (or SENTORI_LINT_SWIFT)
  --kotlin-analyzer FILE override the bundled analyzer (or SENTORI_LINT_KOTLIN)
  --web-analyzer FILE    override the bundled web analyzer (or SENTORI_LINT_WEB)
  --cache DIR            content-hash cache for web findings (opt-in)
  --threads N            native web worker budget, 1-8 (default 2)
  --format text|json|sarif
  --baseline FILE        read a versioned rule/file-count baseline
  --init-baseline        initialize FILE, only if it does not exist
  --update-baseline      lower FILE after a successful full scan
  --changed REF          scan git diff REF plus untracked files; never update baselines
  --fix                  run toolchain swift format, then reanalyze
  --explain RULE         print rule metadata
  --version              print lint protocol/ruleset version
Exit codes: 0 passed, 1 rule regressions, 2 configuration/analyzer/tool failure.
Configured tests participate only in function-length checks; generated exclusions apply to all rules.
Bundled Swift: macOS arm64 / Linux x64. Bundled Kotlin requires Java 17+ (JAVA_HOME or PATH).
Opt into web with languages = ["web"] in TOML. Web analysis requires Node 22.18 or 24.11+.
`;
function command(executable, args, cwd, input) {
    const result = spawnSync(executable, args, { cwd, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
    if (result.error || result.status !== 0) {
        throw Error(`${executable} failed: ${result.error?.message ?? result.stderr.trim() ?? result.signal ?? result.status}`);
    }
    return result.stdout;
}
function git(root, args) { return command('git', ['--literal-pathspecs', '-C', root, ...args], root); }
function records(value) { return value.split('\0').filter(Boolean); }
export function discoverFiles(root, config, paths = [], changed, configPath) {
    const all = records(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']));
    let changedPaths = changed === undefined ? undefined : new Set([
        ...records(git(root, ['diff', '--name-only', '-z', '--diff-filter=ACMR', changed, '--'])),
        ...records(git(root, ['ls-files', '--others', '--exclude-standard', '-z'])),
    ]);
    // Framework identity comes from manifests. A policy/manifest change can
    // affect unchanged sources, so incrementally check the complete selection.
    if (changedPaths && config.languages?.includes('web') && [...changedPaths].some(path => /(^|\/)package\.json$/.test(path) || configPath && resolve(root, path) === configPath))
        changedPaths = undefined;
    const prefixes = paths.map(p => {
        const path = relative(root, resolve(process.cwd(), p)).split(sep).join('/');
        if (path === '..' || path.startsWith('../') || isAbsolute(path))
            throw Error(`path outside repository: ${p}`);
        if (!existsSync(resolve(root, path)))
            throw Error(`path does not exist: ${p}`);
        return path;
    });
    return [...new Set(all)].filter(path => {
        if (!/\.(swift|kt|[cm]?[jt]s|[jt]sx|vue|wxml|wxs)$/.test(path)
            || !(config.languages ?? ['swift', 'kotlin']).includes(fileLanguage(path)) || !selected(path, config))
            return false;
        if (changedPaths && !changedPaths.has(path))
            return false;
        if (prefixes.length && !prefixes.some(p => !p || path === p || path.startsWith(p + '/')))
            return false;
        const fullPath = resolve(root, path);
        try {
            lstatSync(fullPath);
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return false; // tracked deletion
            throw error;
        }
        const rel = relative(realpathSync(root), realpathSync(fullPath));
        if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || lstatSync(fullPath).isSymbolicLink())
            throw Error(`refusing source symlink/outside file: ${path}`);
        if (!lstatSync(fullPath).isFile())
            throw Error(`not a regular source file: ${path}`);
        return true;
    }).sort();
}
function analyze(root, commandSpec, files, language, web, details) {
    if (!files.length)
        return [];
    const output = command(commandSpec.executable, commandSpec.args, root, JSON.stringify({ version: 1, files, ...web }));
    const response = JSON.parse(output);
    const findings = validateResponse(response, files, language);
    if (language === 'web')
        details?.(webDetails(response, files, web?.typeAware));
    return findings;
}
function writeBaseline(path, baseline, original) {
    const contents = JSON.stringify(baseline, null, 2) + '\n';
    const lock = `${path}.lock`;
    const lockFd = openSync(lock, 'wx');
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
        writeFileSync(lockFd, JSON.stringify({ pid: process.pid }) + '\n');
        const fd = openSync(temporary, 'wx');
        try {
            writeFileSync(fd, contents);
            fsyncSync(fd);
        }
        finally {
            closeSync(fd);
        }
        if (original === undefined) {
            // Atomic create without replacement: interruption cannot leave half JSON.
            linkSync(temporary, path);
        }
        else {
            if (lstatSync(path).isSymbolicLink() || readFileSync(path, 'utf8') !== original)
                throw Error('baseline changed during scan or is a symlink; retry');
            renameSync(temporary, path);
        }
    }
    finally {
        if (existsSync(temporary))
            unlinkSync(temporary);
        closeSync(lockFd);
        unlinkSync(lock);
    }
}
export async function cmdLint(argv) {
    try {
        const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
                config: { type: 'string' }, 'swift-analyzer': { type: 'string' }, 'kotlin-analyzer': { type: 'string' }, 'web-analyzer': { type: 'string' }, format: { type: 'string', default: 'text' },
                cache: { type: 'string' }, threads: { type: 'string', default: '2' },
                baseline: { type: 'string' }, 'init-baseline': { type: 'boolean' }, 'update-baseline': { type: 'boolean' },
                changed: { type: 'string' }, fix: { type: 'boolean' }, explain: { type: 'string' },
                version: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
            } });
        if (values.help) {
            console.log(help);
            return 0;
        }
        if (values.version) {
            console.log(`sentori lint preview 0.3.0 (${ruleset})`);
            return 0;
        }
        if (values.explain) {
            const rule = ruleById.get(values.explain);
            if (!rule)
                throw Error(`unknown rule ${values.explain}`);
            console.log(JSON.stringify(rule, null, 2));
            return 0;
        }
        if (!['text', 'json', 'sarif'].includes(values.format))
            throw Error('format must be text, json, or sarif');
        if (!/^[1-8]$/.test(values.threads))
            throw Error('--threads must be between 1 and 8');
        const initialize = values['init-baseline'], update = values['update-baseline'];
        if (initialize && update)
            throw Error('choose init-baseline or update-baseline');
        if ((initialize || update) && !values.baseline)
            throw Error('--baseline FILE is required');
        if ((initialize || update) && (positionals.length || values.changed !== undefined))
            throw Error('baseline writes require a full scan without paths or --changed');
        if (values.changed?.startsWith('-'))
            throw Error('--changed requires a git revision, not an option');
        const root = command('git', ['rev-parse', '--show-toplevel'], process.cwd()).replace(/\r?\n$/, '');
        const configPath = values.config ? resolve(values.config) : resolve(root, 'sentori-lint.toml');
        const configSource = readFileSync(configPath, 'utf8');
        const config = parseConfig(configSource);
        if (config.typeAware && (values.cache || values.changed !== undefined || positionals.length))
            throw Error('type_aware requires a full uncached scan; omit --cache, --changed and paths');
        const baselinePath = values.baseline ? resolve(values.baseline) : undefined;
        if (initialize && existsSync(baselinePath))
            throw Error('baseline already exists; initialization never overwrites it');
        const original = baselinePath && !initialize ? readFileSync(baselinePath, 'utf8') : undefined;
        const baseline = original === undefined ? undefined : validateBaseline(JSON.parse(original), config);
        const files = discoverFiles(root, config, positionals, values.changed, configPath);
        if (!files.length && values.changed === undefined)
            throw Error('no source files selected; check languages/scope/exclusions');
        if (values.fix && files.some(path => fileLanguage(path) !== 'swift'))
            throw Error('--fix supports Swift only; select Swift paths for formatting');
        const analyzerEnv = { swift: process.env.SENTORI_LINT_SWIFT, kotlin: process.env.SENTORI_LINT_KOTLIN, web: process.env.SENTORI_LINT_WEB };
        let details;
        const runAnalyzers = () => ['swift', 'kotlin', 'web'].flatMap(language => {
            const selected = files.filter(path => fileLanguage(path) === language);
            if (!selected.length)
                return [];
            return analyze(root, analyzerCommand(language, values[`${language}-analyzer`] ?? analyzerEnv[language]), selected, language, language === 'web' ? { projects: config.projects, cache: values.cache ? resolve(values.cache) : undefined, threads: Number(values.threads), ...(config.typeAware ? { typeAware: true } : {}) } : undefined, value => { details = value; });
        });
        const sourceDigest = () => {
            const inputs = config.typeAware ? [...new Set([...files, ...records(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).filter(path => /\.(?:[cm]?[jt]s|[jt]sx|json|jsonc)$/.test(path) || /(^|\/)(?:bun\.lock|yarn\.lock|pnpm-lock\.yaml|package-lock\.json)$/.test(path))])].sort() : files;
            return inputs.filter(path => existsSync(resolve(root, path))).map(path => { const full = resolve(root, path); if (config.typeAware && (lstatSync(full).isSymbolicLink() || !lstatSync(full).isFile()))
                throw Error(`refusing symlink/non-file type input: ${path}`); return path + ':' + createHash('sha256').update(readFileSync(full)).digest('hex'); }).join(':');
        };
        let snapshot = initialize || update ? sourceDigest() : undefined;
        let findings = runAnalyzers();
        if (values.fix) {
            // Validate all sources before touching any. Formatting is the only fix;
            // the analyzer never rewrites forced operations or concurrency semantics.
            for (let i = 0; i < files.length; i += 50)
                command('swift', ['format', 'format', '--in-place', '--', ...files.slice(i, i + 50)], root);
            snapshot = initialize || update ? sourceDigest() : undefined;
            findings = runAnalyzers();
        }
        let report = makeReport(files, findings, config, baseline, !positionals.length && values.changed === undefined);
        if (details)
            report.web = details;
        validateFrameworkPolicy(baseline, details);
        const cannotWrite = (initialize && report.regressions.some(r => r.kind === 'hard-limit' || r.kind === 'allowance-count' || ruleById.get(r.rule).allowlistOnly))
            || (update && report.regressions.length > 0);
        if (cannotWrite)
            console.error('baseline unchanged: resolve regressions/hard limits or add reviewed allowances first');
        if ((initialize || update) && !cannotWrite) {
            if (readFileSync(configPath, 'utf8') !== configSource || JSON.stringify(discoverFiles(root, config)) !== JSON.stringify(files) || sourceDigest() !== snapshot)
                throw Error('source selection or contents changed during scan; baseline unchanged, retry');
        }
        if (initialize && !cannotWrite) {
            const created = initBaseline(report, config);
            writeBaseline(baselinePath, created);
            report = makeReport(files, findings, config, created);
        }
        else if (update && !cannotWrite) {
            const lowered = lowerBaseline(report, baseline);
            writeBaseline(baselinePath, lowered, original);
            report = makeReport(files, findings, config, lowered);
        }
        if (details)
            report.web = details;
        console.log(values.format === 'text' ? textReport(report) : JSON.stringify(values.format === 'sarif' ? sarif(report) : report, null, 2));
        return report.regressions.length ? 1 : 0;
    }
    catch (error) {
        console.error(`sentori lint: ${error.message}`);
        return 2;
    }
}
//# sourceMappingURL=index.js.map