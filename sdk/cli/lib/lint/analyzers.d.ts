import type { Language } from './rules.js';
export type AnalyzerCommand = {
    executable: string;
    args: string[];
};
export declare function analyzerCommand(language: Language, override?: string): AnalyzerCommand;
//# sourceMappingURL=analyzers.d.ts.map