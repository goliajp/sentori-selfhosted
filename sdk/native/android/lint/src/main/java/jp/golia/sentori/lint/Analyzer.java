package jp.golia.sentori.lint;

import java.util.*;
import org.jetbrains.kotlin.cli.common.CLIConfigurationKeys;
import org.jetbrains.kotlin.cli.common.messages.MessageCollector;
import org.jetbrains.kotlin.cli.jvm.compiler.EnvironmentConfigFiles;
import org.jetbrains.kotlin.cli.jvm.compiler.KotlinCoreEnvironment;
import org.jetbrains.kotlin.config.CommonConfigurationKeys;
import org.jetbrains.kotlin.config.CompilerConfiguration;
import org.jetbrains.kotlin.lexer.KtTokens;
import org.jetbrains.kotlin.psi.*;
import org.jetbrains.kotlin.com.intellij.openapi.Disposable;
import org.jetbrains.kotlin.com.intellij.openapi.util.Disposer;
import org.jetbrains.kotlin.com.intellij.psi.PsiElement;
import org.jetbrains.kotlin.com.intellij.psi.PsiErrorElement;
import org.jetbrains.kotlin.com.intellij.psi.util.PsiTreeUtil;

final class Analyzer implements AutoCloseable {
    record Finding(String rule, String path, int line, int column, Integer measured) {
        String json() {
            return "{\"rule\":" + Protocol.quote(rule) + ",\"path\":" + Protocol.quote(path)
                + ",\"line\":" + line + ",\"column\":" + column
                + (measured == null ? "" : ",\"measured\":" + measured) + "}";
        }
    }
    private final Disposable disposable = Disposer.newDisposable("sentori-lint-kotlin");
    private final KtPsiFactory factory;
    Analyzer() {
        var config = org.jetbrains.kotlin.cli.CompilerConfigurationCreationKt.create(CompilerConfiguration.Companion);
        config.put(CommonConfigurationKeys.MODULE_NAME, "sentori-lint");
        config.put(CLIConfigurationKeys.MESSAGE_COLLECTOR_KEY, MessageCollector.Companion.getNONE());
        var environment = KotlinCoreEnvironment.Companion.createForProduction(disposable, config, EnvironmentConfigFiles.JVM_CONFIG_FILES);
        factory = new KtPsiFactory(environment.getProject(), false);
    }
    @Override public void close() { Disposer.dispose(disposable); }

    List<Finding> analyze(String raw, String path) {
        // PSI and the location map see the same normalized text. UTF-16 offsets
        // remain native Java string offsets; CRLF is a single physical newline.
        String source = raw.replace("\r\n", "\n").replace('\r', '\n');
        KtFile file = factory.createFile(path.substring(path.lastIndexOf('/') + 1), source);
        var map = new Lines(source);
        PsiErrorElement error = PsiTreeUtil.findChildOfType(file, PsiErrorElement.class);
        if (error != null) throw new IllegalArgumentException(path + ":" + map.line(error.getTextOffset()) + ": Kotlin parse failed: " + error.getErrorDescription());
        var out = new ArrayList<Finding>();
        Map<String, String> imports = new HashMap<>();
        for (KtImportDirective directive : file.getImportDirectives()) {
            if (directive.getImportedFqName() == null) continue;
            String name = directive.getImportedFqName().asString();
            if (directive.isAllUnder() && name.equals("kotlinx.coroutines")) {
                imports.put("GlobalScope", "kotlinx.coroutines.GlobalScope");
                imports.put("runBlocking", "kotlinx.coroutines.runBlocking");
            } else if (!directive.isAllUnder()) {
                String local = directive.getAliasName();
                imports.put(local == null ? name.substring(name.lastIndexOf('.') + 1) : local, name);
            }
        }
        file.accept(new KtTreeVisitorVoid() {
            private void emit(String rule, PsiElement node) { emit(rule, node, null); }
            private void emit(String rule, PsiElement node, Integer measured) {
                int offset = node.getTextOffset();
                out.add(new Finding(rule, path, map.line(offset), map.column(offset), measured));
            }
            @Override public void visitImportDirective(KtImportDirective directive) {
                if (directive.isAllUnder()) emit("AKS001", directive);
                // Imports are declarations, not GlobalScope uses.
            }
            @Override public void visitPostfixExpression(KtPostfixExpression expression) {
                if (expression.getOperationToken() == KtTokens.EXCLEXCL) emit("KTSAFE001", expression.getOperationReference());
                super.visitPostfixExpression(expression);
            }
            @Override public void visitSimpleNameExpression(KtSimpleNameExpression expression) {
                if (!(expression instanceof KtNameReferenceExpression)) { super.visitSimpleNameExpression(expression); return; }
                if (PsiTreeUtil.getParentOfType(expression, KtPackageDirective.class) == null) {
                    String resolved = importedName(expression, imports);
                    if ("kotlinx.coroutines.GlobalScope".equals(resolved)) emit("KTCON001", expression);
                }
                super.visitSimpleNameExpression(expression);
            }
            @Override public void visitCallExpression(KtCallExpression expression) {
                if (expression.getCalleeExpression() instanceof KtNameReferenceExpression name) {
                    String resolved;
                    if (expression.getParent() instanceof KtQualifiedExpression qualified && qualified.getSelectorExpression() == expression) {
                        String receiver = qualifiedName(qualified.getReceiverExpression());
                        resolved = receiver == null ? null : receiver + "." + name.getReferencedName();
                    } else {
                        resolved = imports.get(name.getReferencedName());
                    }
                    if ("kotlinx.coroutines.runBlocking".equals(resolved)) emit("KTCON002", name);
                }
                super.visitCallExpression(expression);
            }
            @Override public void visitNamedFunction(KtNamedFunction function) {
                if (function.getName() != null && function.getFunKeyword() != null && function.getBodyExpression() != null) {
                    int length = map.line(function.getBodyExpression().getTextRange().getEndOffset() - 1) - map.line(function.getFunKeyword().getTextOffset()) + 1;
                    if (length > 50) emit("KTMAINT001", function.getFunKeyword(), length);
                }
                super.visitNamedFunction(function);
            }
            @Override public void visitParameterList(KtParameterList parameters) {
                if (declarationParameters(parameters) && parameters.getParameters().size() > 5) emit("KTAPI001", parameters, parameters.getParameters().size());
                super.visitParameterList(parameters);
            }
            @Override public void visitParameter(KtParameter parameter) {
                if (parameter.getParent() instanceof KtParameterList list && declarationParameters(list)
                    && parameter.getTypeReference() != null && parameter.getTypeReference().getTypeElement() instanceof KtUserType type
                    && "Boolean".equals(type.getReferencedName()) && type.getTypeArguments().isEmpty()
                    && (type.getQualifier() == null || "kotlin".equals(type.getQualifier().getText()))) {
                    emit("KTAPI002", parameter.getTypeReference());
                }
                super.visitParameter(parameter);
            }
            @Override public void visitProperty(KtProperty property) {
                String name = property.getName();
                if (property.hasModifier(KtTokens.CONST_KEYWORD) && name != null && name.chars().allMatch(c -> c < 128)
                    && !name.matches("[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*")) emit("AKS003", property.getNameIdentifier());
                super.visitProperty(property);
            }
            private void body(KtExpression body) {
                if (body != null && !(body instanceof KtBlockExpression)) emit("AKS002", body);
            }
            @Override public void visitForExpression(KtForExpression expression) { body(expression.getBody()); super.visitForExpression(expression); }
            @Override public void visitWhileExpression(KtWhileExpression expression) { body(expression.getBody()); super.visitWhileExpression(expression); }
            @Override public void visitDoWhileExpression(KtDoWhileExpression expression) { body(expression.getBody()); super.visitDoWhileExpression(expression); }
            @Override public void visitIfExpression(KtIfExpression expression) {
                KtIfExpression root = expression;
                KtIfExpression parent;
                while ((parent = PsiTreeUtil.getParentOfType(root, KtIfExpression.class)) != null && parent.getElse() == root) root = parent;
                boolean shortForm = map.singleLine(root) && !(root.getElse() instanceof KtIfExpression);
                if (!shortForm) {
                    body(expression.getThen());
                    if (!(expression.getElse() instanceof KtIfExpression)) body(expression.getElse());
                }
                super.visitIfExpression(expression);
            }
            @Override public void visitWhenEntry(KtWhenEntry entry) {
                if (!map.singleLine(entry)) body(entry.getExpression());
                super.visitWhenEntry(entry);
            }
        });
        if (map.physicalCount() > 300) out.add(new Finding("KTMAINT002", path, 1, 1, map.physicalCount()));
        return out;
    }
    private static boolean declarationParameters(KtParameterList list) {
        return list.getParent() instanceof KtNamedFunction || list.getParent() instanceof KtConstructor<?>;
    }
    private static String qualifiedName(KtExpression expression) {
        if (expression instanceof KtNameReferenceExpression name) return name.getReferencedName();
        if (expression instanceof KtDotQualifiedExpression qualified) {
            String left = qualifiedName(qualified.getReceiverExpression());
            String right = qualifiedName(qualified.getSelectorExpression());
            return left == null || right == null ? null : left + "." + right;
        }
        return null;
    }
    private static String importedName(KtSimpleNameExpression expression, Map<String, String> imports) {
        if (expression.getParent() instanceof KtQualifiedExpression qualified && qualified.getSelectorExpression() == expression) {
            String receiver = qualifiedName(qualified.getReceiverExpression());
            return receiver == null ? null : receiver + "." + expression.getReferencedName();
        }
        return imports.get(expression.getReferencedName());
    }
    private static final class Lines {
        private final int[] starts;
        private final String source;
        Lines(String source) {
            this.source = source;
            var values = new ArrayList<Integer>(); values.add(0);
            for (int i = 0; i < source.length(); i++) if (source.charAt(i) == '\n') values.add(i + 1);
            starts = values.stream().mapToInt(Integer::intValue).toArray();
        }
        int line(int offset) { int at = Arrays.binarySearch(starts, offset); return at >= 0 ? at + 1 : -at - 1; }
        int column(int offset) { return offset - starts[line(offset) - 1] + 1; }
        int physicalCount() { return source.isEmpty() ? 0 : starts.length - (source.endsWith("\n") ? 1 : 0); }
        boolean singleLine(PsiElement element) { return line(element.getTextOffset()) == line(Math.max(element.getTextOffset(), element.getTextRange().getEndOffset() - 1)); }
    }
}
