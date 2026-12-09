import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { webAnalyzerVersion } from './web-rules.js';
const require = createRequire(import.meta.url);
export function analyzerCommand(language, override) {
    if (override !== undefined)
        return {
            executable: override.includes('/') || override.includes('\\') ? resolve(override) : override, args: [],
        };
    const platform = `${process.platform}-${process.arch}`;
    if (language === 'web') {
        const [major, minor] = process.versions.node.split('.').map(Number);
        if (!(major === 22 && minor >= 18 || major === 24 && minor >= 11 || major > 24))
            throw Error('Web lint requires Node 22.18+ (22.x) or Node 24.11+; native Swift/Kotlin lint remains available on Node 18.17+.');
    }
    if (language === 'swift' && !['darwin-arm64', 'linux-x64'].includes(platform)) {
        throw Error(`No bundled Swift analyzer for ${platform}; set --swift-analyzer or SENTORI_LINT_SWIFT to a compatible build.`);
    }
    const name = `@goliapkg/sentori-lint-${language}${language === 'swift' ? '-' + platform : ''}`;
    let directory;
    try {
        directory = dirname(require.resolve(`${name}/package.json`));
    }
    catch {
        if (language === 'web')
            throw Error(`Missing ${name}. Web lint is installed separately: npm install --save-dev --save-exact ${name}@${webAnalyzerVersion}. Install it alongside @goliapkg/sentori-cli, or set --web-analyzer.`);
        throw Error(`Missing ${name}. Reinstall @goliapkg/sentori-cli with optional dependencies enabled, or set --${language}-analyzer.`);
    }
    if (language === 'swift') {
        const executable = join(directory, 'bin', 'sentori-lint-swift');
        if (!existsSync(executable))
            throw Error(`Incomplete ${name}: missing analyzer binary; reinstall the package.`);
        return { executable, args: [] };
    }
    if (language === 'web') {
        const entry = join(directory, 'src', 'main.mjs');
        if (!existsSync(entry))
            throw Error(`Incomplete ${name}: missing web analyzer; reinstall the package.`);
        return { executable: process.execPath, args: [entry] };
    }
    const library = join(directory, 'lib');
    if (!existsSync(library) || readdirSync(library).filter(name => /^sentori-lint-kotlin-[\d.]+\.jar$/.test(name)).length !== 1) {
        throw Error(`Incomplete ${name}: missing Kotlin distribution; reinstall the package.`);
    }
    // Invoke Java directly so Windows does not need a shell/.bat command string.
    const executable = process.env.JAVA_HOME
        ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
    return { executable, args: ['-Xmx1g', '-Djava.awt.headless=true', '-cp', join(library, '*'), 'jp.golia.sentori.lint.Main'] };
}
//# sourceMappingURL=analyzers.js.map