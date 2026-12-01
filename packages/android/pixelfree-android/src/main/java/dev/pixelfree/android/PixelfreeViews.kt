@file:JvmName("PixelfreeViews")

package dev.pixelfree.android

import android.view.View
import dev.pixelfree.core.LayoutKind

/**
 * Registers this view as a layout node / tap target with a stable [id] (never derived from its
 * text). Java: `PixelfreeViews.pixelfreeTrack(view, "add_to_cart", LayoutKind.BUTTON)`.
 */
@JvmOverloads
public fun <T : View> T.pixelfreeTrack(id: String, kind: String = LayoutKind.OTHER): T {
    Pixelfree.trackView(this, id, kind)
    return this
}

/** Removes this view from the registry. */
public fun View.pixelfreeUntrack() {
    Pixelfree.untrackView(this)
}
