package dev.pixelfree.android

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AutoTapRulesTest {
    @Test
    fun gridCells() {
        assertEquals("auto:c0r0", AutoTapRules.gridId(0.0, 0.0))
        assertEquals("auto:c3r12", AutoTapRules.gridId(0.4, 0.78))
        assertEquals("auto:c7r15", AutoTapRules.gridId(1.0, 1.0)) // min(7/15, …) at the far edge
        assertEquals("auto:c7r15", AutoTapRules.gridId(1.7, 3.0)) // clamped
        assertEquals("auto:c0r0", AutoTapRules.gridId(-0.2, Double.NaN))
        assertEquals("auto:c4r8", AutoTapRules.gridId(0.5, 0.5))
    }

    @Test
    fun smallestRegisteredBoxWins() {
        val boxes = listOf(
            AutoTapRules.Box("card", 0.0, 0.0, 400.0, 300.0),
            AutoTapRules.Box("buy", 20.0, 200.0, 100.0, 50.0),
            AutoTapRules.Box("elsewhere", 0.0, 500.0, 400.0, 100.0),
        )
        assertEquals("buy", AutoTapRules.smallestContaining(boxes, 50.0, 220.0))
        assertEquals("card", AutoTapRules.smallestContaining(boxes, 300.0, 50.0))
        assertNull(AutoTapRules.smallestContaining(boxes, 300.0, 400.0))
        assertEquals("auto:c6r6", AutoTapRules.resolveTarget(boxes, 300.0, 400.0, 400.0, 1000.0))
        assertEquals("buy", AutoTapRules.resolveTarget(boxes, 120.0, 250.0, 400.0, 1000.0)) // edges inclusive
    }

    @Test
    fun tapThresholds() {
        val slop = 10f * 2.5f // 10 dp at density 2.5
        val t = TapTracker(slop)

        t.onDown(100f, 100f, 1000)
        assertTrue(t.onUp(110f, 115f, 1300), "small movement, short press")

        t.onDown(100f, 100f, 1000)
        assertTrue(t.onUp(100f, 100f, 1600), "exactly 600 ms is still a tap")

        t.onDown(100f, 100f, 1000)
        assertFalse(t.onUp(100f, 100f, 1601), "long press")

        t.onDown(100f, 100f, 1000)
        t.onMove(130f, 100f)
        assertFalse(t.onUp(100f, 100f, 1100), "moved beyond slop then back")

        t.onDown(100f, 100f, 1000)
        assertFalse(t.onUp(126f, 100f, 1100), "released beyond slop")

        t.onDown(100f, 100f, 1000)
        t.onPointerDown()
        assertFalse(t.onUp(100f, 100f, 1100), "multi-touch")

        t.onDown(100f, 100f, 1000)
        t.onCancel()
        assertFalse(t.onUp(100f, 100f, 1100), "cancelled")

        assertFalse(t.onUp(100f, 100f, 1100), "up without down")
    }

    @Test
    fun activityScreenIds() {
        assertEquals("MainActivity", AutoTapRules.screenIdFor("MainActivity"))
        assertEquals("activity", AutoTapRules.screenIdFor(""))
        assertEquals("Caf__Activity", AutoTapRules.screenIdFor("Café Activity"))
        assertEquals(128, AutoTapRules.screenIdFor("A".repeat(300)).length)
    }

    @Test
    fun osMajorVersion() {
        assertEquals("15", AndroidDevice.majorVersion("15"))
        assertEquals("8", AndroidDevice.majorVersion("8.1.0"))
        assertNull(AndroidDevice.majorVersion("Tiramisu"))
        assertNull(AndroidDevice.majorVersion(null))
    }

    @Test
    fun gzipRoundTrip() {
        val data = ("{\"events\":[" + List(200) { "{\"type\":\"tap\"}" }.joinToString(",") + "]}").toByteArray()
        val z = HttpTransport.gzip(data)
        assertTrue(z.size < data.size)
        val back = java.util.zip.GZIPInputStream(z.inputStream()).readBytes()
        assertTrue(back.contentEquals(data))
    }
}
