package dev.pixelfree.uitest

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.ViewGroup
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import dev.pixelfree.android.Pixelfree
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

class ListActivity : Activity() {
    lateinit var list: RecyclerView

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val d = resources.displayMetrics.density
        list = RecyclerView(this)
        list.layoutManager = LinearLayoutManager(this)
        list.adapter = object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            override fun getItemCount() = 40
            override fun onCreateViewHolder(parent: ViewGroup, type: Int): RecyclerView.ViewHolder {
                val row = TextView(parent.context)
                row.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (80 * d).toInt())
                row.setBackgroundColor(Color.WHITE)
                return object : RecyclerView.ViewHolder(row) {}
            }
            override fun onBindViewHolder(h: RecyclerView.ViewHolder, i: Int) {
                (h.itemView as TextView).text = "SECRET $i"
            }
        }
        setContentView(list)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w400dp-h800dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ViewsTest {
    private lateinit var server: Server

    @Before fun start() {
        server = Server("android_views")
    }

    @After fun stop() = server.stop()

    @Test
    fun `a plain Java screen is captured at full length with its real look`() {
        val a = Robolectric.buildActivity(JavaShopActivity::class.java).setup().get()
        Pixelfree.screen("java_product")
        server.idle(600)
        val t = server.lastTree()
        val page = t.first { it["k"] == "scroll" }
        assertTrue("content is longer than the window: $page", (page["ch"] as Number).toDouble() > 900)
        val buy = t.first { it["k"] == "button" }
        assertEquals("#d92d20ff", buy["bg"])
        assertEquals(12.0, (buy["r"] as Number).toDouble(), 0.1)
        assertEquals(54.0, (buy["h"] as Number).toDouble(), 0.5)
        assertTrue("button is below the fold", (buy["y"] as Number).toDouble() > 800)
        val title = t.first { it["k"] == "text" }
        assertEquals("#1a2233ff", title["fg"])
        assertEquals(22.0, (title["fs"] as Number).toDouble(), 0.1)
        assertTrue("long text has several lines", t.any { it["k"] == "text" && (it["ln"] as Number).toInt() > 3 })
        assertEquals(1, t.count { it["k"] == "image" })
        assertEquals(1, t.count { it["k"] == "input" && it["m"] == true })
        assertEquals(4, t.count { it["bg"] == "#f2f4f8ff" })

        // Scroll to the end and press the button.
        repeat(3) { server.drag(a, 400f, 1400f, 300f) }
        val at = IntArray(2).also(a.buy::getLocationInWindow)
        server.tap(a, at[0] + a.buy.width * 0.5f, at[1] + a.buy.height * 0.9f)
        server.idle(300)
        assertEquals("the app still gets its click", 1, a.bought)
        val tap = server.of("tap").single()
        assertEquals(buy["id"], tap["node"])
        assertEquals(0.5, (tap["nx"] as Number).toDouble(), 0.02)
        assertEquals(0.9, (tap["ny"] as Number).toDouble(), 0.02)
        assertTrue(server.of("screen_tree").any { it["tree_hash"] == tap["tree_hash"] })
        val samples = server.of("scroll_sample").flatMap { it["samples"] as List<*> }.map { ((it as List<*>)[1] as Number).toDouble() }
        assertEquals(a.scroll.scrollY / 2.0, samples.maxOrNull() ?: -1.0, 1.0)

        assertFalse("no characters leave the app", server.raw.contains("SECRET"))
    }

    @Test
    fun `nothing is captured on sensitive screens or without consent`() {
        Robolectric.buildActivity(JavaShopActivity::class.java).setup()
        Pixelfree.screen("payment")
        server.idle(2000)
        Pixelfree.setConsent(true, true, false)
        Pixelfree.screen("java_product")
        server.idle(2000)
        assertEquals(0, server.of("screen_tree").size)
    }

    @Test
    fun `a RecyclerView is drawn at full length with every row that was seen`() {
        val a = Robolectric.buildActivity(ListActivity::class.java).setup().get()
        Pixelfree.screen("java_list")
        server.idle(600)
        val first = server.lastTree()
        val list = first.first { it["k"] == "list" }
        assertEquals(3200.0, (list["ch"] as Number).toDouble(), 1.0)
        val rows = { t: List<Map<String, Any?>> -> t.filter { it["bg"] == "#ffffffff" && it["p"] == t.indexOfFirst { n -> n["k"] == "list" }.toLong() } }
        val before = rows(first)
        assertTrue("only visible rows: ${before.size}", before.size in 9..13)

        repeat(2) { server.drag(a, 400f, 1500f, 500f) }
        val after = rows(server.lastTree())
        assertTrue("rows seen earlier are kept: ${after.size}", after.size >= before.size + 9)
        assertEquals("ids are stable", before.map { it["id"] }, after.take(before.size).map { it["id"] })
        assertNotNull(after.firstOrNull { (it["y"] as Number).toDouble() == 800.0 })
        assertFalse(server.raw.contains("SECRET"))
    }
}
