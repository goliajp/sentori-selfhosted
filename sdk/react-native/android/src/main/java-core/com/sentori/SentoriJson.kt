// GENERATED MIRROR — do not edit.
// Source of truth: sdk/native/android/src/main/java/com/sentori/SentoriJson.kt
// Run `node scripts/sync-native-core.mjs` after editing it.
package com.sentori

import org.json.JSONArray
import org.json.JSONObject

internal fun JSONObject.toMap(): Map<String, Any?> =
    keys().asSequence().associateWith { k -> jsonValue(get(k)) }

private fun jsonValue(value: Any?): Any? =
    when (value) {
        is JSONObject -> value.toMap()
        is JSONArray -> (0 until value.length()).map { jsonValue(value.get(it)) }
        JSONObject.NULL -> null
        else -> value
    }
