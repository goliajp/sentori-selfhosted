package jp.golia.sentori.lint;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.stream.Collectors;

public final class Main {
    static final String RULESET = "kotlin-2.4.21/kotlin-quality-v1";
    public static void main(String[] args) {
        try {
            if (args.length == 1 && args[0].equals("--version")) {
                System.out.println("sentori-lint-kotlin 0.3.0 (Kotlin PSI 2.4.21)"); return;
            }
            if (args.length != 0) throw new IllegalArgumentException("Pass a version 1 JSON request on stdin, or --version.");
            String input = StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(System.in.readAllBytes())).toString();
            Protocol.Request request = Protocol.read(input);
            var findings = new ArrayList<Analyzer.Finding>();
            try (var analyzer = new Analyzer()) {
                for (String path : request.files()) {
                    Path file = Path.of(path);
                    if (file.isAbsolute() || !path.endsWith(".kt") || path.contains("\\") || Arrays.asList(path.split("/", -1)).contains("..")) throw new IllegalArgumentException("Expected repository-relative .kt path: " + path);
                    findings.addAll(analyzer.analyze(Files.readString(file, StandardCharsets.UTF_8), path));
                }
            }
            String result = "{\"version\":1,\"ruleset\":" + Protocol.quote(RULESET)
                + ",\"files\":[" + request.files().stream().map(Protocol::quote).collect(Collectors.joining(",")) + "]"
                + ",\"diagnostics\":[" + findings.stream().map(Analyzer.Finding::json).collect(Collectors.joining(",")) + "]}\n";
            var output = new OutputStreamWriter(System.out, StandardCharsets.UTF_8);
            output.write(result); output.flush();
        } catch (Exception error) {
            System.err.println("sentori-lint-kotlin: " + error.getMessage());
            System.exit(2);
        }
    }
}
