package dev.pixelfree.uitest

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.ColorPainter
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pixelfree.android.AndroidOptions
import dev.pixelfree.android.Pixelfree
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

class ComposeShopActivity : ComponentActivity() {
    var bought = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            Column(Modifier.fillMaxSize().background(Color.White)) {
                Text("SECRET title", fontSize = 24.sp, color = Color(0xFF1A2233))
                Image(ColorPainter(Color.Cyan), null, Modifier.fillMaxWidth().height(120.dp))
                TextField("SECRET typed", {})
                Button({ bought++ }, Modifier.fillMaxWidth().height(50.dp), shape = RoundedCornerShape(10.dp), colors = ButtonDefaults.buttonColors(containerColor = Color.Red)) {
                    Text("SECRET buy")
                }
                LazyColumn(Modifier.fillMaxWidth().weight(1f)) {
                    items(30) { Text("SECRET row $it", Modifier.fillMaxWidth().height(60.dp).padding(8.dp)) }
                }
            }
        }
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w400dp-h800dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ComposeTest {
    private lateinit var server: Server

    @Before fun start() {
        server = Server(AndroidOptions.UI_TOOLKIT_COMPOSE)
    }

    @After fun stop() = server.stop()

    @Test
    fun `a Compose screen is captured without wrapping anything`() {
        val a = Robolectric.buildActivity(ComposeShopActivity::class.java).setup().get()
        Pixelfree.screen("compose_shop")
        server.idle(900)
        val t = server.lastTree()
        val title = t.first { it["k"] == "text" }
        assertEquals("#1a2233ff", title["fg"])
        assertEquals(24.0, (title["fs"] as Number).toDouble(), 0.1)
        assertEquals(1, t.count { it["k"] == "image" })
        assertEquals(1, t.count { it["k"] == "input" && it["m"] == true })
        val buy = t.first { it["bg"] == "#ff0000ff" }
        assertEquals("button", buy["k"])
        assertEquals(10.0, (buy["r"] as Number).toDouble(), 0.1)
        val list = t.first { it["k"] == "list" }
        assertTrue("goes on below the fold: $list", (list["ch"] as Number).toDouble() > (list["h"] as Number).toDouble())

        val (x, y) = server.topOf(t, buy)
        server.tap(a, x + 300, y + 50)
        server.idle(400)
        assertEquals(1, a.bought)
        val tap = server.of("tap").single()
        val node = t.first { it["id"] == tap["node"] }
        assertTrue("tap is on the button or its label: $node", node == buy || node["p"] == t.indexOf(buy).toLong())

        server.drag(a, 400f, 1500f, 700f)
        server.drag(a, 400f, 1500f, 700f)
        val end = server.lastTree()
        val long = end.first { it["k"] == "list" }
        val rows = end.filter { it["p"] == end.indexOf(long).toLong() }
        assertTrue("rows seen earlier are kept: ${rows.size}", rows.size > 18)
        rows.zipWithNext { p, q -> assertEquals("rows line up", 60.0, (q["y"] as Number).toDouble() - (p["y"] as Number).toDouble(), 0.6) }
        assertTrue(server.of("scroll_sample").isNotEmpty())
        assertFalse(server.raw.contains("SECRET"))
    }
}
