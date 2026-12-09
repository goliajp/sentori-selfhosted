// GENERATED MIRROR — do not edit.
// Source of truth: sdk/native/android/src/main/java/com/sentori/SentoriPendingCrash.kt
// Run `node scripts/sync-native-core.mjs` after editing it.
package com.sentori

import org.json.JSONArray
import org.json.JSONObject

/**
 * The crash that killed the app, sent on the next launch.
 *
 * [SentoriCrashHandler] writes one JSON file per crash from inside an
 * uncaught-exception handler, where almost nothing is safe to do — so
 * it writes a flat, older shape and gets out. Something has to read
 * those files, convert them to the wire format and enqueue them, and
 * until now nothing in this package did: the crash handler filled a
 * directory nobody emptied.
 *
 * React Native has had the missing half since the beginning, in
 * `sdk/react-native/src/native-pending.ts`. This is the same
 * conversion as that and as the Swift one, so a crash arrives
 * identical whichever SDK sent it — the dashboard cannot tell and
 * should not have to.
 *
 * Keep routed crash files until the event and its remaining attachments are accepted.
 */
internal object SentoriPendingCrash {

    /** Drain, convert, enqueue. Called once by [Sentori.start]. */
    fun ship() {
        val files = SentoriCrashHandler.pendingDir()?.listFiles { f -> f.extension == "json" }.orEmpty()
        if (files.isEmpty()) return
        for (file in files) {
            val raw = runCatching { JSONObject(file.readText()) }.getOrNull() ?: continue
            val destination = SentoriConfig.destination(raw.opt(SentoriConfig.ROUTE_KEY) as? String) ?: continue
            val durable = SentoriConfig.hasDestinationCatalog || raw.has("_sentoriEventAccepted")
            enqueue(raw, destination, if (durable) file else null)
            if (!durable) file.delete()
        }
        SentoriTransport.flush()
    }

    private fun enqueue(raw: JSONObject, destination: SentoriConfig, file: java.io.File?) {
        val wire = toWire(raw).toMutableMap()
        wire[SentoriConfig.ROUTE_KEY] = destination.routeId
        val attachments = raw.optJSONArray("_pendingAttachments") ?: JSONArray()
        val blobs = (0 until attachments.length()).mapNotNull { attachments.optJSONObject(it) }
            .filter { it.optString("kind") in SentoriAttachment.KNOWN && it.has("base64") }
        val id = wire["id"] as String
        if (file != null) wire["_sentoriCrashFile"] = true
        val upload = {
            for (blob in blobs) {
                val kind = blob.getString("kind")
                SentoriAttachment.upload(
                    eventId = id, kind = kind, base64 = blob.getString("base64"),
                    mediaType = blob.optString("mediaType", "application/octet-stream"),
                    source = blob.optString("source", "android"), destination = destination,
                ) { ok ->
                    if (ok && file != null) SentoriTransport.background { acknowledge(kind, file) }
                }
            }
        }
        if (raw.optBoolean("_sentoriEventAccepted")) {
            upload()
            return
        }
        if (file != null || blobs.isNotEmpty()) {
            SentoriTransport.afterDelivery(setOf(id)) {
                if (file != null) {
                    if (blobs.isEmpty()) {
                        file.delete()
                        return@afterDelivery
                    }
                    raw.put("_sentoriEventAccepted", true).put(SentoriConfig.ROUTE_KEY, destination.routeId)
                    save(raw, file)
                }
                upload()
            }
        }
        SentoriTransport.enqueue(wire)
    }

    private fun save(raw: JSONObject, file: java.io.File) {
        runCatching {
            val staging = java.io.File(file.parentFile, file.name + ".tmp")
            staging.writeText(raw.toString())
            check(staging.renameTo(file))
        }
    }

    private fun acknowledge(kind: String, file: java.io.File) {
        val raw = JSONObject(file.readText())
        val blobs = raw.getJSONArray("_pendingAttachments")
        val remaining = JSONArray()
        for (i in 0 until blobs.length()) {
            val blob = blobs.getJSONObject(i)
            if (blob.optString("kind") != kind) remaining.put(blob)
        }
        if (remaining.length() == 0) file.delete() else save(raw.put("_pendingAttachments", remaining), file)
    }

    /**
     * The flat on-disk shape into the nested wire one. Mirrors
     * `toWire` in `native-pending.ts` and `SentoriPendingCrash.swift`
     * field for field.
     */
    fun toWire(raw: JSONObject): Map<String, Any?> {
        val rawError = raw.optJSONObject("error") ?: JSONObject()
        val rawStack = rawError.optJSONArray("stack") ?: JSONArray()
        val frames =
            (0 until rawStack.length()).mapNotNull { i ->
                val f = rawStack.optJSONObject(i) ?: return@mapNotNull null
                buildMap<String, Any?> {
                    f.optString("file", "").takeIf { it.isNotEmpty() }?.let { put("file", it) }
                    f.optString("function", "").takeIf { it.isNotEmpty() }
                        ?.let { put("function", it) }
                    if (f.has("line")) put("line", f.optInt("line"))
                    if (f.has("inApp")) put("inApp", f.optBoolean("inApp"))
                    // The fields the server symbolicates from. This
                    // mapping listed four and dropped these, so a
                    // native frame arrived with nothing to match a
                    // mapping file against.
                    if (f.has("addr")) put("addr", f.optLong("addr"))
                    if (f.has("imageBase")) put("imageBase", f.optLong("imageBase"))
                    f.optString("imageUuid", "").takeIf { it.isNotEmpty() }
                        ?.let { put("imageUuid", it) }
                }
            }

        val payload =
            mutableMapOf<String, Any?>(
                "error" to
                    mapOf(
                        // A crash with no type is still a crash. The
                        // default names what it is rather than leaving
                        // the issue title empty.
                        "type" to
                            rawError.optString("type", "").ifEmpty { "NativeCrash" },
                        "message" to rawError.optString("message", ""),
                        "stack" to frames,
                        "cause" to rawError.optJSONObject("cause")?.toMap(),
                    ),
                // Tells the dashboard this arrived from the grave
                // rather than from a caught error — the difference
                // between "the app died" and "the app noticed".
                "nativeCrash" to true,
            )
        raw.optJSONObject("device")?.let { payload["device"] = it.toMap() }
        raw.optJSONObject("app")?.let { payload["app"] = it.toMap() }
        raw.optJSONObject("context")?.let { payload["context"] = it.toMap() }

        return mapOf(
            "id" to raw.optString("id", "").ifEmpty { Sentori.newEventId() },
            "kind" to "error",
            // The file says `timestamp`; the wire says `occurredAt`.
            // Keeping the crash's own time matters — it is the moment
            // the app died, not the moment the next launch noticed.
            "occurredAt" to
                raw.optString("timestamp", "").ifEmpty {
                    Sentori.iso8601(java.util.Date())
                },
            "platform" to if (raw.optString("platform") == "ios") "ios" else "android",
            "release" to raw.optString("release", ""),
            "environment" to raw.optString("environment", ""),
            "payload" to payload,
        )
    }

}
