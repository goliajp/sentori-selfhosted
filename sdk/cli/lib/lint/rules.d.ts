import { webRuleset } from './web-rules.js';
export type Level = 'off' | 'warn' | 'error';
export type Language = 'swift' | 'kotlin' | 'web';
export type Rule = {
    requiresTypeInformation?: boolean;
    id: string;
    name: string;
    message: string;
    level: Level;
    allowlistOnly: boolean;
    group: 'safety' | 'concurrency' | 'maintainability' | 'api' | 'correctness' | 'framework' | 'policy';
    engine?: string;
    engineRule?: string;
    profiles?: string[];
    tests?: boolean;
    thresholds?: {
        target: number;
        hard?: number;
        unit: 'lines' | 'parameters';
    };
    basis: 'project-policy';
    reference: string;
    section: string;
    rationale: string;
    fixable: false;
};
export declare const swiftRuleset = "swift-syntax-604.0.0/swift-quality-v2.1";
export declare const kotlinRuleset = "kotlin-2.4.21/kotlin-quality-v1";
export declare const rules: Rule[];
export declare const ruleById: Map<string, Rule>;
export declare const ruleset = "swift-syntax-604.0.0/swift-quality-v2.1+kotlin-2.4.21/kotlin-quality-v1";
export { webRuleset };
export declare function policyRuleset(languages?: Language[]): string;
export declare function ruleLanguage(id: string): Language;
export declare function fileLanguage(path: string): Language;
//# sourceMappingURL=rules.d.ts.map