import { ruleById, rules, ruleLanguage, fileLanguage } from './rules.js';
import { webTargets } from './web-rules.js';
export const frameworks = ['javascript', 'react', 'preact', 'solid', 'vue', 'wechat', 'uniapp', 'taro'];
// Deliberately small TOML schema: scalar strings/integers, single-line string
// arrays, [rules], and [[allow]]. Reject unsupported TOML rather than guessing.
export function parseConfig(source) {
    const result = { version: 1, include: ['**'], exclude: [], tests: [], excludePathRegex: [], rules: {}, allow: [] };
    const seen = new Set();
    let section = '';
    let allow;
    const allowances = [];
    const projects = [];
    let project;
    const stringValue = (raw) => {
        if (raw.startsWith("'") && raw.endsWith("'") && !raw.slice(1, -1).includes("'"))
            return raw.slice(1, -1);
        const value = JSON.parse(raw);
        if (typeof value !== 'string')
            throw Error('expected a string');
        return value;
    };
    for (const [index, rawLine] of source.split(/\r?\n/).entries()) {
        try {
            // Comments are removed only outside quoted strings.
            let quote = '', escaped = false, line = '';
            for (const char of rawLine) {
                if (!quote && char === '#')
                    break;
                line += char;
                if (escaped) {
                    escaped = false;
                    continue;
                }
                if (quote === '"' && char === '\\') {
                    escaped = true;
                    continue;
                }
                if (quote === char)
                    quote = '';
                else if (!quote && (char === '"' || char === "'"))
                    quote = char;
            }
            line = line.trim();
            if (!line)
                continue;
            if (line === '[rules]') {
                if (seen.has('[rules]'))
                    throw Error('duplicate [rules]');
                seen.add('[rules]');
                section = 'rules';
                continue;
            }
            if (line === '[[allow]]') {
                section = 'allow';
                allow = {};
                allowances.push(allow);
                continue;
            }
            if (line === '[[project]]') {
                section = 'project';
                project = {};
                projects.push(project);
                continue;
            }
            const match = /^([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(.+)$/.exec(line);
            if (!match)
                throw Error('unsupported TOML; use single-line values, [rules], or [[allow]]');
            const [, key, raw] = match;
            const identity = section === 'allow' ? `allow.${allowances.length}.${key}` : section === 'project' ? `project.${projects.length}.${key}` : `${section}.${key}`;
            if (seen.has(identity))
                throw Error(`duplicate key ${key}`);
            seen.add(identity);
            if (section === 'allow') {
                if (!['rule', 'path', 'reason', 'count'].includes(key))
                    throw Error(`unknown allowance key ${key}`);
                if (key === 'count') {
                    if (!/^(0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw)))
                        throw Error('allowance count must be a nonnegative safe integer');
                    allow[key] = Number(raw);
                }
                else
                    allow[key] = stringValue(raw);
            }
            else if (section === 'project') {
                if (!['path', 'framework', 'targets'].includes(key))
                    throw Error(`unknown project key ${key}`);
                project[key] = key === 'targets' ? JSON.parse(raw) : stringValue(raw);
            }
            else if (section === 'rules') {
                const rule = ruleById.get(key);
                if (!rule)
                    throw Error(`unknown rule ${key}`);
                const level = stringValue(raw);
                if (!['off', 'warn', 'error'].includes(level))
                    throw Error(`invalid severity ${level}`);
                if (rule.allowlistOnly && level !== 'error')
                    throw Error(`${key} requires error severity; use an allowance`);
                result.rules[key] = level;
            }
            else if (key === 'type_aware') {
                if (!['true', 'false'].includes(raw))
                    throw Error('type_aware must be a Boolean');
                result.typeAware = raw === 'true';
            }
            else if (key === 'version') {
                if (raw !== '1')
                    throw Error('unsupported config version');
            }
            else if (['include', 'exclude', 'tests', 'excludePathRegex', 'languages'].includes(key)) {
                // Arrays use TOML basic strings, also valid JSON. No multiline arrays.
                const value = JSON.parse(raw);
                if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !v))
                    throw Error(`${key} requires nonempty strings`);
                if (key === 'languages') {
                    if (!value.length || value.some(v => !['swift', 'kotlin', 'web'].includes(v)) || new Set(value).size !== value.length)
                        throw Error('languages must be unique swift, kotlin, or web values');
                    result.languages = value;
                }
                else
                    result[key] = value;
            }
            else
                throw Error(`unknown configuration key ${key}`);
        }
        catch (error) {
            throw Error(`config line ${index + 1}: ${error.message}`);
        }
    }
    if (!seen.has('.version'))
        throw Error('config version = 1 is required');
    if (result.typeAware !== undefined && !result.languages?.includes('web'))
        throw Error('type_aware requires languages including web');
    if (!result.typeAware && Object.keys(result.rules).some(id => ruleById.get(id)?.requiresTypeInformation && result.rules[id] !== 'off'))
        throw Error('type-aware rules require type_aware = true');
    if (!result.include.length)
        throw Error('include must not be empty');
    result.allow = allowances.map(a => {
        if (typeof a.rule !== 'string' || !ruleById.has(a.rule))
            throw Error('allowance needs a known rule');
        if (typeof a.path !== 'string' || !a.path.trim() || a.path.startsWith('/') || a.path.split('/').includes('..'))
            throw Error('allowance needs a repository-relative path pattern');
        if (typeof a.reason !== 'string' || !a.reason.trim())
            throw Error('allowance needs a nonempty reason');
        return { rule: a.rule, path: a.path, reason: a.reason.trim(), ...(a.count !== undefined ? { count: a.count } : {}) };
    });
    if (projects.length) {
        if (!result.languages?.includes('web'))
            throw Error('framework projects require languages = ["web"] (or a mixed list including web)');
        result.projects = projects.map(p => {
            if (typeof p.path !== 'string' || !p.path.trim() || !frameworks.includes(p.framework))
                throw Error('project requires a path and known framework');
            glob(p.path);
            if (p.targets !== undefined && (p.framework !== 'uniapp' || !Array.isArray(p.targets) || !p.targets.length || p.targets.length > 16
                || new Set(p.targets).size !== p.targets.length || p.targets.some(t => !webTargets.includes(t))))
                throw Error('uniapp targets must contain 1-16 unique supported platform names');
            return { path: p.path, framework: p.framework, ...(p.targets !== undefined ? { targets: p.targets } : {}) };
        });
    }
    for (const pattern of [...result.include, ...result.exclude, ...result.tests, ...result.allow.map(a => a.path)])
        glob(pattern);
    for (const pattern of result.excludePathRegex)
        new RegExp(pattern, 'i');
    return result;
}
export function glob(pattern) {
    if (pattern.startsWith('/') || pattern.includes('\\') || pattern.split('/').includes('..') || /[\[\]{}]/.test(pattern))
        throw Error(`unsupported path glob: ${pattern}`);
    let regex = '^';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '*' && pattern[i + 1] === '*') {
            i++;
            if (pattern[i + 1] === '/') {
                regex += '(?:.*/)?';
                i++;
            }
            else
                regex += '.*';
        }
        else if (c === '*')
            regex += '[^/]*';
        else if (c === '?')
            regex += '[^/]';
        else
            regex += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(regex + '$');
}
export function selected(path, config) {
    const any = (patterns) => patterns.some(p => glob(p).test(path));
    return any(config.include) && !any(config.exclude)
        && (!any(config.tests) || rules.some(rule => ruleLanguage(rule.id) === fileLanguage(path) && rule.tests && (config.rules[rule.id] ?? rule.level) !== 'off'))
        && !config.excludePathRegex.some(p => new RegExp(p, 'i').test(path));
}
export function isTest(path, config) {
    return config.tests.some(pattern => glob(pattern).test(path));
}
//# sourceMappingURL=config.js.map