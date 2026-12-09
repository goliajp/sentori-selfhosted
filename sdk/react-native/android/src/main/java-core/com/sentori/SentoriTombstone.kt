// GENERATED MIRROR — do not edit.
// Source of truth: sdk/native/android/src/main/java/com/sentori/SentoriTombstone.kt
// Run `node scripts/sync-native-core.mjs` after editing it.
package com.sentori

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets

/** Reads only diagnostic fields from debuggerd/proto/tombstone.proto. Memory dumps,
 * registers, log buffers and other threads' stacks never enter the event. */
internal object SentoriTombstone {
    data class Trace(
        val frames: List<Map<String, Any?>> = emptyList(),
        val details: Map<String, Any?> = emptyMap(),
        val missing: String? = null,
        val title: String? = null,
    )

    private const val MAX_BYTES = 8 * 1024 * 1024

    fun parse(input: InputStream): Trace {
        val out = ByteArrayOutputStream()
        val chunk = ByteArray(8192)
        while (true) {
            val n = input.read(chunk)
            if (n < 0) break
            if (out.size() + n > MAX_BYTES) return Trace(missing = "trace_too_large")
            out.write(chunk, 0, n)
        }
        val root = ByteBuffer.wrap(out.toByteArray())
        var tid: Long? = null
        val details = mutableMapOf<String, Any?>()
        val causes = mutableListOf<String>()
        var signal: String? = null
        fields(root.duplicate()) { tag, number, bytes ->
            when (tag) {
                48 -> tid = number
                82 -> {
                    val info = mutableMapOf<String, Any?>("code" to 0)
                    var fault = 0L
                    var hasFault = false
                    fields(bytes!!) { key, v, b ->
                        when (key) {
                            8 -> info["number"] = v.toInt()
                            18 -> { signal = text(b); info["name"] = signal }
                            24 -> info["code"] = v.toInt()
                            34 -> info["codeName"] = text(b)
                            64 -> hasFault = v != 0L
                            72 -> fault = v
                        }
                    }
                    if (hasFault) info["faultAddress"] = hex(fault)
                    details["signal"] = info
                }
                114 -> details["abortMessage"] = text(bytes)
                122 -> if (causes.size < 8) fields(bytes!!) { key, _, b -> if (key == 10) causes.add(text(b)) }
            }
        }
        require(tid != null && details.containsKey("signal"))
        if (causes.isNotEmpty()) details["causes"] = causes
        details["threadId"] = tid
        val frames = mutableListOf<Map<String, Any?>>()
        fields(root) { tag, _, entry ->
            if (tag == 130) {
                var id = 0L
                var thread: ByteBuffer? = null
                fields(entry!!) { key, value, b ->
                    if (key == 8) id = value
                    if (key == 18) thread = b
                }
                if (id == tid) thread?.let {
                    fields(it) { key, _, b ->
                        if (key == 18) details["threadName"] = text(b)
                        if (key == 34 && frames.size < 60) frames.add(frame(b!!))
                    }
                }
            }
        }
        val top = frames.firstOrNull { it["inApp"] == true } ?: frames.firstOrNull()
        val title = listOfNotNull(signal, top?.get("function") as? String).joinToString(" in ")
        return Trace(frames, details, if (frames.isEmpty()) "no_crashing_thread_frames" else null,
            title.ifEmpty { null })
    }

    private fun frame(bytes: ByteBuffer): Map<String, Any?> {
        var pc = 0L
        var function = ""
        var file = ""
        val result = mutableMapOf<String, Any?>()
        fields(bytes) { key, value, b ->
            when (key) {
                8 -> pc = value
                34 -> function = text(b)
                40 -> result["functionOffset"] = hex(value)
                50 -> file = text(b)
                56 -> result["fileMapOffset"] = hex(value)
                66 -> result["buildId"] = text(b)
            }
        }
        val library = file.substringAfterLast('!').substringAfterLast('/')
        result["fileName"] = file
        result["file"] = library
        result["relPc"] = hex(pc)
        result["function"] = library + "!" + function.ifEmpty { hex(pc) }
        result["inApp"] = file.startsWith("/data/app/") || file.contains(".apk!")
        return result
    }

    private fun hex(value: Long) = "0x" + java.lang.Long.toHexString(value)

    private fun text(bytes: ByteBuffer?): String {
        val view = requireNotNull(bytes).duplicate()
        view.limit(minOf(view.limit(), 4096))
        return StandardCharsets.UTF_8.decode(view).toString()
    }

    // Length-delimited fields are views into the bounded input, including skipped fields.
    private inline fun fields(buffer: ByteBuffer, consume: (Int, Long, ByteBuffer?) -> Unit) {
        while (buffer.hasRemaining()) {
            val raw = varint(buffer)
            require(raw in 8..0xffffffffL)
            val tag = raw.toInt()
            when (tag and 7) {
                0 -> consume(tag, varint(buffer), null)
                1 -> buffer.position(buffer.position() + 8)
                2 -> {
                    val size = varint(buffer)
                    require(size in 0..buffer.remaining().toLong())
                    val view = buffer.slice()
                    view.limit(size.toInt())
                    buffer.position(buffer.position() + size.toInt())
                    consume(tag, 0L, view)
                }
                5 -> buffer.position(buffer.position() + 4)
                else -> throw IllegalArgumentException("unsupported protobuf wire type")
            }
        }
    }

    private fun varint(buffer: ByteBuffer): Long {
        var value = 0L
        for (shift in 0..63 step 7) {
            val b = buffer.get().toInt() and 255
            require(shift < 63 || b <= 1)
            value = value or ((b and 127).toLong() shl shift)
            if (b < 128) return value
        }
        throw IllegalArgumentException("unterminated protobuf varint")
    }
}
