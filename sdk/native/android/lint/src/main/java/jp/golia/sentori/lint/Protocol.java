package jp.golia.sentori.lint;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

// Schema-specific JSON reader. It accepts exactly {version:1,files:[strings]}.
// Unknown/duplicate keys, invalid escapes, trailing data and non-string paths
// are errors, rather than evidence of a clean scan. No JSON dependency is needed.
final class Protocol {
    record Request(List<String> files) {}
    private final String input;
    private int at;
    private Protocol(String input) { this.input = input; }

    static Request read(String input) {
        Protocol p = new Protocol(input);
        p.expect('{');
        Integer version = null;
        List<String> files = null;
        var keys = new HashSet<String>();
        if (!p.consume('}')) {
            do {
                String key = p.string();
                if (!keys.add(key)) throw p.error("duplicate key");
                p.expect(':');
                switch (key) {
                    case "version" -> {
                        p.space();
                        int start = p.at;
                        while (p.at < input.length() && Character.isDigit(input.charAt(p.at))) p.at++;
                        if (!input.substring(start, p.at).equals("1")) throw p.error("unsupported protocol version");
                        version = 1;
                    }
                    case "files" -> {
                        files = new ArrayList<>();
                        p.expect('[');
                        if (!p.consume(']')) {
                            do { files.add(p.string()); } while (p.consume(','));
                            p.expect(']');
                        }
                    }
                    default -> throw p.error("unknown key " + key);
                }
            } while (p.consume(','));
            p.expect('}');
        }
        p.space();
        if (p.at != input.length() || version == null || files == null) throw p.error("incomplete request or trailing input");
        if (new HashSet<>(files).size() != files.size()) throw p.error("duplicate file");
        return new Request(List.copyOf(files));
    }
    private void space() {
        while (at < input.length() && " \r\n\t".indexOf(input.charAt(at)) >= 0) at++;
    }
    private boolean consume(char c) {
        space();
        if (at < input.length() && input.charAt(at) == c) { at++; return true; }
        return false;
    }
    private void expect(char c) { if (!consume(c)) throw error("expected " + c); }
    private IllegalArgumentException error(String message) {
        return new IllegalArgumentException(message + " at JSON offset " + at);
    }
    private String string() {
        expect('"');
        StringBuilder out = new StringBuilder();
        while (at < input.length()) {
            char c = input.charAt(at++);
            if (c == '"') return out.toString();
            if (c < 0x20) throw error("unescaped control character");
            if (c != '\\') { out.append(c); continue; }
            if (at == input.length()) throw error("incomplete escape");
            switch (input.charAt(at++)) {
                case '"' -> out.append('"');
                case '\\' -> out.append('\\');
                case '/' -> out.append('/');
                case 'b' -> out.append('\b');
                case 'f' -> out.append('\f');
                case 'n' -> out.append('\n');
                case 'r' -> out.append('\r');
                case 't' -> out.append('\t');
                case 'u' -> {
                    if (at + 4 > input.length()) throw error("incomplete unicode escape");
                    int code = 0;
                    for (int i = 0; i < 4; i++) {
                        int digit = "0123456789abcdef".indexOf(Character.toLowerCase(input.charAt(at++)));
                        if (digit < 0) throw error("invalid unicode escape");
                        code = (code << 4) | digit;
                    }
                    out.append((char) code);
                }
                default -> throw error("invalid escape");
            }
        }
        throw error("unterminated string");
    }
    static String quote(String value) {
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (c < 0x20) out.append(String.format("\\u%04x", (int)c));
                    else out.append(c);
                }
            }
        }
        return out.append('"').toString();
    }
}
