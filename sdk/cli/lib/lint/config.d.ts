import type { Level, Language } from './rules.js';
export declare const frameworks: readonly ['javascript', 'react', 'preact', 'solid', 'vue', 'wechat', 'uniapp', 'taro'];
export type Project = {
    path: string;
    framework: typeof frameworks[number];
    targets?: string[];
};
export type Config = {
    version: 1;
    include: string[];
    exclude: string[];
    tests: string[];
    excludePathRegex: string[];
    rules: Record<string, Level>;
    allow: {
        rule: string;
        path: string;
        reason: string;
        count?: number;
    }[];
    languages?: Language[];
    projects?: Project[];
    typeAware?: boolean;
};
export declare function parseConfig(source: string): Config;
export declare function glob(pattern: string): RegExp;
export declare function selected(path: string, config: Config): boolean;
export declare function isTest(path: string, config: Config): boolean;
//# sourceMappingURL=config.d.ts.map