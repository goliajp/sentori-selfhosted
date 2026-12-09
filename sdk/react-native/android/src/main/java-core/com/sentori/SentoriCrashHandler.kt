// GENERATED MIRROR — do not edit.
// Source of truth: sdk/native/android/src/main/java/com/sentori/SentoriCrashHandler.kt
// Run `node scripts/sync-native-core.mjs` after editing it.
package com.sentori

import android.content.Context
import androidx.annotation.VisibleForTesting
import android.os.Build
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

/**
 * Static crash handler — captures Java/Kotlin uncaught exceptions on
 * Android and writes one event-shaped JSON file per crash to
 * <filesDir>/sentori/pending/<uuid>.json. JS drains that directory on
 * next launch via Sentori.drainPending().
 *
 * What this does NOT do (Phase 7 v0.1):
 *   - native crashes (NDK / SIGSEGV) — Phase 7 explicitly skips signal-
 *     based handlers per ROADMAP.
 *   - ANR detection — deferred to v0.2.
 */
object SentoriCrashHandler {

    @Volatile private var currentConfig: Map<String, String> = emptyMap()
    private const val PENDING_DIR_NAME = "sentori/pending"

    @Volatile private var appCtx: Context? = null
    @Volatile private var previousHandler: Thread.UncaughtExceptionHandler? = null
    private var installedHandler: Thread.UncaughtExceptionHandler? = null

    @Synchronized
    @JvmStatic
    fun register(context: Context) {
        appCtx = context.applicationContext
        // Reconfiguring the SDK must not chain this handler to itself.
        if (installedHandler != null) return
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        previousHandler = previous
        val handler = Thread.UncaughtExceptionHandler { thread, throwable ->
            try {
                write(throwable)
            } catch (_: Throwable) {
                // never throw inside the crash handler
            }
            previous?.uncaughtException(thread, throwable)
        }
        installedHandler = handler
        Thread.setDefaultUncaughtExceptionHandler(handler)
        // Phase 42 sub-F.01: have the screenshot helper track the
        // foreground Activity so it knows which Window to PixelCopy.
        (appCtx as? android.app.Application)?.let {
            // Both helpers delegate to this tracker. Calling both also eagerly
            // loads capture machinery and repeats reflective activity discovery.
            SentoriForegroundActivity.install(it)
        }
    }

    /**
     * Bind a context without taking over the process's uncaught-exception
     * handler.
     *
     * `register` installs a global handler and hooks the Activity
     * lifecycle, neither of which a unit test wants — and Robolectric
     * would carry the handler across test classes. This binds only the
     * context that [write] needs.
     */
    @VisibleForTesting
    @JvmStatic
    fun installForTesting(context: Context) {
        appCtx = context.applicationContext
    }

    @VisibleForTesting
    @Synchronized
    internal fun resetForTests() {
        if (installedHandler != null && Thread.getDefaultUncaughtExceptionHandler() === installedHandler) {
            Thread.setDefaultUncaughtExceptionHandler(previousHandler)
        }
        installedHandler = null
        previousHandler = null
        appCtx = null
        currentConfig = emptyMap()
    }

    /**
     * Run the persist path on a throwable, as if it had crashed the app.
     *
     * Exposes [write] rather than duplicating it: a test that reimplemented
     * the JSON shape would pass while the real one drifted, which is the
     * opposite of what it is for.
     */
    @VisibleForTesting
    @JvmStatic
    fun persistForTesting(throwable: Throwable) {
        write(throwable)
    }

    @JvmStatic
    fun setConfig(config: Map<String, Any?>) {
        // This is also called before register() binds the first Context.
        // Each crash file already contains its launch's metadata.
        currentConfig = config.mapNotNull { (key, value) ->
            (value as? String)?.let { key to it }
        }.toMap()
    }

    @JvmStatic
    fun consumePending(): List<String> {
        val dir = pendingDir() ?: return emptyList()
        if (!dir.exists()) return emptyList()
        val out = mutableListOf<String>()
        val files = dir.listFiles { f -> f.extension == "json" } ?: emptyArray()
        for (f in files) {
            try {
                out.add(f.readText())
            } catch (_: Throwable) {
                // skip unreadable file
            }
            f.delete()
        }
        return out
    }

    // ── internals ────────────────────────────────────────────────

    internal fun pendingDir(): File? {
        val ctx = appCtx ?: return null
        val dir = File(ctx.filesDir, PENDING_DIR_NAME)
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    internal fun configMap(): Map<String, String> {
        return currentConfig
    }

    private fun write(throwable: Throwable) {
        val cfg = configMap()
        val release = cfg["release"] ?: "unknown"
        val environment = cfg["environment"] ?: "prod"
        val context = SentoriScope.captureContext(cfg["group"])

        val device = JSONObject().apply {
            put("os", "android")
            put("osVersion", Build.VERSION.RELEASE)
            put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
        }

        val app = JSONObject().apply {
            put("version", appVersion())
            put("build", appBuild())
        }

        val error = errorToJson(throwable)

        // v0.9.5 #7 — detect crashes originating from native code (JNI
        // / .so libs). Pure SIGSEGV in a stripped .so won't reach us
        // without breakpad (queued for v1.1), but throws that surface
        // as UnsatisfiedLinkError or have native frames in the stack
        // are tagged so the dashboard can split them out.
        val tags = JSONObject()
        if (SentoriNativeOrigin.looksNative(throwable)) {
            tags.put("native_signal", "true")
        }

        val event = JSONObject().apply {
            put("id", uuidLower())
            put("timestamp", iso8601Now())
            put("kind", "error")
            put("platform", "android")
            put("release", release)
            put("environment", environment)
            put("_sentoriIngestRoute", cfg["_sentoriIngestRoute"])
            context?.let { put("context", JSONObject(it)) }
            put("device", device)
            put("app", app)
            put("user", JSONObject.NULL)
            put("tags", tags)
            put("breadcrumbs", JSONArray())
            put("error", error)
            put("fingerprint", JSONArray())
            put("traceId", JSONObject.NULL)
            put("spanId", JSONObject.NULL)
        }

        // Phase 42 sub-F.05/08: capture screen + view tree before the
        // app dies, attach as `_pendingAttachments` for the JS side to
        // upload on next launch (same shape as iOS sub-E).
        attachPending(event)

        val dir = pendingDir() ?: return
        val file = File(dir, "${uuidLower()}.json")
        try {
            file.writeText(event.toString())
        } catch (_: Throwable) {
            // best-effort
        }
    }

    /**
     * Test-only seam that writes a crash file verbatim.
     *
     * `persistForTesting(throwable)` goes through `write`, which
     * composes the file from a live throwable and a live window —
     * neither of which a Robolectric test can arrange. Delivery tests
     * need to state the file they are about to deliver, particularly
     * the pre-death attachments, which only exist when there was a
     * window to capture.
     */
    internal fun persistRawForTesting(event: JSONObject) {
        val dir = pendingDir() ?: return
        try {
            File(dir, "${uuidLower()}.json").writeText(event.toString())
        } catch (_: Throwable) {
            // best-effort
        }
    }

    private fun attachPending(event: JSONObject) {
        val snap = try {
            SentoriScreenshotCapture.captureKeyWindow()
        } catch (_: Throwable) {
            null
        } ?: return
        val pending = JSONArray()

        @Suppress("UNCHECKED_CAST")
        val sc = snap["screenshot"] as? Map<String, Any>
        if (sc != null) {
            val b64 = sc["base64"] as? String
            val mt = (sc["mediaType"] as? String) ?: "image/webp"
            if (b64 != null) {
                pending.put(JSONObject().apply {
                    put("kind", "screenshot")
                    put("base64", b64)
                    put("mediaType", mt)
                    put("source", "android")
                })
            }
        }
        val vt = snap["viewTree"]
        if (vt != null) {
            // Convert Map → JSONObject → string → base64
            val asJson = SentoriScreenshotCapture.toJson(vt)
            val base64 = Base64.encodeToString(
                asJson.toString().toByteArray(Charsets.UTF_8),
                Base64.NO_WRAP,
            )
            pending.put(JSONObject().apply {
                put("kind", "viewTree")
                put("base64", base64)
                put("mediaType", "application/json")
                put("source", "android")
            })
        }
        if (pending.length() > 0) {
            event.put("_pendingAttachments", pending)
        }
    }

    private fun errorToJson(throwable: Throwable, depth: Int = 0): JSONObject {
        return JSONObject().apply {
            put("type", throwable.javaClass.name)
            put("message", throwable.message ?: "")
            put("stack", framesToJson(throwable))
            val cause = throwable.cause
            if (cause != null && cause !== throwable && depth < 8) {
                put("cause", errorToJson(cause, depth + 1))
            } else {
                put("cause", JSONObject.NULL)
            }
        }
    }

    private fun framesToJson(throwable: Throwable): JSONArray {
        val arr = JSONArray()
        for (f in throwable.stackTrace) {
            val frame = JSONObject().apply {
                put("function", "${f.className}.${f.methodName}")
                put("file", f.fileName ?: "<unknown>")
                put("line", f.lineNumber.coerceAtLeast(0))
                put("inApp", isInApp(f))
            }
            arr.put(frame)
        }
        return arr
    }

    private fun isInApp(f: StackTraceElement): Boolean {
        val cls = f.className
        if (cls.startsWith("android.")) return false
        if (cls.startsWith("androidx.")) return false
        if (cls.startsWith("java.")) return false
        if (cls.startsWith("javax.")) return false
        if (cls.startsWith("kotlin.")) return false
        if (cls.startsWith("kotlinx.")) return false
        if (cls.startsWith("com.facebook.react.")) return false
        if (cls.startsWith("com.android.")) return false
        if (cls.startsWith("dalvik.")) return false
        if (cls.startsWith("sun.")) return false
        return true
    }

    private fun iso8601Now(): String {
        val f = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        f.timeZone = TimeZone.getTimeZone("UTC")
        return f.format(Date())
    }

    private fun uuidLower(): String = UUID.randomUUID().toString().lowercase(Locale.US)

    private fun appVersion(): String {
        val ctx = appCtx ?: return "0.0.0"
        return try {
            val pi = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
            pi.versionName ?: "0.0.0"
        } catch (_: Throwable) {
            "0.0.0"
        }
    }

    private fun appBuild(): String {
        val ctx = appCtx ?: return "0"
        return try {
            val pi = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
            pi.longVersionCode.toString()
        } catch (_: Throwable) {
            "0"
        }
    }
}
