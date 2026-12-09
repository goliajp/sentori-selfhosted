#!/usr/bin/env node
import { runWeb, WEB_HELP } from './web.js';
import { parseArgs } from 'node:util';
import { runWorkflow, runSourcesPack, WORKFLOW_HELP } from './workflow.js';
import { checkCompatibility, CLI_VERSION } from './compatibility.js';
import { listApps, showProject } from './apps.js';
import { fetchBundle, formatIssueLine, listIssuesPage, noteIssue, resolveIssue, } from './issue.js';
import { isStrict, lenientFail, stripStrict } from './lenient.js';
import { runMcpServer } from './mcp.js';
import { uploadDsym, uploadMapping } from './native-artifacts.js';
import { scanProbes, syncProbes } from './probes.js';
import { parseJsonArg, pushCredsDelete, pushCredsList, pushCredsSet, pushReceipt, pushSend, } from './push.js';
import { reactNativeUpload } from './react-native.js';
import { fetchArtifacts } from './artifacts.js';
import { expandSourcemapPaths, uploadArtifact } from './upload.js';
const HELP = `${WEB_HELP}\n${WORKFLOW_HELP}\n\nsentori — Sentori command-line interface

Symbolication artifacts (api-scope token; failures NEVER block your
build — exit 0 with a friendly note unless --strict):
  sentori upload sourcemap --release <r> --token <t> <path...>
  sentori upload dsym      --release <r> --token <t> <path.dSYM>
  sentori upload mapping   --release <r> --token <t> mapping.txt
                               (mapping = the R8/proguard map; stored as kind "proguard")
  sentori upload srcbundle --release <r> --token <t> <src-dir...>
                               (ZIP or selected source directories; optional --git-tag pins a tag)
  sentori react-native upload --release <r> --token <t> \\
      --metro-map <m> --hermes-map <h> [--bundle <b>]

Legacy kind-presence gate (use verify for exact planned files):
  sentori artifacts check --release <r> --token <t> [--expect dsym,sourcemap]
      Asks the server what actually landed for this release. With
      --expect, exits 1 when one of those kinds is missing. Uploads
      never block your build; this is the step that does, and it
      catches the case a local "we ran the upload" ledger cannot:
      the upload step that stopped being called at all.

Local Swift and Kotlin quality gate (fails on regressions or tool errors):
  sentori lint [paths...] --help

Regression tripwires (design: probes):
  sentori probes sync --release <r> --token <t> [--dir .]
      Statically scans source for sentori.probe('REF') call sites and
      registers them, so a silent probe is visibly alive.

CI triage (the same /api surface an AI agent uses):
  sentori project show [--json]       project selected by the API token
  sentori app list [--json]           apps within that project
  sentori issue list [--status open] [--kind error] [--app <uuid>]
      [--platform <platform>] [--environment <env>] [--release <release>] [--limit 50] [--offset 0] [--json]
  sentori issue resolve <issue-id> [--in-release <r>]
  sentori issue note <issue-id> --body "fixed in abc123"
  sentori issue bundle <issue-id>

MCP (for Claude Code and friends):
  sentori mcp serve --token <api-token> [--api-url <url>]

Push (carried):
  sentori push send / receipt / creds ...

Common options:
  --version     installed CLI package version
  --token       api-scope token (or $SENTORI_API_TOKEN; legacy $SENTORI_TOKEN)
  --api-url     instance URL (or $SENTORI_API_URL; default https://sentori.golia.jp)
  --strict      upload commands: exit non-zero on failure
`;
function parseCommon(values) {
    const release = typeof values.release === 'string' ? values.release : undefined;
    if (!release) {
        console.error("error: --release is required (must match the SDK's init({ release }))");
        return null;
    }
    const token = (typeof values.token === 'string' ? values.token : undefined) ?? process.env.SENTORI_API_TOKEN ?? process.env.SENTORI_TOKEN;
    if (!token) {
        console.error('error: --token (or $SENTORI_TOKEN) is required');
        return null;
    }
    const apiUrl = (typeof values['api-url'] === 'string' ? values['api-url'] : undefined) ??
        (typeof values['ingest-url'] === 'string' ? values['ingest-url'] : undefined) ??
        process.env.SENTORI_API_URL ??
        'https://sentori.golia.jp';
    return { apiUrl, release, token };
}
function parseApiCfg(values) {
    const token = (typeof values.token === 'string' ? values.token : undefined) ??
        process.env.SENTORI_API_TOKEN ??
        process.env.SENTORI_ADMIN_TOKEN ??
        process.env.SENTORI_TOKEN;
    if (!token) {
        console.error('error: --token (or $SENTORI_TOKEN) is required');
        return null;
    }
    const apiUrl = (typeof values['api-url'] === 'string' ? values['api-url'] : undefined) ??
        (typeof values['ingest-url'] === 'string' ? values['ingest-url'] : undefined) ??
        process.env.SENTORI_API_URL ??
        'https://sentori.golia.jp';
    return { apiUrl, token };
}
function parseAdminCfg(values) {
    const projectId = (typeof values.project === 'string' ? values.project : undefined) ??
        process.env.SENTORI_PROJECT_ID;
    if (!projectId) {
        console.error('error: --project <uuid> (or $SENTORI_PROJECT_ID) is required');
        return null;
    }
    const api = parseApiCfg(values);
    if (!api)
        return null;
    return { apiUrl: api.apiUrl, projectId, token: api.token };
}
const UPLOAD_OPTS = {
    'api-url': { type: 'string' },
    help: { short: 'h', type: 'boolean' },
    'ingest-url': { type: 'string' },
    release: { type: 'string' },
    token: { type: 'string' },
};
// ── upload commands (lenient by contract) ─────────────────────────
async function cmdUploadSrcbundle(argv) {
    const strict = isStrict(argv);
    try {
        const parsed = parseArgs({ allowPositionals: true, args: stripStrict(argv), options: {
                ...UPLOAD_OPTS, root: { type: 'string' }, 'git-tag': { type: 'string' }, exclude: { type: 'string', multiple: true },
            } });
        if (parsed.values.help) {
            console.log(HELP);
            return 0;
        }
        const c = parseCommon({ ...parsed.values, release: parsed.values.release ?? process.env.SENTORI_RELEASE });
        if (!c)
            throw new Error('upload configuration is incomplete');
        const { inspectSourceArchive, packSources } = await import('./srcbundle.js');
        const { readFileSync, writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        let temporary;
        try {
            let path = parsed.positionals[0];
            if (parsed.positionals.length === 1 && path?.toLowerCase().endsWith('.zip')) {
                if (parsed.values['git-tag'])
                    throw new Error('--git-tag applies to source directories, not an existing ZIP');
                const archive = inspectSourceArchive(readFileSync(path), c.release);
                console.log(`Checked ${archive.files.length} source files in ${path}`);
            }
            else {
                const packed = packSources(parsed.positionals, c.release, { root: parsed.values.root, exclude: parsed.values.exclude, gitTag: parsed.values['git-tag'] });
                temporary = mkdtempSync(join(tmpdir(), 'sentori-sources-'));
                path = join(temporary, 'sources.zip');
                writeFileSync(path, packed.bytes);
                console.log(JSON.stringify(packed.manifest, null, 2));
            }
            console.log(checkCompatibility(await fetchArtifacts(c), true));
            const verdict = await uploadArtifact({ ...c, kind: 'srcbundle', path: path, name: 'sources.zip' });
            if (verdict.usable !== true)
                throw new Error('source bundle was stored but not verified by the server');
            console.log(`Source bundle stored and validated for ${c.release}; source context requires matching file paths and line numbers.`);
            return 0;
        }
        finally {
            if (temporary)
                rmSync(temporary, { recursive: true, force: true });
        }
    }
    catch (error) {
        return lenientFail(strict, {
            failure: `source upload failed (${error instanceof Error ? error.message : String(error)})`,
            impact: 'source context may be unavailable for this release',
            retry: 'sentori upload srcbundle --release <exact-sdk-release> sources.zip',
        });
    }
}
async function cmdUploadSourcemap(argv) {
    const strict = isStrict(argv);
    let parsed;
    try {
        parsed = parseArgs({ allowPositionals: true, args: stripStrict(argv), options: UPLOAD_OPTS });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const c = parseCommon(parsed.values);
    if (!c)
        return 2;
    if (parsed.positionals.length === 0) {
        console.error('error: at least one sourcemap path is required');
        return 2;
    }
    try {
        // A directory expands to the maps under it, each keeping its path
        // relative to that directory. Passing one used to throw EISDIR
        // while the docs told people to pass `./dist`.
        const targets = parsed.positionals.flatMap((p) => expandSourcemapPaths(p));
        if (targets.length === 0) {
            console.error(`error: no .map files under ${parsed.positionals.join(', ')}`);
            return 2;
        }
        for (const t of targets) {
            await uploadArtifact({ ...c, kind: 'sourcemap', path: t.path, name: t.name });
        }
        console.log(`uploaded ${targets.length} sourcemap(s) for "${c.release}" — minified stacks on this release now resolve to source.`);
        return 0;
    }
    catch (e) {
        return lenientFail(strict, {
            failure: `sourcemap upload failed (${e.message})`,
            impact: `crashes from ${c.release} will show minified stacks until the map is uploaded.`,
            retry: `sentori upload sourcemap --release "${c.release}" --token <t> ${parsed.positionals.join(' ')}`,
        });
    }
}
async function cmdUploadDsym(argv) {
    const strict = isStrict(argv);
    let parsed;
    try {
        parsed = parseArgs({
            allowPositionals: true,
            args: stripStrict(argv),
            options: {
                ...UPLOAD_OPTS,
                arch: { type: 'string' },
                'debug-id': { type: 'string' },
                'object-name': { type: 'string' },
            },
        });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const c = parseCommon(parsed.values);
    if (!c)
        return 2;
    const path = parsed.positionals[0];
    if (!path) {
        console.error('error: a path to a .dSYM bundle or DWARF binary is required');
        return 2;
    }
    const debugId = parsed.values['debug-id'];
    const arch = parsed.values.arch;
    if ((debugId && !arch) || (arch && !debugId)) {
        console.error('error: --debug-id and --arch must be passed together (or both omitted)');
        return 2;
    }
    try {
        const r = await uploadDsym({
            apiUrl: c.apiUrl,
            arch: typeof arch === 'string' ? arch : undefined,
            debugId: typeof debugId === 'string' ? debugId : undefined,
            objectName: typeof parsed.values['object-name'] === 'string'
                ? parsed.values['object-name']
                : undefined,
            path,
            release: c.release,
            token: c.token,
        });
        console.log(`uploaded ${r.slices.length} dSYM slice(s):`);
        for (const s of r.slices)
            console.log(`  ${s.debugId}  (${s.arch})`);
        return 0;
    }
    catch (e) {
        return lenientFail(strict, {
            failure: `dSYM upload failed (${e.message})`,
            impact: `native iOS stacks from ${c.release} stay unsymbolicated until the dSYM lands.`,
            retry: `sentori upload dsym --release "${c.release}" --token <t> ${path}`,
        });
    }
}
async function cmdUploadMapping(argv) {
    const strict = isStrict(argv);
    let parsed;
    try {
        parsed = parseArgs({
            allowPositionals: true,
            args: stripStrict(argv),
            options: { ...UPLOAD_OPTS, 'debug-id': { type: 'string' } },
        });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const c = parseCommon(parsed.values);
    if (!c)
        return 2;
    const path = parsed.positionals[0];
    if (!path) {
        console.error('error: a path to mapping.txt is required');
        return 2;
    }
    try {
        await uploadMapping({
            apiUrl: c.apiUrl,
            debugId: typeof parsed.values['debug-id'] === 'string' ? parsed.values['debug-id'] : undefined,
            path,
            release: c.release,
            token: c.token,
        });
        console.log(`uploaded mapping for "${c.release}" — R8 names on this release now demangle.`);
        return 0;
    }
    catch (e) {
        return lenientFail(strict, {
            failure: `mapping upload failed (${e.message})`,
            impact: `Android stacks from ${c.release} stay R8-obfuscated until the mapping lands.`,
            retry: `sentori upload mapping --release "${c.release}" --token <t> ${path}`,
        });
    }
}
async function cmdReactNativeUpload(argv) {
    const strict = isStrict(argv);
    let parsed;
    try {
        parsed = parseArgs({
            args: stripStrict(argv),
            options: {
                ...UPLOAD_OPTS,
                bundle: { type: 'string' },
                'dry-run': { type: 'boolean' },
                'hermes-map': { type: 'string' },
                'metro-map': { type: 'string' },
            },
        });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const c = parseCommon(parsed.values);
    if (!c)
        return 2;
    const metroMap = parsed.values['metro-map'];
    const hermesMap = parsed.values['hermes-map'];
    if (typeof metroMap !== 'string' || typeof hermesMap !== 'string') {
        console.error('error: --metro-map and --hermes-map are both required');
        return 2;
    }
    try {
        const result = await reactNativeUpload({
            apiUrl: c.apiUrl,
            bundle: typeof parsed.values.bundle === 'string' ? parsed.values.bundle : undefined,
            dryRun: parsed.values['dry-run'] === true,
            hermesMap,
            metroMap,
            release: c.release,
            token: c.token,
        });
        console.log(`uploaded ${result.uploaded ?? result.files.length} file(s) for "${c.release}".`);
        return 0;
    }
    catch (e) {
        return lenientFail(strict, {
            failure: `react-native upload failed (${e.message})`,
            impact: `Hermes stacks from ${c.release} stay unsymbolicated until the composed map lands.`,
            retry: `sentori react-native upload --release "${c.release}" --token <t> --metro-map ${metroMap} --hermes-map ${hermesMap}`,
        });
    }
}
// ── probes sync ───────────────────────────────────────────────────
async function cmdProbesSync(argv) {
    const strict = isStrict(argv);
    let parsed;
    try {
        parsed = parseArgs({
            args: stripStrict(argv),
            options: { ...UPLOAD_OPTS, dir: { type: 'string' } },
        });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const c = parseCommon(parsed.values);
    if (!c)
        return 2;
    const dir = typeof parsed.values.dir === 'string' ? parsed.values.dir : '.';
    const refs = scanProbes(dir);
    if (refs.length === 0) {
        console.log(`no sentori.probe() call sites found under ${dir} — nothing to register.`);
        return 0;
    }
    try {
        const r = await syncProbes({ apiUrl: c.apiUrl, token: c.token, release: c.release, refs });
        console.log(`registered ${r.registered} probe(s) for "${c.release}": ${refs.join(', ')}`);
        return 0;
    }
    catch (e) {
        return lenientFail(strict, {
            failure: `probes sync failed (${e.message})`,
            impact: `silent probes on ${c.release} can't be told apart from deleted code until registered.`,
            retry: `sentori probes sync --release "${c.release}" --token <t> --dir ${dir}`,
        });
    }
}
// ── issue commands (the /api surface) ─────────────────────────────
const ISSUE_OPTS = {
    'api-url': { type: 'string' },
    help: { short: 'h', type: 'boolean' },
    'ingest-url': { type: 'string' },
    token: { type: 'string' },
};
async function cmdProjectApps(argv, apps) {
    try {
        const { values } = parseArgs({ args: argv, options: { ...ISSUE_OPTS, json: { type: 'boolean' } } });
        if (values.help) {
            console.log(HELP);
            return 0;
        }
        const config = parseApiCfg(values);
        if (!config)
            return 2;
        if (apps) {
            const body = await listApps(config);
            if (values.json)
                console.log(JSON.stringify(body, null, 2));
            else {
                console.log(`Project: ${body.projectId}`);
                for (const app of body.apps)
                    console.log(`${app.id}  ${app.kind}  ${(app.name ?? app.identifier) || '(unidentified)'}  platform=${app.platform}  identifier=${app.identifier || '(unknown)'}`);
                if (!body.apps.length)
                    console.log('(no apps)');
            }
        }
        else {
            const body = await showProject(config);
            console.log(values.json ? JSON.stringify(body, null, 2) : `${body.project.id}  ${body.project.name}`);
        }
        return 0;
    }
    catch (error) {
        console.error(`${apps ? 'app list' : 'project show'} failed: ${error.message}`);
        return 1;
    }
}
async function cmdIssueList(argv) {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            options: { ...ISSUE_OPTS, kind: { type: 'string' }, status: { type: 'string' }, app: { type: 'string' }, platform: { type: 'string' }, environment: { type: 'string' }, release: { type: 'string' }, limit: { type: 'string' }, offset: { type: 'string' }, json: { type: 'boolean' } },
        });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const cfg = parseApiCfg(parsed.values);
    if (!cfg)
        return 2;
    try {
        const page = await listIssuesPage(cfg, {
            kind: parsed.values.kind,
            status: parsed.values.status ?? 'open',
            app: parsed.values.app,
            platform: parsed.values.platform,
            environment: parsed.values.environment,
            release: parsed.values.release,
            limit: parsed.values.limit === undefined ? undefined : Number(parsed.values.limit),
            offset: parsed.values.offset === undefined ? undefined : Number(parsed.values.offset),
        });
        if (parsed.values.json) {
            console.log(JSON.stringify(page, null, 2));
            return 0;
        }
        const rows = page.issues;
        if (rows.length === 0) {
            console.log('(no matching issues)');
            return 0;
        }
        for (const r of rows)
            console.log(formatIssueLine(r));
        return 0;
    }
    catch (e) {
        console.error(`issue list failed: ${e.message}`);
        return 1;
    }
}
async function cmdIssueResolve(argv) {
    let parsed;
    try {
        parsed = parseArgs({
            allowPositionals: true,
            args: argv,
            options: { ...ISSUE_OPTS, 'in-release': { type: 'string' } },
        });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const cfg = parseApiCfg(parsed.values);
    if (!cfg)
        return 2;
    const issueId = parsed.positionals[0];
    if (!issueId) {
        console.error('error: <issue-id> is required');
        return 2;
    }
    try {
        await resolveIssue(cfg, issueId, parsed.values['in-release']);
        console.log(`${issueId} → resolved${parsed.values['in-release'] ? ` (in ${parsed.values['in-release']})` : ''}`);
        return 0;
    }
    catch (e) {
        console.error(`issue resolve failed: ${e.message}`);
        return 1;
    }
}
async function cmdIssueNote(argv) {
    let parsed;
    try {
        parsed = parseArgs({
            allowPositionals: true,
            args: argv,
            options: { ...ISSUE_OPTS, body: { type: 'string' } },
        });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const cfg = parseApiCfg(parsed.values);
    if (!cfg)
        return 2;
    const issueId = parsed.positionals[0];
    const body = parsed.values.body;
    if (!issueId || !body) {
        console.error('error: <issue-id> and --body are required');
        return 2;
    }
    try {
        await noteIssue(cfg, issueId, body);
        console.log(`${issueId} ← note added`);
        return 0;
    }
    catch (e) {
        console.error(`issue note failed: ${e.message}`);
        return 1;
    }
}
async function cmdIssueBundle(argv) {
    let parsed;
    try {
        parsed = parseArgs({ allowPositionals: true, args: argv, options: ISSUE_OPTS });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const cfg = parseApiCfg(parsed.values);
    if (!cfg)
        return 2;
    const issueId = parsed.positionals[0];
    if (!issueId) {
        console.error('error: <issue-id> is required');
        return 2;
    }
    try {
        console.log(await fetchBundle(cfg, issueId));
        return 0;
    }
    catch (e) {
        console.error(`issue bundle failed: ${e.message}`);
        return 1;
    }
}
// ── mcp ───────────────────────────────────────────────────────────
async function cmdMcpServe(argv) {
    let parsed;
    try {
        parsed = parseArgs({ args: argv, options: ISSUE_OPTS });
    }
    catch (e) {
        console.error(`error: ${e.message}\n${HELP}`);
        return 2;
    }
    if (parsed.values.help) {
        console.log(HELP);
        return 0;
    }
    const cfg = parseApiCfg(parsed.values);
    if (!cfg)
        return 2;
    try {
        await runMcpServer({ apiUrl: cfg.apiUrl, token: cfg.token });
        return 0;
    }
    catch (e) {
        console.error(`mcp serve failed: ${e.message}`);
        return 1;
    }
}
// ── the release gate ──────────────────────────────────────────────
/** What to upload instead, per kind. The server sends the same
 *  guidance in the upload response; a check run days later has only
 *  the listing, so the advice lives on both sides. */
const UNREADABLE_HINT = {
    dsym: 'Upload the binary inside the .dSYM bundle ' +
        '(Contents/Resources/DWARF/<name>), or point `sentori upload dsym` ' +
        'at the .dSYM and let it find the slices.',
    proguard: 'Upload build/outputs/mapping/<variant>/mapping.txt.',
    sourcemap: 'For React Native upload the composed map — ' +
        '`sentori react-native upload --metro-map <m> --hermes-map <h>` — not the bundle.',
};
async function cmdArtifactsCheck(argv) {
    let parsed;
    try {
        parsed = parseArgs({
            allowPositionals: true,
            args: argv,
            options: { ...UPLOAD_OPTS, expect: { type: 'string' } },
        });
    }
    catch (e) {
        console.error(`error: ${e.message}`);
        return 2;
    }
    const cfg = parseCommon(parsed.values);
    if (!cfg)
        return 2;
    let res;
    try {
        res = await fetchArtifacts(cfg);
    }
    catch (e) {
        console.error(`artifacts check failed: ${e.message}`);
        return 1;
    }
    if (!res.known) {
        console.error(`Sentori has never seen the release "${cfg.release}".\n` +
            `  Either nothing was ever uploaded for it, or --release does not ` +
            `match the string your SDK passes to init({ release }).`);
    }
    // An artifact the server could not parse is worse than a missing
    // one: it looks like coverage. Name it before the counts, because
    // the count already excludes it and the difference is otherwise
    // invisible.
    for (const a of res.artifacts.filter((x) => x.usable === false)) {
        console.error(`unreadable ${a.kind}: ${a.name}\n` +
            `  Stored, but the server cannot parse it, so it symbolicates nothing.\n` +
            `  ${UNREADABLE_HINT[a.kind] ?? 'Check that this is the file the kind expects.'}`);
    }
    for (const [kind, n] of Object.entries(res.kinds)) {
        // Only the ones counted: printing a debug id beside a count of
        // zero reads as "no slices, here is a slice".
        const slices = res.artifacts.filter((a) => a.kind === kind && a.usable !== false);
        const ids = slices
            .map((a) => a.debugId)
            .filter((d) => d !== null)
            .join(', ');
        console.log(`  ${kind.padEnd(10)} ${String(n).padStart(3)}${ids ? `  ${ids}` : ''}`);
    }
    const expect = typeof parsed.values.expect === 'string'
        ? parsed.values.expect
            .split(',')
            .map((k) => k.trim())
            .filter(Boolean)
        : [];
    if (expect.length === 0)
        return 0;
    const absent = expect.filter((k) => (res.kinds[k] ?? 0) === 0);
    if (absent.length === 0) {
        console.log(`ok — ${cfg.release} has ${expect.join(', ')}`);
        return 0;
    }
    console.error(`missing for ${cfg.release}: ${absent.join(', ')}\n` +
        `  Stacks needing these stay unreadable for this release. Upload ` +
        `them and this passes — the upload re-reads the crashes already ` +
        `stored for this release (server >= 2.12.0), so the gap is not ` +
        `permanent.`);
    return 1;
}
async function main(argv) {
    if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-V')) {
        console.log(`sentori ${CLI_VERSION}`);
        return 0;
    }
    if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') {
        console.log(HELP);
        return 0;
    }
    if (argv[0] === 'lint')
        return (await import('./lint/index.js')).cmdLint(argv.slice(1));
    const [a, b, ...rest] = argv;
    if (a === 'web')
        return runWeb(argv.slice(1));
    if (a === 'project' && b === 'show')
        return cmdProjectApps(rest, false);
    if (a === 'app' && b === 'list')
        return cmdProjectApps(rest, true);
    if (a === 'init')
        return runWorkflow('init', argv.slice(1));
    if (a === 'doctor')
        return runWorkflow('doctor', argv.slice(1));
    if (a === 'verify')
        return runWorkflow('verify', argv.slice(1));
    if (a === 'config' && b === 'validate')
        return runWorkflow('validate', rest);
    if (a === 'upload' && b === 'all')
        return runWorkflow('upload', rest);
    if (a === 'sources' && b === 'pack')
        return runSourcesPack(rest);
    if (a === 'upload' && b === 'sourcemap')
        return cmdUploadSourcemap(rest);
    if (a === 'upload' && b === 'dsym')
        return cmdUploadDsym(rest);
    if (a === 'upload' && b === 'mapping')
        return cmdUploadMapping(rest);
    if (a === 'upload' && (b === 'srcbundle' || b === 'source-bundle'))
        return cmdUploadSrcbundle(rest);
    if (a === 'react-native' && b === 'upload')
        return cmdReactNativeUpload(rest);
    if (a === 'artifacts' && b === 'check')
        return cmdArtifactsCheck(rest);
    if (a === 'probes' && b === 'sync')
        return cmdProbesSync(rest);
    if (a === 'mcp' && b === 'serve')
        return cmdMcpServe(rest);
    if (a === 'issue' && b === 'list')
        return cmdIssueList(rest);
    if (a === 'issue' && b === 'resolve')
        return cmdIssueResolve(rest);
    if (a === 'issue' && b === 'note')
        return cmdIssueNote(rest);
    if (a === 'issue' && b === 'bundle')
        return cmdIssueBundle(rest);
    if (a === 'push' && b === 'send')
        return cmdPushSend(rest);
    if (a === 'push' && b === 'receipt')
        return cmdPushReceipt(rest);
    if (a === 'push' && b === 'creds') {
        const [c, ...rest2] = rest;
        if (c === 'list')
            return cmdPushCredsList(rest2);
        if (c === 'set')
            return cmdPushCredsSet(rest2);
        if (c === 'delete')
            return cmdPushCredsDelete(rest2);
    }
    console.error(`unknown command: ${[a, b].filter(Boolean).join(' ') || '(none)'}\n`);
    console.error(HELP);
    return 2;
}
// ── push commands (v2.12) ─────────────────────────────────────────
async function cmdPushSend(argv) {
    const parsed = parseArgs({
        args: argv,
        options: {
            'api-url': { type: 'string' },
            body: { type: 'string' },
            data: { type: 'string' },
            'idempotency-key': { type: 'string' },
            'ingest-url': { type: 'string' },
            priority: { type: 'string' },
            project: { type: 'string' },
            title: { type: 'string' },
            to: { type: 'string' },
            token: { type: 'string' },
            ttl: { type: 'string' },
        },
        strict: true,
    });
    const cfg = parseAdminCfg(parsed.values);
    if (!cfg)
        return 2;
    const to = parsed.values.to;
    if (!to) {
        console.error('error: --to <ipt_handle> is required');
        return 2;
    }
    try {
        const data = parsed.values.data ? parseJsonArg(parsed.values.data, '--data') : undefined;
        const priority = parsed.values.priority;
        const ticket = await pushSend(cfg, {
            to,
            title: parsed.values.title,
            body: parsed.values.body,
            data,
            priority,
            ttl: parsed.values.ttl ? Number(parsed.values.ttl) : undefined,
            idempotencyKey: parsed.values['idempotency-key'],
        });
        console.log(`${ticket.id} ${ticket.status}`);
        return 0;
    }
    catch (e) {
        console.error(`push send failed: ${e.message}`);
        return 1;
    }
}
async function cmdPushReceipt(argv) {
    const parsed = parseArgs({
        args: argv,
        options: {
            'api-url': { type: 'string' },
            'ingest-url': { type: 'string' },
            project: { type: 'string' },
            token: { type: 'string' },
        },
        allowPositionals: true,
        strict: true,
    });
    const sendId = parsed.positionals[0];
    if (!sendId) {
        console.error('error: <send-id> positional is required');
        return 2;
    }
    const cfg = parseAdminCfg(parsed.values);
    if (!cfg)
        return 2;
    try {
        const r = await pushReceipt(cfg, sendId);
        console.log(`${r.ticket.id} ${r.ticket.status}${r.ticket.providerOutcome ? ` (${r.ticket.providerOutcome})` : ''}${r.ticket.error ? ` — ${r.ticket.error}` : ''}`);
        return 0;
    }
    catch (e) {
        console.error(`push receipt failed: ${e.message}`);
        return 1;
    }
}
async function cmdPushCredsList(argv) {
    const parsed = parseArgs({
        args: argv,
        options: {
            'api-url': { type: 'string' },
            'ingest-url': { type: 'string' },
            project: { type: 'string' },
            token: { type: 'string' },
        },
        strict: true,
    });
    const cfg = parseAdminCfg(parsed.values);
    if (!cfg)
        return 2;
    try {
        const rows = await pushCredsList(cfg);
        if (rows.length === 0) {
            console.log('(no providers configured)');
            return 0;
        }
        for (const r of rows) {
            console.log(`${r.provider}\t${r.updatedAt}\t${JSON.stringify(r.config)}`);
        }
        return 0;
    }
    catch (e) {
        console.error(`push creds list failed: ${e.message}`);
        return 1;
    }
}
async function cmdPushCredsSet(argv) {
    const parsed = parseArgs({
        args: argv,
        options: {
            'api-url': { type: 'string' },
            config: { type: 'string' },
            'ingest-url': { type: 'string' },
            project: { type: 'string' },
            secret: { type: 'string' },
            token: { type: 'string' },
        },
        allowPositionals: true,
        strict: true,
    });
    const provider = parsed.positionals[0];
    if (!provider) {
        console.error('error: <provider> positional (apns/fcm/webpush/hcm/mipush) is required');
        return 2;
    }
    const cfg = parseAdminCfg(parsed.values);
    if (!cfg)
        return 2;
    if (!parsed.values.config || !parsed.values.secret) {
        console.error('error: --config @file.json and --secret @file.json are both required');
        return 2;
    }
    try {
        const config = parseJsonArg(parsed.values.config, '--config');
        const secret = parseJsonArg(parsed.values.secret, '--secret');
        await pushCredsSet(cfg, provider, config, secret);
        console.log(`${provider} ✓ saved`);
        return 0;
    }
    catch (e) {
        console.error(`push creds set failed: ${e.message}`);
        return 1;
    }
}
async function cmdPushCredsDelete(argv) {
    const parsed = parseArgs({
        args: argv,
        options: {
            'api-url': { type: 'string' },
            'ingest-url': { type: 'string' },
            project: { type: 'string' },
            token: { type: 'string' },
        },
        allowPositionals: true,
        strict: true,
    });
    const provider = parsed.positionals[0];
    if (!provider) {
        console.error('error: <provider> positional is required');
        return 2;
    }
    const cfg = parseAdminCfg(parsed.values);
    if (!cfg)
        return 2;
    try {
        await pushCredsDelete(cfg, provider);
        console.log(`${provider} ✓ deleted`);
        return 0;
    }
    catch (e) {
        console.error(`push creds delete failed: ${e.message}`);
        return 1;
    }
}
main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    console.error(`fatal: ${e.message}`);
    process.exitCode = 1;
});
//# sourceMappingURL=index.js.map