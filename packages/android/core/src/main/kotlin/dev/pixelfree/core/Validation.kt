package dev.pixelfree.core

/**
 * Local validation mirroring protocol/schema/batch.v1.schema.json.
 * Invalid events are dropped entirely, never truncated (protocol §5b).
 * Events are plain maps (`LinkedHashMap<String, Any?>`); absent fields are simply not present.
 */
public object Validation {
    public val LAYOUT_KINDS: Set<String> = setOf("button", "text", "image", "input", "list", "card", "container", "other")
    public const val MAX_LAYOUT_NODES: Int = 200
    public const val MAX_PROPS: Int = 20
    public const val MAX_PROP_STRING: Int = 128

    private val IDENT = Regex("[A-Za-z0-9_.:/-]{1,128}")
    private val EVENT_NAME = Regex("[a-z][a-z0-9_]{0,63}")
    private val PROP_KEY = Regex("[a-z][a-z0-9_]{0,39}")
    private val UUID = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
    private val HOST = Regex("[a-z0-9.-]{1,253}")
    private val ROUTE = Regex("/[A-Za-z0-9_.:/-]{0,127}")
    private val METHODS = setOf("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "OTHER")
    private val NODE_KEYS = setOf("id", "kind", "x", "y", "w", "h")
    private val TREE_KINDS = setOf("view", "text", "image", "icon", "input", "button", "switch", "scroll", "list", "other")
    private val COLOR = Regex("#[0-9a-f]{8}")
    private val HASH = Regex("[0-9a-f]{16}")
    private val TREE_REQUIRED = arrayOf("id", "p", "k", "x", "y", "w", "h")
    private const val MAX_PX = 1000000.0
    private const val MIN_TS = 1500000000000L
    private const val MAX_TS = 4102444800000L

    @JvmStatic public fun isIdent(v: Any?): Boolean = v is String && IDENT.matches(v)

    @JvmStatic public fun isEventName(v: Any?): Boolean = v is String && EVENT_NAME.matches(v)

    @JvmStatic public fun isUuid(v: Any?): Boolean = v is String && UUID.matches(v)

    internal fun isFiniteNumber(v: Any?): Boolean = v is Number && v.toDouble().let { !it.isNaN() && !it.isInfinite() }

    internal fun isInteger(v: Any?): Boolean = when (v) {
        is Long, is Int, is Short, is Byte -> true
        is Number -> v.toDouble().let { !it.isNaN() && !it.isInfinite() && it == Math.floor(it) }
        else -> false
    }

    private fun isNonNegInt(v: Any?): Boolean = isInteger(v) && (v as Number).toDouble() >= 0

    private fun inRange(v: Any?, lo: Double, hi: Double): Boolean =
        isFiniteNumber(v) && (v as Number).toDouble().let { it >= lo && it <= hi }

    private fun isUnit(v: Any?): Boolean = inRange(v, 0.0, 1.0)

    /** Props: ≤ 20 keys matching `^[a-z][a-z0-9_]{0,39}$`; values string (≤ 128), finite number, boolean or null. */
    @JvmStatic
    public fun validateProps(props: Any?): Boolean {
        if (props !is Map<*, *>) return false
        if (props.size > MAX_PROPS) return false
        for ((k, v) in props) {
            if (k !is String || !PROP_KEY.matches(k)) return false
            when (v) {
                null, is Boolean -> {}
                is String -> if (v.length > MAX_PROP_STRING) return false
                is Number -> if (!isFiniteNumber(v)) return false
                else -> return false
            }
        }
        return true
    }

    internal fun validateViewport(v: Any?): Boolean {
        if (v !is Map<*, *>) return false
        if (v.keys.any { it != "w" && it != "h" }) return false
        return inRange(v["w"], Double.MIN_VALUE, 10000.0) && inRange(v["h"], Double.MIN_VALUE, 10000.0)
    }

    internal fun validateNodes(nodes: Any?): Boolean {
        if (nodes !is List<*> || nodes.isEmpty() || nodes.size > MAX_LAYOUT_NODES) return false
        for (n in nodes) {
            if (n !is Map<*, *>) return false
            if (n.keys.any { it !in NODE_KEYS }) return false
            val kind = n["kind"]
            if (!isIdent(n["id"]) || kind !is String || kind !in LAYOUT_KINDS) return false
            if (!inRange(n["x"], -10.0, 10.0) || !inRange(n["y"], -10.0, 10.0) ||
                !inRange(n["w"], 0.0, 10.0) || !inRange(n["h"], 0.0, 10.0)
            ) return false
        }
        return true
    }

    private fun isInt(v: Any?, lo: Int, hi: Int): Boolean = isInteger(v) && inRange(v, lo.toDouble(), hi.toDouble())

    private fun validTreeField(key: Any?, v: Any?): Boolean = when (key) {
        "id" -> isIdent(v)
        "p" -> isInt(v, -1, ScreenTree.MAX_NODES - 1)
        "k" -> v in TREE_KINDS
        "x", "y" -> inRange(v, -100000.0, 100000.0)
        "w", "h" -> inRange(v, 0.0, 100000.0)
        "sx", "sy" -> inRange(v, -MAX_PX, MAX_PX)
        "cw", "ch" -> inRange(v, 0.0, MAX_PX)
        "bg", "fg", "bc" -> v is String && COLOR.matches(v)
        "r" -> inRange(v, 0.0, 10000.0)
        "bw" -> inRange(v, 0.0, 1000.0)
        "fs" -> inRange(v, 0.0, 1000.0)
        "fw" -> isInt(v, 100, 900)
        "ta" -> v == "l" || v == "c" || v == "r"
        "ln" -> isInt(v, 0, 10000)
        "lw", "o" -> isUnit(v)
        "m" -> v is Boolean
        else -> false
    }

    /** Protocol §4e: exactly one root, parents before children, known fields only. */
    @JvmStatic
    public fun validateTreeNodes(nodes: Any?): Boolean {
        if (nodes !is List<*> || nodes.isEmpty() || nodes.size > ScreenTree.MAX_NODES) return false
        for ((i, n) in nodes.withIndex()) {
            if (n !is Map<*, *> || TREE_REQUIRED.any { n[it] == null }) return false
            if (n.any { (k, v) -> !validTreeField(k, v) }) return false
            val p = (n["p"] as Number).toInt()
            if (if (i == 0) p != -1 else p < 0 || p >= i) return false
        }
        return true
    }

    private fun validateSamples(v: Any?): Boolean =
        v is List<*> && v.size in 1..50 && v.all { s -> s is List<*> && s.size == 3 && s.all { inRange(it, -MAX_PX, MAX_PX) } }

    /** Returns null when the event is valid, otherwise a short reason. */
    @JvmStatic
    public fun validateEvent(e: Map<String, Any?>): String? {
        if (!isUuid(e["id"])) return "id"
        if (!isUuid(e["session_id"])) return "session_id"
        val seq = e["seq"]
        if (!isInteger(seq) || (seq as Number).toDouble() < 1) return "seq"
        val ts = e["ts"]
        if (!isInteger(ts) || (ts as Number).toDouble().let { it < MIN_TS || it > MAX_TS }) return "ts"
        for (f in arrayOf("screen_id", "prev_screen_id", "layout_id", "target_id")) {
            if (e[f] != null && !isIdent(e[f])) return f
        }
        if ((e["x"] == null) != (e["y"] == null)) return "x_y_pair"
        if (e["x"] != null && (!isUnit(e["x"]) || !isUnit(e["y"]))) return "x_y_range"
        e["max_offset_y"]?.let { if (!(isFiniteNumber(it) && (it as Number).toDouble() >= 0)) return "max_offset_y" }
        e["duration_ms"]?.let { if (!isNonNegInt(it)) return "duration_ms" }
        e["foreground_ms"]?.let { if (!isNonNegInt(it)) return "foreground_ms" }
        e["name"]?.let { if (!isEventName(it)) return "name" }
        e["props"]?.let { if (!validateProps(it)) return "props" }
        e["sensitive"]?.let { if (it !is Boolean) return "sensitive" }
        e["viewport"]?.let { if (!validateViewport(it)) return "viewport" }
        e["nodes"]?.let { if (!(if (e["type"] == "screen_tree") validateTreeNodes(it) else validateNodes(it))) return "nodes" }
        e["tree_hash"]?.let { if (!(it is String && HASH.matches(it))) return "tree_hash" }
        e["node"]?.let { if (!isIdent(it)) return "node" }
        e["nx"]?.let { if (!isUnit(it)) return "nx" }
        e["ny"]?.let { if (!isUnit(it)) return "ny" }
        e["samples"]?.let { if (!validateSamples(it)) return "samples" }
        e["method"]?.let { if (it !is String || it !in METHODS) return "method" }
        e["host"]?.let { if (!(it is String && HOST.matches(it))) return "host" }
        e["route"]?.let { if (!(it is String && ROUTE.matches(it))) return "route" }
        e["status_class"]?.let { if (!(isInteger(it) && (it as Number).toDouble().let { d -> d >= 0 && d <= 5 })) return "status_class" }
        e["start_kind"]?.let { if (it != "cold" && it != "warm") return "start_kind" }
        for (f in arrayOf("frames", "slow_frames", "frozen_frames")) {
            e[f]?.let { if (!isNonNegInt(it)) return f }
        }

        val purpose = e["purpose"]
        when (e["type"]) {
            "screen_view" -> if (e["screen_id"] == null) return "screen_id_required"
            "tap", "scroll_summary" -> if (e["target_id"] == null) return "target_id_required"
            "custom" -> if (e["name"] == null) return "name_required"
            "error_summary" -> {
                val t = e["error_type"]
                if (t !is String || t.isEmpty() || t.length > 128) return "error_type"
                if (e["handled"] !is Boolean) return "handled"
                if (purpose != "diagnostics") return "purpose"
            }
            "app_background" -> if (e["foreground_ms"] == null) return "foreground_ms_required"
            "layout_keyframe" -> {
                if (e["screen_id"] == null || e["viewport"] == null || e["nodes"] == null) return "layout_fields_required"
                if (purpose != "replay") return "purpose"
            }
            "screen_tree" -> {
                if (e["screen_id"] == null || e["tree_hash"] == null || e["viewport"] == null || e["nodes"] == null) return "tree_fields_required"
                if (purpose != "replay") return "purpose"
            }
            "scroll_sample" -> {
                if (e["screen_id"] == null || e["node"] == null || e["samples"] == null) return "scroll_sample_fields_required"
                if (purpose != "replay") return "purpose"
            }
            "request_summary" -> {
                if (e["method"] == null || e["host"] == null || e["route"] == null ||
                    e["status_class"] == null || e["duration_ms"] == null
                ) return "request_fields_required"
                if (purpose != "diagnostics") return "purpose"
            }
            "startup_summary" -> {
                if (e["duration_ms"] == null || e["start_kind"] == null) return "startup_fields_required"
                if (purpose != "diagnostics") return "purpose"
            }
            "frame_summary" -> {
                if (e["screen_id"] == null || e["frames"] == null || e["slow_frames"] == null ||
                    e["frozen_frames"] == null || e["duration_ms"] == null
                ) return "frame_fields_required"
                if (purpose != "diagnostics") return "purpose"
            }
            "session_start", "app_foreground" -> {}
            else -> return "type"
        }
        return null
    }
}
