// GENERATED MIRROR — do not edit.
// Source of truth: sdk/native/android/src/main/java/com/sentori/SentoriTransport.kt
// Run `node scripts/sync-native-core.mjs` after editing it.
package com.sentori

import android.content.Context
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/** Batches by destination on a serial worker. Capture never waits for network or disk. */
object SentoriTransport {

    private const val FLUSH_INTERVAL_MS = 5_000L
    private const val BATCH_SIZE = 10
    private const val MAX_RETRY = 3
    private const val MAX_PERSISTED = 1000

    private const val MAX_QUEUED = 500

    private val lock = Any()

    // Attachment uploads wait for acceptance of their own parent event IDs.
    private val afterDelivery = mutableListOf<Pair<Set<String>, () -> Unit>>()

    /**
     * Run [block] once the server has accepted every event in [ids].
     * If the server refuses them outright the block is discarded — they
     * are not there to attach to. A batch that merely spilled keeps its
     * waiters, since the drain retries it under the same ids.
     */
    internal fun afterDelivery(ids: Set<String>, block: () -> Unit) {
        if (ids.isEmpty()) return
        synchronized(lock) { afterDelivery.add(ids to block) }
    }

    private fun settle(events: List<Map<String, Any?>>, accepted: Boolean) {
        val ids = events.mapNotNull { it["id"] as? String }.toSet()
        if (ids.isEmpty()) return
        val ready = mutableListOf<() -> Unit>()
        synchronized(lock) {
            val kept = mutableListOf<Pair<Set<String>, () -> Unit>>()
            for ((waiting, block) in afterDelivery) {
                if (waiting.none { id -> id in ids }) {
                    kept.add(waiting to block)
                    continue
                }
                if (!accepted) continue // refused: drop the waiter
                // Subtract what landed rather than asking whether this
                // one batch carried everything. A waiter on two events
                // whose events go out in two batches is otherwise never
                // due — it is a subset of neither.
                val left = waiting - ids
                if (left.isEmpty()) ready.add(block) else kept.add(left to block)
            }
            afterDelivery.clear()
            afterDelivery.addAll(kept)
        }
        ready.forEach { it() }
    }
    private val queue = ArrayDeque<Map<String, Any?>>()
    private val assertStats = mutableMapOf<String, MutableMap<String, Any?>>()
    private var started = false
    private var dropped = 0
    private var delivered = 0
    private var pending: ScheduledFuture<*>? = null

    /** Where the spill lives. Set by [start]; null keeps it in memory only. */
    private var spillDir: File? = null

    private val worker: ScheduledExecutorService =
        Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "sentori-transport").apply { isDaemon = true }
        }

    /** One-time startup I/O belongs to the same bounded transport worker. */
    internal fun background(block: () -> Unit) {
        worker.execute { try { block() } catch (_: Throwable) { /* silent SDK failure */ } }
    }

    internal fun startFromContext(context: Context?) {
        synchronized(lock) { started = true }
        background {
            val directory = context?.let { File(it.filesDir, "sentori") }
            synchronized(lock) { spillDir = directory }
            drainPersisted()
        }
    }

    /** O(1) on the calling thread: append, maybe schedule. */
    @JvmStatic
    fun enqueue(event: Map<String, Any?>) {
        val due: Boolean
        synchronized(lock) {
            val route = SentoriConfig.current?.routeId
            queue.addLast(if (route == null || SentoriConfig.ROUTE_KEY in event) event else event + (SentoriConfig.ROUTE_KEY to route))
            while (queue.size > MAX_QUEUED) {
                queue.removeFirst()
                dropped += 1
            }
            due = queue.size >= BATCH_SIZE
        }
        if (due) worker.execute { flush() } else scheduleFlush(FLUSH_INTERVAL_MS)
    }

    /**
     * Assert outcomes aggregate rather than becoming events, and ride
     * whatever batch goes out next — the liveness ledger without a
     * heartbeat flood.
     */
    @JvmStatic
    fun countAssert(name: String, ok: Boolean, release: String) {
        val idle: Boolean
        synchronized(lock) {
            val route = SentoriConfig.current?.routeId
            val key = "$route$name$release"
            val stat =
                assertStats.getOrPut(key) {
                    mutableMapOf(
                        "name" to name,
                        "release" to release,
                        "passDelta" to 0,
                        "failDelta" to 0,
                    )
                }
            val field = if (ok) "passDelta" else "failDelta"
            stat[SentoriConfig.ROUTE_KEY] = route
            stat[field] = (stat[field] as Int) + 1
            idle = queue.isEmpty()
        }
        if (idle) scheduleFlush(FLUSH_INTERVAL_MS * 6)
    }

    @JvmStatic
    @JvmOverloads
    fun start(spill: File? = null) {
        synchronized(lock) {
            started = true
            spillDir = spill
        }
        worker.execute { drainPersisted() }
    }

    @JvmStatic
    fun flush() {
        // Before touching the queue, not after: draining first and
        // checking second destroys anything enqueued before init.
        val config = SentoriConfig.current ?: return

        val events: List<Map<String, Any?>>
        val stats: List<Map<String, Any?>>
        val lost: Int
        synchronized(lock) {
            if (!started || (queue.isEmpty() && assertStats.isEmpty())) return
            events = queue.toList()
            stats = assertStats.values.map { it.toMap() }
            lost = dropped
            queue.clear()
            assertStats.clear()
            dropped = 0
            pending?.cancel(false)
            pending = null
        }

        worker.execute {
            val route = { row: Map<String, Any?> -> row[SentoriConfig.ROUTE_KEY] as? String ?: config.routeId }
            val groups = events.groupBy(route)
            val counters = stats.groupBy(route)
            for (id in groups.keys + counters.keys) {
                val resolved = groups[id].orEmpty().map { Sentori.prepareEvent(it) }
                val destination = SentoriConfig.destination(id)
                if (destination == null) {
                    persist(resolved.filterNot { "_sentoriCrashFile" in it })
                    continue
                }
                if (!deliver(resolved, destination, counters[id].orEmpty(), if (id == config.routeId) lost else 0)) {
                    persist(resolved.filterNot { "_sentoriCrashFile" in it })
                }
            }
        }
    }

    private fun deliver(
        events: List<Map<String, Any?>>, destination: SentoriConfig,
        stats: List<Map<String, Any?>> = emptyList(), lost: Int = 0,
    ): Boolean {
        val envelope = mutableMapOf<String, Any?>("events" to events.map(::wireEvent))
        if (stats.isNotEmpty()) envelope["assertStats"] = stats.map(::wireEvent)
        destination.backendHealthUrl?.let { envelope["backendHealthUrl"] = it }
        if (lost > 0) envelope["droppedEvents"] = lost
        when (sendWithRetry(envelope, destination)) {
            Outcome.DELIVERED -> {
                synchronized(lock) { delivered += events.size }
                settle(events, accepted = true)
            }
            Outcome.DROPPED -> settle(events, accepted = false)
            else -> return false
        }
        return true
    }

    // ── the network ───────────────────────────────────────────────

    private enum class Outcome {
        DELIVERED,
        DROPPED,
        RETRY_AFTER,
        FAILED,
    }

    private var lastRetryAfterMs = 5_000L

    /**
     * Returns the terminal outcome rather than a bool. "Stop trying"
     * would conflate a 2xx with a 4xx — not worth retrying is not the
     * same as delivered, and a counter built on the bool counts a
     * rejected batch as a success.
     */
    private fun sendWithRetry(envelope: Map<String, Any?>, config: SentoriConfig): Outcome {
        var delay = 1_000L
        repeat(MAX_RETRY) { attempt ->
            when (val outcome = sendOnce(envelope, config)) {
                Outcome.DELIVERED,
                Outcome.DROPPED -> return outcome
                Outcome.RETRY_AFTER -> {
                    if (attempt == MAX_RETRY - 1) return outcome
                    sleep(lastRetryAfterMs)
                }
                Outcome.FAILED -> {
                    if (attempt == MAX_RETRY - 1) return outcome
                    sleep(delay)
                    delay *= 2
                }
            }
        }
        return Outcome.FAILED
    }

    // Force a terminal network outcome for deterministic spill tests.
    internal var forcedOutcomeForTests: Int? = null

    private fun sendOnce(envelope: Map<String, Any?>, config: SentoriConfig): Outcome {
        forcedOutcomeForTests?.let {
            return when (it) {
                0 -> Outcome.DELIVERED
                1 -> Outcome.DROPPED
                else -> Outcome.FAILED
            }
        }
        val body =
            try {
                toJson(envelope).toString()
            } catch (_: Throwable) {
                // Unencodable content is our problem, not the host's,
                // and it will not become encodable on a retry.
                return Outcome.DROPPED
            }

        var conn: HttpURLConnection? = null
        return try {
            conn = URL("${config.ingestUrl}/v1/events:batch").openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("Authorization", "Bearer ${config.token}")
            conn.setRequestProperty("Sentori-Sdk", "kotlin/${SentoriVersion.CURRENT}")
            conn.connectTimeout = 15_000
            conn.readTimeout = 15_000
            conn.doOutput = true
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }

            when (val code = conn.responseCode) {
                in 200..299 -> {
                    // A batch answers 200 with one outcome per event, and
                    // a refused event carries its error there rather than
                    // in the status. Reading only the status is how an
                    // event the server refused counted as delivered — it
                    // matters where the two halves drift, a self-hosted
                    // server older than the SDK talking to it.
                    val text = conn.inputStream?.bufferedReader()?.readText().orEmpty()
                    countDropped(refusedCount(text))
                    Outcome.DELIVERED
                }
                429 -> {
                    lastRetryAfterMs =
                        try {
                            val text = conn.errorStream?.bufferedReader()?.readText().orEmpty()
                            JSONObject(text).optLong("retryAfterMs", 5_000L)
                        } catch (_: Throwable) {
                            5_000L
                        }
                    Outcome.RETRY_AFTER
                }
                in 500..599 -> Outcome.FAILED
                else -> {
                    // 4xx other than 429: our request is wrong and
                    // will be wrong again. Per-item outcomes are the
                    // server's business.
                    if (code >= 400) Outcome.DROPPED else Outcome.FAILED
                }
            }
        } catch (_: Throwable) {
            Outcome.FAILED
        } finally {
            conn?.disconnect()
        }
    }

    private fun sleep(ms: Long) {
        try {
            TimeUnit.MILLISECONDS.sleep(ms)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }

    // ── json ──────────────────────────────────────────────────────

    /**
     * Hand-rolled rather than a serialization library, for the same
     * reason as `HttpURLConnection`: `org.json` is in the platform, so
     * it costs the host nothing.
     */
    internal fun toJson(value: Any?): Any {
        return when (value) {
            null -> JSONObject.NULL
            is Map<*, *> -> {
                val o = JSONObject()
                for ((k, v) in value) o.put(k.toString(), toJson(v))
                o
            }
            is List<*> -> {
                val a = JSONArray()
                for (v in value) a.put(toJson(v))
                a
            }
            is Number, is Boolean, is String -> value
            else -> value.toString()
        }
    }

    // ── the offline queue ─────────────────────────────────────────

    private fun spillFile(): File? {
        val dir = synchronized(lock) { spillDir } ?: return null
        if (!dir.exists()) dir.mkdirs()
        return File(dir, "pending-events.json")
    }

    // Disk exhaustion is reported as loss on the next successful batch.
    private fun persist(events: List<Map<String, Any?>>) {
        if (events.isEmpty()) return
        val file = spillFile() ?: return countDropped(events.size)
        try {
            val all = readPersisted().toMutableList()
            all.addAll(events)
            // Newest wins: the file has to stop growing on a device
            // that is offline for a week. What goes counts, the same as
            // the in-memory cap.
            var trimmed = 0
            while (all.size > MAX_PERSISTED) {
                all.removeAt(0)
                trimmed += 1
            }
            writeSpill(file, all)
            countDropped(trimmed)
        } catch (_: Throwable) {
            countDropped(events.size)
        }
    }

    /** Count a loss so the next envelope carries it as `droppedEvents`. */
    /**
     * How many events in a 200 the server refused. Parsing failure reads
     * as zero on purpose: a 2xx we cannot read says nothing about the
     * items, and guessing a number is worse than the gap.
     */
    internal fun refusedCount(body: String): Int =
        try {
            val arr = JSONObject(body).optJSONArray("outcomes")
            var n = 0
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    if (arr.optJSONObject(i)?.has("error") == true) n += 1
                }
            }
            n
        } catch (_: Throwable) {
            0
        }

    private fun countDropped(n: Int) {
        if (n <= 0) return
        synchronized(lock) { dropped += n }
    }

    private fun writeSpill(file: File, rows: List<Map<String, Any?>>) {
        val staging = File(file.parentFile, file.name + ".tmp")
        staging.writeText(toJson(rows).toString())
        check(staging.renameTo(file))
    }

    private fun readPersisted(): List<Map<String, Any?>> {
        val file = spillFile() ?: return emptyList()
        if (!file.exists()) return emptyList()
        return try {
            val arr = JSONArray(file.readText())
            (0 until arr.length()).map { arr.getJSONObject(it).toMap() }
        } catch (_: Throwable) {
            emptyList()
        }
    }

    // Keep routed records on disk until the worker receives a terminal response.
    private fun drainPersisted() {
        val pendingEvents = readPersisted()
        if (pendingEvents.isEmpty()) return
        if (SentoriConfig.hasDestinationCatalog) {
            val remaining = mutableListOf<Map<String, Any?>>()
            for ((route, rows) in pendingEvents.groupBy { it[SentoriConfig.ROUTE_KEY] as? String }) {
                val destination = SentoriConfig.destination(route)
                if (destination == null) {
                    remaining.addAll(rows)
                    continue
                }
                for (batch in rows.chunked(BATCH_SIZE)) {
                    if (!deliver(batch, destination)) remaining.addAll(batch)
                }
            }
            spillFile()?.let { file ->
                if (remaining.isEmpty()) file.delete() else runCatching { writeSpill(file, remaining) }
            }
            return
        }
        spillFile()?.delete()
        pendingEvents.forEach {
            enqueue(if (SentoriConfig.ROUTE_KEY in it) it else it + (SentoriConfig.ROUTE_KEY to SentoriConfig.destination(null)?.routeId))
        }
        flush()
    }

    // ── timer ─────────────────────────────────────────────────────

    private fun scheduleFlush(afterMs: Long) {
        synchronized(lock) {
            if (pending != null) return
            pending =
                worker.schedule(
                    {
                        synchronized(lock) { pending = null }
                        flush()
                    },
                    afterMs,
                    TimeUnit.MILLISECONDS,
                )
        }
    }

    // ── test seams ────────────────────────────────────────────────

    internal fun resetForTests() {
        synchronized(lock) {
            spillFile()?.delete()
            queue.clear()
            assertStats.clear()
            dropped = 0
            delivered = 0
            afterDelivery.clear()
            forcedOutcomeForTests = null
            started = false
            pending?.cancel(false)
            pending = null
            spillDir = null
        }
    }

    private fun wireEvent(row: Map<String, Any?>) = row - SentoriConfig.ROUTE_KEY - "_sentoriCrashFile"

    internal fun peekQueue(): List<Map<String, Any?>> = synchronized(lock) { queue.toList() }.map { wireEvent(Sentori.prepareEvent(it)) }

    internal fun peekAssertStats(): List<Map<String, Any?>> =
        synchronized(lock) { assertStats.values.map { it.toMap() } }

    internal fun peekPersisted(): List<Map<String, Any?>> = readPersisted()

    internal fun peekDelivered(): Int = synchronized(lock) { delivered }

    internal fun peekDropped(): Int = synchronized(lock) { dropped }

    internal fun peekWaiting(): Int = synchronized(lock) { afterDelivery.size }
}
