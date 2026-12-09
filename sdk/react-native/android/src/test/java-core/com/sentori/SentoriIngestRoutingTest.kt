// GENERATED MIRROR — do not edit.
// Source of truth: sdk/native/android/src/test/java/com/sentori/SentoriIngestRoutingTest.kt
// Run `node scripts/sync-native-core.mjs` after editing it.
package com.sentori

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class SentoriIngestRoutingTest {
    @Test fun retryAndCrashKeepOriginalDestination() {
        val fixture = File("../fixtures/routing-test.json")
        assumeTrue("run scripts/test-native-routing.py", fixture.isFile)
        val urls = JSONObject(fixture.readText())
        fun config(site: String) = SentoriConfig("routing-test-$site", urls.getString(site), "487", site, group = "group-$site")
        val a = config("a")
        val b = config("b")
        val context = ApplicationProvider.getApplicationContext<Context>()
        SentoriConfig.resetForTests()
        SentoriTransport.resetForTests()
        try {
            Sentori.start(a, context, listOf(a, b), a)
            Sentori.context(mapOf("group" to "stale", "feature" to "menu"))
            Sentori.warn("before")
            Sentori.configureIngest(b)
            Sentori.warn("after")
            SentoriTransport.flush()
            until { SentoriTransport.peekDelivered() == 2 }
            val gate = java.util.concurrent.CountDownLatch(1)
            val switching = Thread {
                gate.await()
                repeat(50) { Sentori.configureIngest(if (it % 2 == 0) a else b) }
            }
            switching.start()
            gate.countDown()
            repeat(50) { Sentori.warn("concurrent-$it") }
            switching.join()
            SentoriTransport.flush()
            until { SentoriTransport.peekDelivered() == 52 }
            Sentori.configureIngest(a)
            Sentori.warn("offline")
            SentoriTransport.flush()
            until { SentoriTransport.peekPersisted().isNotEmpty() }
            val snapshot = SentoriCrashHandler.configMap()
            val crash = JSONObject(snapshot)
                .put("context", JSONObject(SentoriScope.captureContext(snapshot["group"])!!))
                .put("id", "11111111-1111-4111-8111-111111111111")
                .put("_pendingAttachments", JSONArray().put(JSONObject()
                    .put("kind", "logTail").put("base64", "cm91dGluZw==")))
            SentoriCrashHandler.persistRawForTesting(crash)
            SentoriCrashHandler.persistRawForTesting(JSONObject()
                .put("id", "22222222-2222-4222-8222-222222222222").put("environment", "b"))
            SentoriConfig.resetForTests()
            Sentori.start(b, context, listOf(a, b), a)
            until { File(fixture.path + ".retry").isFile }
            Sentori.start(b, context, listOf(a, b), a)
            until { SentoriCrashHandler.pendingDir()?.listFiles()?.isEmpty() == true }
        } finally {
            SentoriTransport.resetForTests()
            SentoriConfig.resetForTests()
        }
    }

    private fun until(condition: () -> Boolean) {
        val deadline = System.nanoTime() + 30_000_000_000L
        while (!condition() && System.nanoTime() < deadline) Thread.sleep(50)
        assertTrue(condition())
    }
}
