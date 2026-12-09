// GENERATED MIRROR — do not edit.
// Source of truth: sdk/native/android/src/main/java/com/sentori/SentoriExitInfo.kt
// Run `node scripts/sync-native-core.mjs` after editing it.
package com.sentori

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import java.io.InputStream

/**
 * Why the last process died, asked of the system rather than guessed.
 *
 * The watchdog in [SentoriAnrWatchdog] infers an ANR from the main
 * thread missing a tick. That is the only thing available before
 * Android 11, and it is an inference: a debugger pause, a long GC or a
 * device going to sleep all look the same to it, and it cannot see an
 * ANR that killed the process before it could write anything.
 *
 * From API 30 the system keeps the answer. `getHistoricalProcessExitReasons`
 * returns the same records Play Console reports on, including the ANR
 * trace the system itself captured — so a report from here and the
 * number the customer's release dashboard shows come from one source
 * and agree. That is the point: an ANR count of ours that disagreed
 * with Play Console would be argued with rather than acted on.
 *
 * Read once at start, for what happened since the last time we looked.
 * The high-water mark is a timestamp in the same SharedPreferences the
 * crash handler uses — a record delivered twice would open a second
 * issue for one freeze.
 */
object SentoriExitInfo {
    private const val PREFS = "sentori"
    private const val SEEN_KEY = "exitInfoSeenAt"

    /** More than a launch's worth of history is not actionable. */
    private const val MAX_RECORDS = 10

    // One entry per process lifetime. A PID can be reused while Android still
    // retains an older exit, so use the launch time as part of the key.
    private val launchTime = System.currentTimeMillis()
    private fun history(context: Context, process: String) =
        context.getSharedPreferences("sentori-exits-" + process, Context.MODE_PRIVATE)

    internal fun saveConfig(context: Context, metadata: Map<String, String>) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        try {
            val prefs = history(context, android.app.Application.getProcessName())
            val key = "$launchTime/${android.os.Process.myPid()}"
            val edit = prefs.edit().putString(key, org.json.JSONObject(metadata).toString())
            // Keep the current launch and as many prior launches as collect can read.
            prefs.all.keys.filter { it != key }.sortedDescending().drop(MAX_RECORDS).forEach { edit.remove(it) }
            edit.commit()
        } catch (_: Exception) {
            // Storage failure must not prevent the live configuration switch.
        }
    }

    internal fun metadataAtExit(context: Context, process: String, pid: Int, timestamp: Long): Map<String, String> {
        val prefs = history(context, process)
        val key = prefs.all.keys.filter {
            it.substringAfter('/') == pid.toString() &&
                (it.substringBefore('/').toLongOrNull() ?: Long.MAX_VALUE) <= timestamp
        }.maxOrNull() ?: return emptyMap()
        val json = org.json.JSONObject(prefs.getString(key, null) ?: return emptyMap())
        return buildMap {
            put("release", json.getString("release"))
            put("environment", json.getString("environment"))
            if (json.has("group")) put("group", json.getString("group"))
            if (json.has(SentoriConfig.ROUTE_KEY)) put(SentoriConfig.ROUTE_KEY, json.getString(SentoriConfig.ROUTE_KEY))
        }
    }

    /**
     * What we report on. A death by ANR or by a native signal is
     * something the app can be fixed for; `REASON_USER_REQUESTED` (a
     * swipe away) and `REASON_EXIT_SELF` are the app working.
     *
     * A JVM crash is deliberately absent: [SentoriCrashHandler] has
     * already written that one with a real stack, and this would be
     * the same death reported twice with less in it.
     */
    private val REPORTED =
        setOf(ApplicationExitInfo.REASON_ANR, ApplicationExitInfo.REASON_SIGNALED, ApplicationExitInfo.REASON_CRASH_NATIVE)

    /**
     * Report anything new, and remember how far we read.
     *
     * Silent on every failure. A monitoring SDK that throws out of
     * `start()` has taken the host down for the thing that was meant
     * to tell them it fell over.
     */
    fun collect(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        try {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val seenAt = prefs.getLong(SEEN_KEY, 0L)
            val am =
                context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return
            val records =
                am.getHistoricalProcessExitReasons(context.packageName, 0, MAX_RECORDS)
            var newest = seenAt
            for (record in records) {
                if (record.timestamp > newest) newest = record.timestamp
                if (!isNew(record.timestamp, record.reason, seenAt)) continue
                val evidence = readTrace(record)
                val metadata = metadataAtExit(context, record.processName, record.pid, record.timestamp)
                SentoriTransport.enqueue(
                    wireEvent(
                        occurredAtMillis = record.timestamp,
                        reason = record.reason,
                        description = evidence.title ?: record.description,
                        trace = evidence.frames,
                        group = metadata["group"],
                        exitDetails = buildMap {
                            put("processName", record.processName)
                            put("pid", record.pid)
                            put("importance", record.importance)
                            put("status", record.status)
                            put("pssKiB", record.pss)
                            put("rssKiB", record.rss)
                            putAll(evidence.details)
                            evidence.missing?.let { put("missingStackReason", it) }
                        },
                    ) + mapOf(SentoriConfig.ROUTE_KEY to SentoriConfig.destination(null)?.routeId) + (metadata - "group")
                )
            }
            if (newest > seenAt) prefs.edit().putLong(SEEN_KEY, newest).apply()
        } catch (_: Throwable) {
            // Including the SecurityException a host that restricts
            // the ActivityManager would throw.
        }
    }

    /** Separated from the system call so it can be tested. */
    fun isNew(timestamp: Long, reason: Int, seenAt: Long): Boolean =
        timestamp > seenAt && reason in REPORTED

    /**
     * The event the server stores. `kind` is `error` because there
     * are five kinds and no sixth — an ANR is an error the app could
     * not report itself, and what it was is in the type.
     */
    @JvmOverloads
    fun wireEvent(
        occurredAtMillis: Long,
        reason: Int,
        description: String?,
        trace: List<Map<String, Any?>>,
        exitDetails: Map<String, Any?> = emptyMap(),
    ): Map<String, Any?> = wireEvent(occurredAtMillis, reason, description, trace, exitDetails, null)

    private fun wireEvent(
        occurredAtMillis: Long,
        reason: Int,
        description: String?,
        trace: List<Map<String, Any?>>,
        exitDetails: Map<String, Any?>,
        group: String?,
    ): Map<String, Any?> {
        val config = SentoriConfig.current
        val payload =
            mutableMapOf<String, Any?>(
                "error" to
                    mapOf(
                        "type" to typeName(reason),
                        "message" to (description ?: typeName(reason)),
                        "stack" to trace,
                    ),
                // Same flag the pending-crash path sets: this arrived
                // from the grave, not from an app that noticed.
                "nativeCrash" to true,
                // Where the number came from, so a disagreement with
                // Play Console is answerable rather than argued about.
                "exitInfo" to (exitDetails + mapOf("source" to "ApplicationExitInfo", "reason" to reason)),
                "device" to SentoriDevice.snapshot(),
            )
        group?.let { payload["context"] = mapOf("group" to it) }
        return mapOf(
            "id" to Sentori.newEventId(),
            "kind" to "error",
            "occurredAt" to Sentori.iso8601(java.util.Date(occurredAtMillis)),
            "platform" to "android",
            "release" to (config?.release ?: ""),
            "environment" to (config?.environment ?: ""),
            "payload" to payload,
        )
    }

    // These are compile-time constants, so they are the platform's
    // real values even on the stub `android.jar` the unit tests link
    // against. Only the call into ActivityManager needs a version
    // guard; gating the decision on `SDK_INT` as well made every one
    // of these tests pass by never deciding anything.
    private fun typeName(reason: Int): String =
        if (reason == ApplicationExitInfo.REASON_ANR) {
            "ApplicationNotResponding"
        } else if (reason == ApplicationExitInfo.REASON_CRASH_NATIVE) {
            "NativeCrash"
        } else {
            "ProcessSignalled"
        }

    private fun readTrace(record: ApplicationExitInfo): SentoriTombstone.Trace =
        traceFor(record.reason, Build.VERSION.SDK_INT) { record.traceInputStream }

    internal fun traceFor(reason: Int, sdk: Int, open: () -> InputStream?): SentoriTombstone.Trace {
        val native = reason == ApplicationExitInfo.REASON_CRASH_NATIVE
        // A trace returned for another exit reason may be from an earlier recovered ANR.
        if (!native && reason != ApplicationExitInfo.REASON_ANR) {
            return SentoriTombstone.Trace(missing = "no_exit_stack_for_reason")
        }
        if (native && sdk < 31) return SentoriTombstone.Trace(missing = "requires_api_31")
        return try {
            open()?.use {
                if (native) SentoriTombstone.parse(it) else {
                    val frames = parseTrace(it)
                    SentoriTombstone.Trace(frames, missing = if (frames.isEmpty()) "no_main_thread_frames" else null)
                }
            } ?: SentoriTombstone.Trace(missing = "trace_unavailable")
        } catch (_: java.io.IOException) {
            SentoriTombstone.Trace(missing = "trace_read_failed")
        } catch (_: SecurityException) {
            SentoriTombstone.Trace(missing = "trace_access_denied")
        } catch (_: RuntimeException) {
            SentoriTombstone.Trace(missing = "trace_parse_failed")
        }
    }

    /**
     * The system's ANR trace, cut down to the main thread's frames.
     *
     * The dump holds every thread and runs to hundreds of kilobytes;
     * what opens the case is where the main thread was stuck. Frames
     * look like:
     *
     *     at com.example.Cart.total(Cart.java:48)
     *     at android.os.Looper.loop(Looper.java:223)
     */
    fun parseTrace(stream: InputStream): List<Map<String, Any?>> {
        val frames = mutableListOf<Map<String, Any?>>()
        var inMain = false
        var done = false
        stream.bufferedReader().forEachLine { line ->
            if (done) return@forEachLine
            val text = line.trim()
            if (text.startsWith("\"")) {
                // The next thread's header ends main's section. Only
                // skipping the header, and leaving the flag set, kept
                // reading the next thread's frames as if they were
                // main's — a stack that looks right and is not.
                if (inMain) {
                    done = true
                } else {
                    inMain = text.startsWith("\"main\"")
                }
                return@forEachLine
            }
            if (!inMain || !text.startsWith("at ")) return@forEachLine
            if (frames.size >= MAX_FRAMES) return@forEachLine
            frames += frame(text.removePrefix("at ").trim())
        }
        return frames
    }

    private const val MAX_FRAMES = 60

    private fun frame(text: String): Map<String, Any?> {
        val open = text.lastIndexOf('(')
        val close = text.lastIndexOf(')')
        if (open < 0 || close < open) {
            return mapOf("function" to text, "file" to "", "line" to 0, "inApp" to isInApp(text))
        }
        val method = text.substring(0, open)
        val location = text.substring(open + 1, close)
        val colon = location.lastIndexOf(':')
        val file = if (colon > 0) location.substring(0, colon) else location
        val line = if (colon > 0) location.substring(colon + 1).toIntOrNull() ?: 0 else 0
        return mapOf(
            "function" to method,
            "file" to file,
            "line" to line,
            "inApp" to isInApp(method),
        )
    }

    private fun isInApp(qualified: String): Boolean {
        val system =
            listOf(
                "android.", "androidx.", "java.", "javax.", "kotlin.", "kotlinx.",
                "com.android.", "dalvik.", "sun.", "libcore.",
            )
        return system.none { qualified.startsWith(it) }
    }
}
