package jp.golia.sentori.lint;

import java.util.*;

public final class AnalyzerTest {
    private static int checks;
    private static void expect(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }
    private static long count(List<Analyzer.Finding> findings, String rule) {
        return findings.stream().filter(f -> f.rule().equals(rule)).count();
    }
    private static void rejects(Runnable call, String message) {
        try { call.run(); } catch (IllegalArgumentException expected) { checks++; return; }
        throw new AssertionError(message);
    }
    public static void main(String[] args) {
        var names = List.of("App.kt", "unicode-🦊.kt", "a\"b.kt");
        String json = "{\"version\":1,\"files\":[" + String.join(",", names.stream().map(Protocol::quote).toList()) + "]}";
        expect(Protocol.read(json).files().equals(names), "JSON paths round trip");
        for (String bad : List.of("{}", "{\"version\":2,\"files\":[]}", "{\"version\":1,\"version\":1,\"files\":[]}", "{\"version\":1,\"files\":[1]}", "{\"version\":1,\"files\":[],}", "{\"version\":1,\"files\":[\"x.kt\",\"x.kt\"]}", json + " junk")) rejects(() -> Protocol.read(bad), "invalid request accepted");
        try (var analyzer = new Analyzer()) {
            var syntax = analyzer.analyze("import foo.*\nfun f(x: String?) { val y = x!! }\nconst val wrongName = 1\n", "App.kt");
            expect(count(syntax, "AKS001") == 1, "wildcard import");
            expect(count(syntax, "KTSAFE001") == 1, "postfix assertion");
            expect(count(syntax, "AKS003") == 1, "constant name");
            String safe = "// !! GlobalScope runBlocking\nval text = \"!!\"\nval raw = \"\"\"GlobalScope\nrunBlocking !!\"\"\"\nconst val GOOD_NAME = 1\nfun f() { val x = !condition }";
            expect(analyzer.analyze(safe, "Clean.kt").isEmpty(), "comments, strings, negation");
            var imports = analyzer.analyze("import kotlinx.coroutines.GlobalScope as GS\nimport kotlinx.coroutines.runBlocking as blocking\nfun f() { GS.launch {}; blocking {}; kotlinx.coroutines.GlobalScope.launch {}; kotlinx.coroutines.runBlocking {}; unrelated.runBlocking {} }", "App.kt");
            expect(count(imports, "KTCON001") == 2, "GlobalScope aliases and qualifiers");
            expect(count(imports, "KTCON002") == 2, "runBlocking aliases and qualifiers");
            expect(count(analyzer.analyze("object GlobalScope { fun runBlocking() {} }; fun f() { GlobalScope.runBlocking() }", "Custom.kt"), "KTCON002") == 0, "unrelated names");
            var unrelated = analyzer.analyze("import kotlinx.coroutines.runBlocking\nimport kotlinx.coroutines.GlobalScope\nfun f() { unrelated?.runBlocking {}; unrelated?.GlobalScope }", "Unrelated.kt");
            expect(count(unrelated, "KTCON001") == 0 && count(unrelated, "KTCON002") == 0, "safe-qualified unrelated members are not coroutine imports");
            expect(count(analyzer.analyze("val s = \"${value!!}\"", "Template.kt"), "KTSAFE001") == 1, "template expressions remain code");
            var braces = analyzer.analyze("fun f() {\nif (a) one() else two()\nif (a)\n one()\nelse\n two()\nfor (x in xs) one()\nwhile (a) one()\ndo one() while (a)\nwhen (a) {\n 0 -> one()\n else ->\n two()\n}\n}", "Braces.kt");
            expect(count(braces, "AKS002") == 6, "brace exceptions and required bodies");
            expect(count(analyzer.analyze("fun f() { if (a) one() else if (b) two() else three() }", "Chain.kt"), "AKS002") == 3, "else-if chain is not the single-line exception");
            String parameters = "fun f(a: Boolean, b: kotlin.Boolean, c: Boolean?, d: List<Boolean>, e: (Boolean) -> Unit, f: Int = 0) {}\nclass Box(a: Int, b: Int, c: Int, d: Int, e: Int, vararg f: Int)\nval callback: (Boolean) -> Unit = { flag -> }";
            var params = analyzer.analyze(parameters, "Parameters.kt");
            expect(count(params, "KTAPI001") == 2, "function and constructor parameter counts");
            expect(count(params, "KTAPI002") == 2, "explicit nonoptional Boolean parameters");
            for (int lines : new int[] {50, 51, 200, 201}) {
                String function = "fun f() {\n" + "    work()\n".repeat(lines - 2) + "}";
                var length = analyzer.analyze(function, "Length.kt");
                expect(count(length, "KTMAINT001") == (lines > 50 ? 1 : 0), "function target boundary " + lines);
                if (lines > 50) expect(length.get(0).measured() == lines, "measured function length");
            }
            String defaults = "fun f(\n done: () -> Unit = {}\n) {\n" + "work()\n".repeat(47) + "}";
            expect(analyzer.analyze(defaults, "Default.kt").stream().anyMatch(f -> f.rule().equals("KTMAINT001") && f.measured() == 51), "default lambda is not the function end");
            String declaration = "interface Api { fun missingBody() }\n" + "\n".repeat(60);
            expect(count(analyzer.analyze(declaration, "Api.kt"), "KTMAINT001") == 0, "bodyless function");
            String expression = "fun f() = listOf(\n" + " 1,\n".repeat(49) + ")";
            expect(analyzer.analyze(expression, "Expression.kt").stream().anyMatch(f -> f.rule().equals("KTMAINT001") && f.measured() == 51), "expression function span");
            for (String newline : List.of("\n", "\r\n", "\r")) {
                var files = analyzer.analyze(("// line" + newline).repeat(301), "File.kt");
                expect(files.size() == 1 && files.get(0).measured() == 301, "physical file lines");
                String line = "val label = \"🦊\"; val value = item!!";
                var locations = analyzer.analyze("// header" + newline + line, "Unicode.kt");
                expect(locations.get(0).line() == 2 && locations.get(0).column() == line.indexOf("!!") + 1, "UTF-16 and line endings");
            }
            rejects(() -> analyzer.analyze("fun broken( {", "Broken.kt"), "parse failures are not clean");
        }
        System.out.println("Kotlin analyzer: " + checks + " assertions passed");
    }
}
