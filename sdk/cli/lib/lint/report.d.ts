import { type Config } from './config.js';
import type { Level, Language } from './rules.js';
export type Finding = {
    rule: string;
    path: string;
    line: number;
    column: number;
    measured?: number;
    message?: string;
    targets?: string[];
};
export type Result = Finding & {
    level: Level;
    message: string;
    allowance?: string;
    hardLimitExceeded?: boolean;
    allowanceLimit?: number;
    allowanceCount?: number;
};
export type Baseline = {
    version: 1;
    ruleset: string;
    scope: string;
    counts: Record<string, Record<string, number>>;
    frameworks?: Record<string, string>;
};
export type Regression = {
    path: string;
    rule: string;
    count: number;
    allowed: number;
    kind: 'count' | 'hard-limit' | 'allowance-count';
};
export type Report = {
    version: 1;
    ruleset: string;
    language: Language | 'mixed';
    fullScan: boolean;
    files: string[];
    results: Result[];
    regressions: Regression[];
    baselineCanDecrease: boolean;
    web?: WebDetails;
};
export type WebDetails = {
    profiles: Record<string, string>;
    stats: {
        files: number;
        cacheHits: number;
    };
    typeAnalysis?: {
        checkedFiles: string[];
        uncheckedFiles: string[];
    };
};
export declare function webDetails(value: unknown, files: string[], typeAware?: boolean): WebDetails;
export declare function scope(config: Config): string;
export declare function validateBaseline(value: unknown, config: Config): Baseline;
export declare function validateFrameworkPolicy(baseline: Baseline | undefined, details: WebDetails | undefined): void;
export declare function validateResponse(value: unknown, files: string[], language?: Language): Finding[];
export declare function makeReport(files: string[], findings: Finding[], config: Config, baseline?: Baseline, fullScan?: boolean): Report;
export declare function countResults(results: Result[]): Record<string, Record<string, number>>;
export declare function initBaseline(report: Report, config: Config): Baseline;
export declare function lowerBaseline(report: Report, baseline: Baseline): Baseline;
export declare function sarif(report: Report): unknown;
export declare function textReport(report: Report): string;
//# sourceMappingURL=report.d.ts.map