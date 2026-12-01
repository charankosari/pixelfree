package dev.pixelfree.core;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

/** Proves the SDK is configurable and usable from plain Java. */
class JavaInteropTest {

    static final class MapStorage implements KeyValueStorage {
        final Map<String, String> map = new HashMap<>();

        @Override
        public synchronized String getItem(String key) {
            return map.get(key);
        }

        @Override
        public synchronized void setItem(String key, String value) {
            map.put(key, value);
        }
    }

    @Test
    void configureAndUseFromJava() throws Exception {
        final List<String> bodies = new ArrayList<>();
        final AtomicLong now = new AtomicLong(1764590400000L);

        PixelfreeConfig config = PixelfreeConfig.builder("pk_java_test", "https://analytics.example.com", "2.0.0")
                .appBuild("200")
                .flushAt(1000)
                .flushIntervalMs(0)
                .sensitiveScreens("checkout_payment")
                .networkHosts("api.example.com", "*.cdn.example.com")
                .build();

        Transport transport = batchJson -> {
            synchronized (bodies) {
                bodies.add(batchJson);
            }
            return TransportResult.of(202);
        };

        PixelfreeCore core = new PixelfreeCore(
                config,
                transport,
                new MapStorage(),
                new DeviceInfo("android", "android_views", "15", "phone"),
                now::get,
                IdGenerator.RANDOM,
                (delayMs, task) -> () -> { });
        core.init();
        assertFalse(core.getConsent().getAnalytics());

        core.setConsent(new Consent(true, true, true));
        core.screen("home");
        core.screen("product", "product_v1");
        core.tap("add_to_cart");
        core.tap("add_to_cart", 0.5, 0.25);
        core.scroll("feed", 1200.0, 850);

        Map<String, Object> props = new LinkedHashMap<>();
        props.put("item_count", 2);
        props.put("currency", "EUR");
        props.put("gift", false);
        core.track("add_to_cart", props);
        core.track("no_props");

        core.layout(new Viewport(411.4, 914.3), Arrays.asList(
                new LayoutNode("add_to_cart", LayoutKind.BUTTON, 0.04, 0.8, 0.92, 0.06)));
        core.request("get", "https://api.example.com/v1/items/42?q=1", 200, 87.4);
        core.startup(840, StartKind.COLD);
        core.frames(120, 7, 1, 2100);
        core.captureError(IllegalStateException.class.getSimpleName(), true);
        core.onBackground();
        now.addAndGet(1000);
        core.onForeground();
        assertEquals("product", core.getCurrentScreen());
        assertNotNull(core.getAnonId());

        core.flush().get(10, TimeUnit.SECONDS);
        assertTrue(core.idle(10_000));
        core.dispose();

        String all;
        synchronized (bodies) {
            all = String.join("\n", bodies);
        }
        for (String type : Arrays.asList("session_start", "screen_view", "tap", "scroll_summary", "custom",
                "layout_keyframe", "request_summary", "startup_summary", "frame_summary", "error_summary",
                "app_background", "app_foreground")) {
            assertTrue(all.contains("\"type\":\"" + type + "\""), "missing " + type);
        }
        assertTrue(all.contains("\"route\":\"/v1/items/:id\""));
        assertTrue(all.contains("\"error_type\":\"IllegalStateException\""));
        assertEquals(0L, core.stats().getDroppedInvalid());
    }

    @Test
    void parsesBatchJsonWithBundledReader() {
        Object parsed = Json.parse("{\"a\":[1,2.5,\"x\"]}");
        assertTrue(parsed instanceof Map);
        assertEquals(Arrays.asList(1L, 2.5, "x"), ((Map<?, ?>) parsed).get("a"));
        assertEquals(Long.valueOf(5000), RetryAfter.parse("5"));
    }
}
