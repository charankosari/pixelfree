# pixelfree uses no reflection; nothing needs to be kept.

# Screen previews: optional libraries are read through a few public getters, looked up by name.
-dontwarn androidx.compose.**
-keepnames class androidx.recyclerview.widget.RecyclerView
-keepnames class androidx.core.widget.NestedScrollView
-keepnames class com.google.android.material.shape.MaterialShapeDrawable
-keepnames class androidx.compose.ui.node.RootForTest
-keepclassmembers class androidx.recyclerview.widget.RecyclerView {
    public int getChildAdapterPosition(android.view.View);
    public ** getAdapter();
}
-keepclassmembers class * extends androidx.recyclerview.widget.RecyclerView$Adapter { public int getItemCount(); }
-keepclassmembers class androidx.cardview.widget.CardView { public android.content.res.ColorStateList getCardBackgroundColor(); }
-keepclassmembers class com.google.android.material.shape.MaterialShapeDrawable {
    public android.content.res.ColorStateList getFillColor();
    public android.content.res.ColorStateList getStrokeColor();
    public float getStrokeWidth();
}
-keepclassmembers class androidx.compose.ui.node.LayoutNode { *** getChildren$ui*(); }
