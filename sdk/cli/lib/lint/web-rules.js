export const webAnalyzerVersion = "0.2.0";
export const webRuleset = "web-quality-v2/oxlint-1.92.0/eslint-10.14.0";
export const webTargets = ["H5", "WEB", "MP-WEIXIN", "MP-ALIPAY", "MP-BAIDU", "MP-TOUTIAO", "MP-LARK", "MP-KUAISHOU", "MP-QQ", "MP-JD", "MP-XHS", "MP-HARMONY", "APP", "APP-PLUS", "APP-ANDROID", "APP-IOS", "APP-HARMONY", "APP-PLUS-NVUE", "QUICKAPP-WEBVIEW"];
export const webRules = [
    {
        "id": "JS001",
        "name": "no-debugger",
        "engine": "oxlint",
        "engineRule": "no-debugger",
        "group": "correctness",
        "level": "warn",
        "reference": "https://eslint.org/docs/latest/rules/no-debugger",
        "section": "no-debugger",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-debugger.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS002",
        "name": "no-constant-condition",
        "engine": "oxlint",
        "engineRule": "no-constant-condition",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-constant-condition",
        "section": "no-constant-condition",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-constant-condition.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS003",
        "name": "no-unreachable",
        "engine": "oxlint",
        "engineRule": "no-unreachable",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-unreachable",
        "section": "no-unreachable",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-unreachable.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS004",
        "name": "no-unsafe-optional-chaining",
        "engine": "oxlint",
        "engineRule": "no-unsafe-optional-chaining",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-unsafe-optional-chaining",
        "section": "no-unsafe-optional-chaining",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-unsafe-optional-chaining.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS005",
        "name": "no-async-promise-executor",
        "engine": "oxlint",
        "engineRule": "no-async-promise-executor",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-async-promise-executor",
        "section": "no-async-promise-executor",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-async-promise-executor.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS006",
        "name": "no-compare-neg-zero",
        "engine": "oxlint",
        "engineRule": "no-compare-neg-zero",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-compare-neg-zero",
        "section": "no-compare-neg-zero",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-compare-neg-zero.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS007",
        "name": "use-isnan",
        "engine": "oxlint",
        "engineRule": "use-isnan",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/use-isnan",
        "section": "use-isnan",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review use-isnan.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS008",
        "name": "valid-typeof",
        "engine": "oxlint",
        "engineRule": "valid-typeof",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/valid-typeof",
        "section": "valid-typeof",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review valid-typeof.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS009",
        "name": "no-dupe-else-if",
        "engine": "oxlint",
        "engineRule": "no-dupe-else-if",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-dupe-else-if",
        "section": "no-dupe-else-if",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-dupe-else-if.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS010",
        "name": "no-dupe-keys",
        "engine": "oxlint",
        "engineRule": "no-dupe-keys",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-dupe-keys",
        "section": "no-dupe-keys",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-dupe-keys.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS011",
        "name": "no-duplicate-case",
        "engine": "oxlint",
        "engineRule": "no-duplicate-case",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-duplicate-case",
        "section": "no-duplicate-case",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-duplicate-case.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS012",
        "name": "no-func-assign",
        "engine": "oxlint",
        "engineRule": "no-func-assign",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-func-assign",
        "section": "no-func-assign",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-func-assign.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS013",
        "name": "no-import-assign",
        "engine": "oxlint",
        "engineRule": "no-import-assign",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-import-assign",
        "section": "no-import-assign",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-import-assign.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS014",
        "name": "no-self-assign",
        "engine": "oxlint",
        "engineRule": "no-self-assign",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-self-assign",
        "section": "no-self-assign",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-self-assign.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS015",
        "name": "no-unsafe-finally",
        "engine": "oxlint",
        "engineRule": "no-unsafe-finally",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-unsafe-finally",
        "section": "no-unsafe-finally",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-unsafe-finally.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS016",
        "name": "constructor-super",
        "engine": "oxlint",
        "engineRule": "constructor-super",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/constructor-super",
        "section": "constructor-super",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review constructor-super.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS017",
        "name": "no-this-before-super",
        "engine": "oxlint",
        "engineRule": "no-this-before-super",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-this-before-super",
        "section": "no-this-before-super",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-this-before-super.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS018",
        "name": "no-promise-executor-return",
        "engine": "oxlint",
        "engineRule": "no-promise-executor-return",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-promise-executor-return",
        "section": "no-promise-executor-return",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-promise-executor-return.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS019",
        "name": "no-loss-of-precision",
        "engine": "oxlint",
        "engineRule": "no-loss-of-precision",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-loss-of-precision",
        "section": "no-loss-of-precision",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-loss-of-precision.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS020",
        "name": "no-sparse-arrays",
        "engine": "oxlint",
        "engineRule": "no-sparse-arrays",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-sparse-arrays",
        "section": "no-sparse-arrays",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-sparse-arrays.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "JS021",
        "name": "no-unsafe-negation",
        "engine": "oxlint",
        "engineRule": "no-unsafe-negation",
        "group": "correctness",
        "level": "error",
        "reference": "https://eslint.org/docs/latest/rules/no-unsafe-negation",
        "section": "no-unsafe-negation",
        "rationale": "Uses the mature AST-based rule in Oxlint, with ESLint equivalents for Vue/conditional sources; no type-checking claim.",
        "message": "Review no-unsafe-negation.",
        "profiles": [
            "all"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "REACT001",
        "name": "react/jsx-key",
        "engine": "oxlint",
        "engineRule": "react/jsx-key",
        "group": "framework",
        "level": "error",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/react/jsx-key.html",
        "section": "react/jsx-key",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review react/jsx-key.",
        "profiles": [
            "react",
            "preact",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "REACT002",
        "name": "react/jsx-no-duplicate-props",
        "engine": "oxlint",
        "engineRule": "react/jsx-no-duplicate-props",
        "group": "framework",
        "level": "error",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/react/jsx-no-duplicate-props.html",
        "section": "react/jsx-no-duplicate-props",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review react/jsx-no-duplicate-props.",
        "profiles": [
            "react",
            "preact",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "REACT003",
        "name": "react/jsx-no-comment-textnodes",
        "engine": "oxlint",
        "engineRule": "react/jsx-no-comment-textnodes",
        "group": "framework",
        "level": "error",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/react/jsx-no-comment-textnodes.html",
        "section": "react/jsx-no-comment-textnodes",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review react/jsx-no-comment-textnodes.",
        "profiles": [
            "react",
            "preact",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "REACT004",
        "name": "react/no-children-prop",
        "engine": "oxlint",
        "engineRule": "react/no-children-prop",
        "group": "framework",
        "level": "warn",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/react/no-children-prop.html",
        "section": "react/no-children-prop",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review react/no-children-prop.",
        "profiles": [
            "react",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "REACT005",
        "name": "react/no-danger-with-children",
        "engine": "oxlint",
        "engineRule": "react/no-danger-with-children",
        "group": "framework",
        "level": "error",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/react/no-danger-with-children.html",
        "section": "react/no-danger-with-children",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review react/no-danger-with-children.",
        "profiles": [
            "react",
            "preact",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "REACT006",
        "name": "react/no-direct-mutation-state",
        "engine": "oxlint",
        "engineRule": "react/no-direct-mutation-state",
        "group": "framework",
        "level": "error",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/react/no-direct-mutation-state.html",
        "section": "react/no-direct-mutation-state",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review react/no-direct-mutation-state.",
        "profiles": [
            "react",
            "preact",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "REACT007",
        "name": "react/button-has-type",
        "engine": "oxlint",
        "engineRule": "react/button-has-type",
        "group": "framework",
        "level": "warn",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/react/button-has-type.html",
        "section": "react/button-has-type",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review react/button-has-type.",
        "profiles": [
            "react",
            "preact",
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "REACT008",
        "name": "react/jsx-no-target-blank",
        "engine": "oxlint",
        "engineRule": "react/jsx-no-target-blank",
        "group": "framework",
        "level": "warn",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/react/jsx-no-target-blank.html",
        "section": "react/jsx-no-target-blank",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review react/jsx-no-target-blank.",
        "profiles": [
            "react",
            "preact",
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "HOOK001",
        "name": "rules-of-hooks",
        "engine": "hooks",
        "engineRule": "rules-of-hooks",
        "group": "framework",
        "level": "error",
        "reference": "https://react.dev/reference/eslint-plugin-react-hooks/lints/rules-of-hooks",
        "section": "rules-of-hooks",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review rules-of-hooks.",
        "profiles": [
            "react",
            "preact",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "HOOK002",
        "name": "exhaustive-deps",
        "engine": "hooks",
        "engineRule": "exhaustive-deps",
        "group": "framework",
        "level": "warn",
        "reference": "https://react.dev/reference/eslint-plugin-react-hooks/lints/exhaustive-deps",
        "section": "exhaustive-deps",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review exhaustive-deps.",
        "profiles": [
            "react",
            "preact",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "HOOK003",
        "name": "set-state-in-render",
        "engine": "oxlint",
        "engineRule": "react/set-state-in-render",
        "group": "framework",
        "level": "error",
        "reference": "https://react.dev/reference/eslint-plugin-react-hooks/lints/set-state-in-render",
        "section": "set-state-in-render",
        "rationale": "Uses the stable native React Compiler port, checked against official compiler fixtures and the maintained JavaScript plugin.",
        "message": "Review set-state-in-render.",
        "profiles": [
            "react",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "HOOK004",
        "name": "immutability",
        "engine": "oxlint",
        "engineRule": "react/immutability",
        "group": "framework",
        "level": "warn",
        "reference": "https://react.dev/reference/eslint-plugin-react-hooks/lints/immutability",
        "section": "immutability",
        "rationale": "Uses the stable native React Compiler port, checked against official compiler fixtures and the maintained JavaScript plugin.",
        "message": "Review immutability.",
        "profiles": [
            "react",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE001",
        "name": "no-duplicate-attributes",
        "engine": "vue",
        "engineRule": "no-duplicate-attributes",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/no-duplicate-attributes.html",
        "section": "no-duplicate-attributes",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-duplicate-attributes.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE002",
        "name": "no-dupe-keys",
        "engine": "vue",
        "engineRule": "no-dupe-keys",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/no-dupe-keys.html",
        "section": "no-dupe-keys",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-dupe-keys.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE003",
        "name": "no-mutating-props",
        "engine": "vue",
        "engineRule": "no-mutating-props",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/no-mutating-props.html",
        "section": "no-mutating-props",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-mutating-props.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE004",
        "name": "no-ref-as-operand",
        "engine": "vue",
        "engineRule": "no-ref-as-operand",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/no-ref-as-operand.html",
        "section": "no-ref-as-operand",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-ref-as-operand.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE005",
        "name": "no-side-effects-in-computed-properties",
        "engine": "vue",
        "engineRule": "no-side-effects-in-computed-properties",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/no-side-effects-in-computed-properties.html",
        "section": "no-side-effects-in-computed-properties",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-side-effects-in-computed-properties.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE006",
        "name": "require-v-for-key",
        "engine": "vue",
        "engineRule": "require-v-for-key",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/require-v-for-key.html",
        "section": "require-v-for-key",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review require-v-for-key.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE007",
        "name": "valid-v-for",
        "engine": "vue",
        "engineRule": "valid-v-for",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/valid-v-for.html",
        "section": "valid-v-for",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review valid-v-for.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE008",
        "name": "valid-v-if",
        "engine": "vue",
        "engineRule": "valid-v-if",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/valid-v-if.html",
        "section": "valid-v-if",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review valid-v-if.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE009",
        "name": "valid-v-else",
        "engine": "vue",
        "engineRule": "valid-v-else",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/valid-v-else.html",
        "section": "valid-v-else",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review valid-v-else.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE010",
        "name": "valid-v-else-if",
        "engine": "vue",
        "engineRule": "valid-v-else-if",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/valid-v-else-if.html",
        "section": "valid-v-else-if",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review valid-v-else-if.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE011",
        "name": "valid-v-model",
        "engine": "vue",
        "engineRule": "valid-v-model",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/valid-v-model.html",
        "section": "valid-v-model",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review valid-v-model.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE012",
        "name": "valid-v-on",
        "engine": "vue",
        "engineRule": "valid-v-on",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/valid-v-on.html",
        "section": "valid-v-on",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review valid-v-on.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE013",
        "name": "no-v-text-v-html-on-component",
        "engine": "vue",
        "engineRule": "no-v-text-v-html-on-component",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/no-v-text-v-html-on-component.html",
        "section": "no-v-text-v-html-on-component",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-v-text-v-html-on-component.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE014",
        "name": "no-v-html",
        "engine": "vue",
        "engineRule": "no-v-html",
        "group": "framework",
        "level": "warn",
        "reference": "https://eslint.vuejs.org/rules/no-v-html.html",
        "section": "no-v-html",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-v-html.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE015",
        "name": "no-use-v-if-with-v-for",
        "engine": "vue",
        "engineRule": "no-use-v-if-with-v-for",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/no-use-v-if-with-v-for.html",
        "section": "no-use-v-if-with-v-for",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-use-v-if-with-v-for.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "VUE016",
        "name": "no-setup-props-reactivity-loss",
        "engine": "vue",
        "engineRule": "no-setup-props-reactivity-loss",
        "group": "framework",
        "level": "error",
        "reference": "https://eslint.vuejs.org/rules/no-setup-props-reactivity-loss.html",
        "section": "no-setup-props-reactivity-loss",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-setup-props-reactivity-loss.",
        "profiles": [
            "vue",
            "uniapp"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "SOLID001",
        "name": "reactivity",
        "engine": "solid",
        "engineRule": "reactivity",
        "group": "framework",
        "level": "warn",
        "reference": "https://github.com/solidjs-community/eslint-plugin-solid/blob/main/docs/rules/reactivity.md",
        "section": "reactivity",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review reactivity.",
        "profiles": [
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "SOLID002",
        "name": "no-destructure",
        "engine": "solid",
        "engineRule": "no-destructure",
        "group": "framework",
        "level": "warn",
        "reference": "https://github.com/solidjs-community/eslint-plugin-solid/blob/main/docs/rules/no-destructure.md",
        "section": "no-destructure",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-destructure.",
        "profiles": [
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "SOLID003",
        "name": "components-return-once",
        "engine": "solid",
        "engineRule": "components-return-once",
        "group": "framework",
        "level": "warn",
        "reference": "https://github.com/solidjs-community/eslint-plugin-solid/blob/main/docs/rules/components-return-once.md",
        "section": "components-return-once",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review components-return-once.",
        "profiles": [
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "SOLID004",
        "name": "jsx-no-duplicate-props",
        "engine": "solid",
        "engineRule": "jsx-no-duplicate-props",
        "group": "framework",
        "level": "warn",
        "reference": "https://github.com/solidjs-community/eslint-plugin-solid/blob/main/docs/rules/jsx-no-duplicate-props.md",
        "section": "jsx-no-duplicate-props",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review jsx-no-duplicate-props.",
        "profiles": [
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "SOLID005",
        "name": "jsx-no-script-url",
        "engine": "solid",
        "engineRule": "jsx-no-script-url",
        "group": "framework",
        "level": "warn",
        "reference": "https://github.com/solidjs-community/eslint-plugin-solid/blob/main/docs/rules/jsx-no-script-url.md",
        "section": "jsx-no-script-url",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review jsx-no-script-url.",
        "profiles": [
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "SOLID006",
        "name": "prefer-for",
        "engine": "solid",
        "engineRule": "prefer-for",
        "group": "framework",
        "level": "warn",
        "reference": "https://github.com/solidjs-community/eslint-plugin-solid/blob/main/docs/rules/prefer-for.md",
        "section": "prefer-for",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review prefer-for.",
        "profiles": [
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "SOLID007",
        "name": "no-react-specific-props",
        "engine": "solid",
        "engineRule": "no-react-specific-props",
        "group": "framework",
        "level": "warn",
        "reference": "https://github.com/solidjs-community/eslint-plugin-solid/blob/main/docs/rules/no-react-specific-props.md",
        "section": "no-react-specific-props",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review no-react-specific-props.",
        "profiles": [
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "A11Y001",
        "name": "jsx-a11y/alt-text",
        "engine": "oxlint",
        "engineRule": "jsx-a11y/alt-text",
        "group": "framework",
        "level": "warn",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/jsx_a11y/alt-text.html",
        "section": "jsx-a11y/alt-text",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review jsx-a11y/alt-text.",
        "profiles": [
            "react",
            "preact",
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "A11Y002",
        "name": "jsx-a11y/aria-props",
        "engine": "oxlint",
        "engineRule": "jsx-a11y/aria-props",
        "group": "framework",
        "level": "warn",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/jsx_a11y/aria-props.html",
        "section": "jsx-a11y/aria-props",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review jsx-a11y/aria-props.",
        "profiles": [
            "react",
            "preact",
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "A11Y003",
        "name": "jsx-a11y/aria-proptypes",
        "engine": "oxlint",
        "engineRule": "jsx-a11y/aria-proptypes",
        "group": "framework",
        "level": "warn",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/jsx_a11y/aria-proptypes.html",
        "section": "jsx-a11y/aria-proptypes",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review jsx-a11y/aria-proptypes.",
        "profiles": [
            "react",
            "preact",
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "A11Y004",
        "name": "jsx-a11y/role-has-required-aria-props",
        "engine": "oxlint",
        "engineRule": "jsx-a11y/role-has-required-aria-props",
        "group": "framework",
        "level": "warn",
        "reference": "https://oxc.rs/docs/guide/usage/linter/rules/jsx_a11y/role-has-required-aria-props.html",
        "section": "jsx-a11y/role-has-required-aria-props",
        "rationale": "Framework-specific syntax and semantics are checked by the maintained framework plugin.",
        "message": "Review jsx-a11y/role-has-required-aria-props.",
        "profiles": [
            "react",
            "preact",
            "solid"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI001",
        "name": "no-browser-globals",
        "engine": "mini",
        "engineRule": "no-browser-globals",
        "group": "framework",
        "level": "error",
        "message": "Browser DOM/storage globals are unavailable in the mini-program runtime.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/",
        "section": "no-browser-globals",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI002",
        "name": "no-direct-data-mutation",
        "engine": "mini",
        "engineRule": "no-direct-data-mutation",
        "group": "framework",
        "level": "warn",
        "message": "Use setData to update rendered mini-program state.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/reference/api/Page.html",
        "section": "no-direct-data-mutation",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI003",
        "name": "no-sync-wx-api",
        "engine": "mini",
        "engineRule": "no-sync-wx-api",
        "group": "framework",
        "level": "warn",
        "message": "Avoid synchronous wx APIs on UI execution paths.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.getStorageSync.html",
        "section": "no-sync-wx-api",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI004",
        "name": "require-list-key",
        "engine": "mini",
        "engineRule": "require-list-key",
        "group": "framework",
        "level": "warn",
        "message": "Provide a stable wx:key for wx:for.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/list.html",
        "section": "require-list-key",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI005",
        "name": "valid-list-key",
        "engine": "mini",
        "engineRule": "valid-list-key",
        "group": "framework",
        "level": "error",
        "message": "wx:key is a property name or *this, not an interpolation.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/list.html",
        "section": "valid-list-key",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI006",
        "name": "unique-attributes",
        "engine": "mini",
        "engineRule": "unique-attributes",
        "group": "framework",
        "level": "error",
        "message": "Duplicate WXML attributes are ambiguous.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/",
        "section": "unique-attributes",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI008",
        "name": "no-string-boolean",
        "engine": "mini",
        "engineRule": "no-string-boolean",
        "group": "framework",
        "level": "warn",
        "message": "A literal false string is truthy; bind {{false}} for a Boolean property.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/data.html",
        "section": "no-string-boolean",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI009",
        "name": "no-string-condition",
        "engine": "mini",
        "engineRule": "no-string-condition",
        "group": "framework",
        "level": "warn",
        "message": "A literal false condition is a nonempty string; bind {{false}}.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/conditional.html",
        "section": "no-string-condition",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "MINI007",
        "name": "exclusive-condition",
        "engine": "mini",
        "engineRule": "exclusive-condition",
        "group": "framework",
        "level": "error",
        "message": "wx:if, wx:elif and wx:else cannot share one element.",
        "reference": "https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/conditional.html",
        "section": "exclusive-condition",
        "rationale": "WeChat runtime and template constraints; script rules require mini-program context.",
        "profiles": [
            "wechat",
            "uniapp",
            "taro"
        ],
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "TSTYPE001",
        "name": "typescript/no-floating-promises",
        "engine": "typed",
        "engineRule": "typescript/no-floating-promises",
        "group": "correctness",
        "level": "error",
        "reference": "https://typescript-eslint.io/rules/no-floating-promises",
        "section": "no-floating-promises",
        "rationale": "Uses the stable Oxlint/tsgolint TypeScript program and type information; opt in with type_aware=true.",
        "message": "Review no-floating-promises.",
        "profiles": [
            "all"
        ],
        "requiresTypeInformation": true,
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "TSTYPE002",
        "name": "typescript/no-misused-promises",
        "engine": "typed",
        "engineRule": "typescript/no-misused-promises",
        "group": "correctness",
        "level": "error",
        "reference": "https://typescript-eslint.io/rules/no-misused-promises",
        "section": "no-misused-promises",
        "rationale": "Uses the stable Oxlint/tsgolint TypeScript program and type information; opt in with type_aware=true.",
        "message": "Review no-misused-promises.",
        "profiles": [
            "all"
        ],
        "requiresTypeInformation": true,
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "TSTYPE003",
        "name": "typescript/await-thenable",
        "engine": "typed",
        "engineRule": "typescript/await-thenable",
        "group": "correctness",
        "level": "warn",
        "reference": "https://typescript-eslint.io/rules/await-thenable",
        "section": "await-thenable",
        "rationale": "Uses the stable Oxlint/tsgolint TypeScript program and type information; opt in with type_aware=true.",
        "message": "Review await-thenable.",
        "profiles": [
            "all"
        ],
        "requiresTypeInformation": true,
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "TSTYPE004",
        "name": "typescript/no-unsafe-assignment",
        "engine": "typed",
        "engineRule": "typescript/no-unsafe-assignment",
        "group": "correctness",
        "level": "warn",
        "reference": "https://typescript-eslint.io/rules/no-unsafe-assignment",
        "section": "no-unsafe-assignment",
        "rationale": "Uses the stable Oxlint/tsgolint TypeScript program and type information; opt in with type_aware=true.",
        "message": "Review no-unsafe-assignment.",
        "profiles": [
            "all"
        ],
        "requiresTypeInformation": true,
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "TSTYPE005",
        "name": "typescript/no-unsafe-member-access",
        "engine": "typed",
        "engineRule": "typescript/no-unsafe-member-access",
        "group": "correctness",
        "level": "warn",
        "reference": "https://typescript-eslint.io/rules/no-unsafe-member-access",
        "section": "no-unsafe-member-access",
        "rationale": "Uses the stable Oxlint/tsgolint TypeScript program and type information; opt in with type_aware=true.",
        "message": "Review no-unsafe-member-access.",
        "profiles": [
            "all"
        ],
        "requiresTypeInformation": true,
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    },
    {
        "id": "TSTYPE006",
        "name": "typescript/unbound-method",
        "engine": "typed",
        "engineRule": "typescript/unbound-method",
        "group": "correctness",
        "level": "warn",
        "reference": "https://typescript-eslint.io/rules/unbound-method",
        "section": "unbound-method",
        "rationale": "Uses the stable Oxlint/tsgolint TypeScript program and type information; opt in with type_aware=true.",
        "message": "Review unbound-method.",
        "profiles": [
            "all"
        ],
        "requiresTypeInformation": true,
        "tests": true,
        "allowlistOnly": false,
        "fixable": false,
        "basis": "project-policy"
    }
];
//# sourceMappingURL=web-rules.js.map