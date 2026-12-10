package dev.pixelfree.uitest;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** A plain Java screen: nothing in it mentions the SDK. */
public class JavaShopActivity extends Activity {
    public ScrollView scroll;
    public Button buy;
    public int bought;

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private LinearLayout.LayoutParams size(int w, int h) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(w < 0 ? w : dp(w), h < 0 ? h : dp(h));
        p.setMargins(dp(16), dp(12), dp(16), 0);
        return p;
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setBackgroundColor(Color.WHITE);

        ImageView photo = new ImageView(this);
        photo.setImageDrawable(new ColorDrawable(0xFFFFE0B2));
        photo.setBackgroundColor(0xFFFFE0B2);
        page.addView(photo, size(ViewGroup.LayoutParams.MATCH_PARENT, 220));

        TextView title = new TextView(this);
        title.setText("SECRET trail shoes");
        title.setTextSize(22);
        title.setTextColor(0xFF1A2233);
        page.addView(title, size(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView about = new TextView(this);
        about.setText("SECRET ".repeat(60));
        about.setTextColor(0xFF667085);
        page.addView(about, size(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        EditText note = new EditText(this);
        note.setText("SECRET gift note");
        page.addView(note, size(ViewGroup.LayoutParams.MATCH_PARENT, 52));

        for (int i = 0; i < 4; i++) {
            TextView card = new TextView(this);
            card.setText("SECRET review " + i);
            card.setPadding(dp(16), dp(16), dp(16), dp(16));
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(0xFFF2F4F8);
            bg.setCornerRadius(dp(14));
            card.setBackground(bg);
            page.addView(card, size(ViewGroup.LayoutParams.MATCH_PARENT, 130));
        }

        buy = new Button(this);
        buy.setText("SECRET buy");
        buy.setTextColor(Color.WHITE);
        GradientDrawable red = new GradientDrawable();
        red.setColor(0xFFD92D20);
        red.setCornerRadius(dp(12));
        buy.setBackground(red);
        buy.setOnClickListener((View v) -> bought++);
        page.addView(buy, size(ViewGroup.LayoutParams.MATCH_PARENT, 54));

        scroll = new ScrollView(this);
        scroll.addView(page);
        setContentView(scroll);
    }
}
