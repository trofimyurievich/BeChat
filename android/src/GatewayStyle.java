package ru.onbequick.bechat.sms;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.widget.Button;
import android.widget.TextView;

final class GatewayStyle {
    private static final String THEME = "dark-theme";
    final Activity activity;
    final boolean dark;
    final int background, ink, muted, accent, onAccent, surface, divider, success, warning;

    GatewayStyle(Activity activity) {
        this.activity = activity;
        int night = activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        dark = activity.getPreferences(Activity.MODE_PRIVATE).getBoolean(THEME, night == Configuration.UI_MODE_NIGHT_YES);
        background = dark ? 0xFF0C142B : 0xFFF4F6FC;
        ink = dark ? 0xFFF2F5FF : 0xFF142144;
        muted = dark ? 0xFFB2BFDD : 0xFF4F5D7E;
        accent = dark ? 0xFFB7C8FF : 0xFF344EA1;
        onAccent = dark ? 0xFF101A3A : Color.WHITE;
        surface = dark ? 0xFF192443 : Color.WHITE;
        divider = dark ? 0xFF34436B : 0xFFD8E0F2;
        success = dark ? 0xFF9AE0C7 : 0xFF176B54;
        warning = dark ? 0xFFF6D6A9 : 0xFF79511D;
    }

    void toggle() {
        activity.getPreferences(Activity.MODE_PRIVATE).edit().putBoolean(THEME, !dark).apply();
    }

    int dp(int value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }

    @SuppressWarnings("deprecation")
    void applyWindow() {
        Window window = activity.getWindow();
        View decor = window.getDecorView();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
            int lightBars = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS |
                android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            decor.post(() -> {
                android.view.WindowInsetsController controller = decor.getWindowInsetsController();
                if (controller != null) controller.setSystemBarsAppearance(dark ? 0 : lightBars, lightBars);
            });
        } else {
            int layout = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            int lightBars = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(layout | (dark ? 0 : lightBars));
        }
    }

    GradientDrawable shape(int color, int radius, int stroke) {
        GradientDrawable shade = new GradientDrawable();
        shade.setColor(color);
        shade.setCornerRadius(dp(radius));
        if (stroke != Color.TRANSPARENT) shade.setStroke(dp(1), stroke);
        return shade;
    }

    TextView text(String value, int size, int color, boolean emphasis) {
        TextView view = new TextView(activity);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setIncludeFontPadding(false);
        view.setLineSpacing(dp(2), 1f);
        if (emphasis) view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return view;
    }

    Button button(String text, boolean primary, Runnable fn) {
        Button button = new Button(activity);
        button.setAllCaps(false);
        button.setText(text);
        button.setTextSize(15);
        button.setMinHeight(dp(50));
        button.setMinimumHeight(dp(50));
        button.setPadding(dp(18), dp(10), dp(18), dp(10));
        button.setStateListAnimator(null);
        button.setElevation(0);
        button.setTextColor(primary ? onAccent : accent);
        GradientDrawable shade = shape(primary ? accent : surface, 26, primary ? Color.TRANSPARENT : divider);
        GradientDrawable mask = shape(Color.WHITE, 26, Color.TRANSPARENT);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x456582E4), shade, mask));
        button.setOnClickListener(v -> fn.run());
        return button;
    }
}
