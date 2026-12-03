package ru.onbequick.bechat.sms;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.telephony.SubscriptionInfo;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

@SuppressWarnings("deprecation")
public final class MainActivity extends Activity {
    private static final int CAPTURE = 5, CAMERA = 6, SIM = 7, NOTICES = 8;
    private static final String REQUESTED_SIM = "sms-request-install-time";
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ArrayList<SimField> simFields = new ArrayList<>();
    private GatewayStyle style;
    private LinearLayout layout;
    private TextView status;
    private EditText manualField;
    private String code = "";
    private String deviceKey = "";
    private String manualCode = "";
    private String pairError = "";
    private boolean pairing;
    private boolean manualOpen;
    private boolean cameraDenied;
    private boolean displayedAccess;
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (status != null) {
                if (SmsRelay.session(MainActivity.this) == null) show();
                else updateStatus();
            }
            ui.postDelayed(this, 2500);
        }
    };

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (saved != null) {
            code = saved.getString("code", "");
            deviceKey = saved.getString("deviceKey", "");
            manualCode = saved.getString("manualCode", "");
            manualOpen = saved.getBoolean("manualOpen");
            cameraDenied = saved.getBoolean("cameraDenied");
        }
        show();
    }

    @Override public void onResume() {
        super.onResume();
        if (displayedAccess != allowedToRelay()) {
            SmsRelay.status(this, "Подключаемся к BeChat…");
            show();
        }
        if (allowedToRelay() && SmsRelay.session(this) != null && SmsRelay.active(this)) startRelay();
        ui.post(tick);
    }

    @Override public void onPause() { ui.removeCallbacks(tick); super.onPause(); }
    @Override public void onDestroy() { network.shutdown(); super.onDestroy(); }

    @Override public void onSaveInstanceState(Bundle bundle) {
        bundle.putString("code", code);
        bundle.putString("deviceKey", deviceKey);
        bundle.putString("manualCode", manualField == null ? manualCode : manualField.getText().toString());
        bundle.putBoolean("manualOpen", manualOpen);
        bundle.putBoolean("cameraDenied", cameraDenied);
        super.onSaveInstanceState(bundle);
    }

    private int dp(int value) { return style.dp(value); }

    private void spaced(View view, int margin) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(margin);
        layout.addView(view, params);
    }

    private void rule(int margin) {
        View rule = new View(this);
        rule.setBackgroundColor(style.divider);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, dp(1));
        params.topMargin = dp(margin);
        layout.addView(rule, params);
    }

    private void action(String text, boolean primary, Runnable fn) {
        spaced(style.button(text, primary, fn), 12);
    }

    private EditText field(String label, String hint, int inputType) {
        EditText view = new EditText(this);
        view.setTextColor(style.ink);
        view.setHintTextColor(style.muted);
        view.setHint(hint);
        view.setContentDescription(label);
        view.setTextSize(16);
        view.setSingleLine(true);
        view.setInputType(inputType);
        view.setMinHeight(dp(50));
        view.setPadding(dp(14), dp(12), dp(14), dp(12));
        view.setBackground(style.shape(style.surface, 12, style.divider));
        return view;
    }

    private void heading(String step, String title, String detail) {
        TextView hint = style.text(step, 13, style.accent, true);
        spaced(hint, 32);
        TextView headline = style.text(title, 32, style.ink, true);
        if (Build.VERSION.SDK_INT >= 28) headline.setAccessibilityHeading(true);
        spaced(headline, 10);
        spaced(style.text(detail, 16, style.muted, false), 12);
    }

    private void show() {
        status = null;
        if (manualField != null) manualCode = manualField.getText().toString();
        manualField = null;
        ArrayList<SimField> drafts = new ArrayList<>(simFields);
        simFields.clear();
        displayedAccess = allowedToRelay();
        style = new GatewayStyle(this);
        style.applyWindow();
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(style.background);
        FrameLayout content = new FrameLayout(this);
        layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setFocusableInTouchMode(true);
        int width = Math.min(dp(496), getResources().getDisplayMetrics().widthPixels);
        content.addView(layout, new FrameLayout.LayoutParams(width, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            int left = insets.getSystemWindowInsetLeft(), right = insets.getSystemWindowInsetRight();
            int top = insets.getSystemWindowInsetTop(), bottom = insets.getSystemWindowInsetBottom();
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                left = safe.left; right = safe.right; top = safe.top;
                bottom = Math.max(safe.bottom, insets.getInsets(WindowInsets.Type.ime()).bottom);
            }
            FrameLayout.LayoutParams size = (FrameLayout.LayoutParams) layout.getLayoutParams();
            int available = Math.max(0, getResources().getDisplayMetrics().widthPixels - left - right);
            if (size.width != Math.min(dp(496), available)) {
                size.width = Math.min(dp(496), available);
                layout.setLayoutParams(size);
            }
            content.setPadding(left, top, right, bottom);
            return insets;
        });
        layout.setPadding(dp(24), dp(20), dp(24), dp(32));
        scroll.addView(content, new ScrollView.LayoutParams(-1, -2));
        header();
        JSONObject session = SmsRelay.session(this);
        if (!displayedAccess) access(session != null);
        else if (session != null) connected(session);
        else if (!code.isEmpty()) chooseSim(drafts);
        else scan();
        setContentView(scroll);
        layout.requestFocus();
    }

    private void header() {
        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.ic_bechat);
        mark.setBackground(style.shape(0xFF121E43, 13, Color.TRANSPARENT));
        mark.setClipToOutline(true);
        mark.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        bar.addView(mark, new LinearLayout.LayoutParams(dp(42), dp(42)));
        LinearLayout.LayoutParams name = new LinearLayout.LayoutParams(0, -2, 1);
        name.setMarginStart(dp(10));
        bar.addView(style.text("BeChat SMS", 17, style.ink, true), name);
        Button theme = style.button(style.dark ? "Светлая" : "Тёмная", false, () -> {
            if (pairing) return;
            style.toggle();
            show();
        });
        theme.setTextSize(13);
        theme.setContentDescription(style.dark ? "Включить светлую тему" : "Включить тёмную тему");
        bar.addView(theme, new LinearLayout.LayoutParams(-2, dp(48)));
        spaced(bar, 0);
        rule(17);
    }

    private boolean allowedToRelay() {
        return SmsRelay.smsAllowed(this) && SmsRelay.permitted(this, Manifest.permission.READ_PHONE_STATE);
    }

    private void openSettings() {
        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null)));
    }

    private boolean canAskAgain() {
        return shouldShowRequestPermissionRationale(Manifest.permission.READ_PHONE_STATE) ||
            shouldShowRequestPermissionRationale(Manifest.permission.SEND_SMS) ||
            shouldShowRequestPermissionRationale(Manifest.permission.RECEIVE_SMS);
    }

    private long installTime() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime;
        } catch (android.content.pm.PackageManager.NameNotFoundException error) {
            return 0L;
        }
    }

    private void askForSim() {
        ArrayList<String> missing = new ArrayList<>();
        for (String permission : SmsRelay.SIM_PERMISSIONS)
            if (!SmsRelay.permitted(this, permission)) missing.add(permission);
        if (!missing.isEmpty()) requestPermissions(missing.toArray(new String[0]), SIM);
    }

    private void access(boolean linked) {
        heading(linked ? "Телефон привязан" : "Шаг 1 из 3 · Разрешения", "Разрешите SMS и SIM",
            "BeChat будет отправлять и принимать SMS с рабочей SIM-карты этого телефона.");
        boolean requested = getPreferences(MODE_PRIVATE).getLong(REQUESTED_SIM, -1L) == installTime();
        if (!requested) {
            action("Разрешить доступ", true, this::askForSim);
        } else {
            spaced(style.text("Доступ пока закрыт. В настройках приложения откройте «Разрешения» и разрешите SMS и телефон.", 15, style.warning, false), 22);
            action("Открыть настройки", true, this::openSettings);
            if (canAskAgain()) action("Повторить запрос", false, this::askForSim);
            if (!SmsRelay.smsAllowed(this)) {
                rule(24);
                spaced(style.text("Android блокирует SMS?", 15, style.ink, true), 18);
                spaced(style.text("Если разрешение SMS в настройках недоступно, установите BeChat SMS по кабелю из комплекта для ПК. Инструкция есть в разделе SMS в BeQuick.", 14, style.muted, false), 8);
            }
        }
        if (!code.isEmpty()) spaced(style.text("QR-код сохранён. После разрешения откроется выбор SIM.", 13, style.muted, false), 20);
    }

    private void scan() {
        heading("Шаг 2 из 3 · QR-код", "Подключите телефон", "Откройте настройки BeQuick на компьютере и перейдите в раздел «Корпоративные каналы BeChat» → «SMS».");
        spaced(style.text("Нажмите «Подключить телефон» и наведите камеру на QR-код.", 16, style.ink, false), 20);
        action("Отсканировать QR-код", true, () -> {
            if (SmsRelay.permitted(this, Manifest.permission.CAMERA)) launchScanner();
            else if (cameraDenied && !shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) openSettings();
            else requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
        });
        if (cameraDenied && !SmsRelay.permitted(this, Manifest.permission.CAMERA)) {
            spaced(style.text("Доступ к камере закрыт. Разрешите его в настройках или введите код вручную.", 14, style.warning, false), 12);
        }
        rule(28);
        if (!manualOpen) {
            action("Ввести код вручную", false, () -> { manualOpen = true; show(); });
        } else {
            spaced(style.text("Код из BeQuick", 15, style.ink, true), 18);
            manualField = field("Код из BeQuick", "Вставьте одноразовый код", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
            manualField.setText(manualCode);
            spaced(manualField, 9);
            action("Подключиться по коду", false, () -> {
                String value = manualField.getText().toString().trim().replaceFirst("^bechat-sms:", "");
                if (!value.matches("[A-Za-z0-9_-]{43}")) manualField.setError("Скопируйте код из BeQuick целиком.");
                else accept(value);
            });
        }
    }

    private void launchScanner() { startActivityForResult(new Intent(this, ScanActivity.class), CAPTURE); }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == CAPTURE && resultCode == RESULT_OK && data != null) accept(data.getStringExtra("code"));
    }

    private void accept(String value) {
        if (value == null || !value.matches("[A-Za-z0-9_-]{43}")) return;
        if (!value.equals(code)) deviceKey = "";
        code = value;
        pairError = "";
        show();
    }

    private static final class SimField {
        final SubscriptionInfo sim;
        final CheckBox use;
        final EditText number, name;

        SimField(SubscriptionInfo sim, CheckBox use, EditText number, EditText name) {
            this.sim = sim;
            this.use = use;
            this.number = number;
            this.name = name;
        }
    }

    private void chooseSim(ArrayList<SimField> drafts) {
        heading("Шаг 3 из 3 · SIM-карта", "Выберите рабочую SIM", "Проверьте номер. Сотрудники увидят его в BeChat при выборе канала для переписки.");
        List<SubscriptionInfo> subscriptions = SmsRelay.subscriptions(this);
        if (subscriptions.isEmpty()) {
            spaced(style.text("Активных SIM-карт нет. Проверьте SIM в настройках Android.", 15, style.warning, false), 22);
            action("Обновить список", true, this::show);
        } else {
            for (SubscriptionInfo sim : subscriptions) {
                SimField draft = null;
                for (SimField field : drafts) if (field.sim.getSubscriptionId() == sim.getSubscriptionId()) draft = field;
                rule(22);
                CheckBox use = new CheckBox(this);
                use.setText("SIM " + (sim.getSimSlotIndex() + 1) + " · " + sim.getDisplayName());
                use.setTextColor(style.ink);
                use.setTextSize(17);
                use.setMinHeight(dp(48));
                use.setButtonTintList(ColorStateList.valueOf(style.accent));
                use.setChecked(draft == null ? subscriptions.size() == 1 : draft.use.isChecked());
                spaced(use, 4);
                EditText number = field("Номер рабочей SIM", "+7 999 …", InputType.TYPE_CLASS_PHONE);
                number.setText(draft == null ? SmsRelay.knownNumber(this, sim) : draft.number.getText().toString());
                EditText name = field("Название канала", "Например, «Отдел продаж»", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
                if (draft != null) name.setText(draft.name.getText());
                number.setEnabled(use.isChecked());
                name.setEnabled(use.isChecked());
                use.setOnCheckedChangeListener((control, value) -> { number.setEnabled(value); name.setEnabled(value); });
                spaced(style.text("Номер рабочей SIM", 14, style.ink, true), 4);
                spaced(number, 8);
                spaced(style.text("Название канала · необязательно", 14, style.ink, true), 12);
                spaced(name, 8);
                simFields.add(new SimField(sim, use, number, name));
            }
            TextView result = style.text(pairError, 14, style.warning, true);
            action("Подключить телефон", true, () -> pair(new ArrayList<>(simFields), result));
            spaced(result, 10);
        }
        action("Вернуться к QR-коду", false, () -> {
            if (pairing) return;
            code = "";
            pairError = "";
            show();
        });
    }

    private void pair(ArrayList<SimField> fields, TextView result) {
        if (pairing) return;
        try {
            JSONArray sims = new JSONArray();
            for (SimField field : fields) if (field.use.isChecked()) {
                String number = SmsRelay.number(field.number.getText().toString());
                String real = SmsRelay.knownNumber(this, field.sim);
                if (number.isEmpty() || (!real.isEmpty() && !number.equals(real))) {
                    field.number.setError("Укажите фактический номер выбранной SIM."); return;
                }
                sims.put(new JSONObject().put("slot",field.sim.getSubscriptionId()).put("number",number)
                    .put("name",field.name.getText().toString()));
            }
            if (sims.length() == 0) { result.setText("Отметьте рабочую SIM."); return; }
            pairing = true;
            pairError = "";
            result.setTextColor(style.accent);
            result.setText("Привязываем телефон…");
            if (deviceKey.isEmpty()) {
                byte[] key = new byte[32];
                new SecureRandom().nextBytes(key);
                deviceKey = Base64.encodeToString(key, Base64.NO_PADDING | Base64.NO_WRAP | Base64.URL_SAFE);
            }
            JSONObject request = new JSONObject().put("code",code).put("credential",deviceKey)
                .put("label",Build.MANUFACTURER+" "+Build.MODEL).put("sims",sims);
            network.execute(() -> {
                try {
                    JSONObject session = SmsRelay.request("pair", "", request);
                    if (!SmsRelay.setSession(this, session)) throw new IllegalStateException();
                    SmsRelay.status(this, "Подключаемся к BeChat…");
                    runOnUiThread(() -> {
                        if (isDestroyed()) return;
                        pairing = false; code = ""; deviceKey = ""; show(); startRelay();
                        if (Build.VERSION.SDK_INT >= 33 && !SmsRelay.permitted(this,Manifest.permission.POST_NOTIFICATIONS))
                            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},NOTICES);
                    });
                } catch (Exception error) {
                    runOnUiThread(() -> {
                        pairing=false;
                        pairError = error instanceof SmsRelay.HttpError ? error.getMessage() : "Проверьте интернет на телефоне и попробуйте ещё раз.";
                        result.setTextColor(style.warning);
                        result.setText(pairError);
                    });
                }
            });
        } catch (Exception error) {
            pairing = false;
            result.setTextColor(style.warning);
            result.setText("Проверьте выбранные SIM.");
        }
    }

    private void connected(JSONObject session) {
        heading("Корпоративный канал", "Телефон подключён", "Оставьте телефон включённым, с интернетом и мобильной связью.");
        status = style.text("", 16, style.accent, true);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        spaced(status, 18);
        updateStatus();
        JSONArray sims = session.optJSONArray("sims");
        if (sims != null) for (int i = 0; i < sims.length(); i++) {
            JSONObject sim = sims.optJSONObject(i);
            if (sim == null) continue;
            rule(18);
            spaced(style.text(sim.optString("number"), 22, style.ink, true), 16);
            String name = sim.optString("name");
            if (!name.isEmpty()) spaced(style.text(name, 14, style.muted, false), 5);
        }
        rule(18);
        spaced(style.text("Доступ сотрудников к переписке настраивается в BeQuick.", 14, style.muted, false), 18);
        action(SmsRelay.active(this) ? "Поставить на паузу" : "Возобновить", !SmsRelay.active(this), () -> {
            boolean active = !SmsRelay.active(this);
            SmsRelay.active(this, active);
            if (active) {
                SmsRelay.status(this, "Подключаемся к BeChat…");
                startRelay();
            } else stopService(new Intent(this, RelayService.class));
            show();
        });
    }

    private void updateStatus() {
        boolean active = SmsRelay.active(this);
        String current = active ? SmsRelay.status(this) : "На паузе";
        if (!current.contentEquals(status.getText())) {
            status.setText(current);
            status.setTextColor("На связи с BeChat".equals(current) ? style.success : style.accent);
        }
    }

    private void startRelay() {
        try { startForegroundService(new Intent(this, RelayService.class)); }
        catch (RuntimeException error) { SmsRelay.status(this, "Откройте приложение, чтобы возобновить связь"); }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] result) {
        super.onRequestPermissionsResult(requestCode, permissions, result);
        if (requestCode == CAMERA) {
            cameraDenied = !SmsRelay.permitted(this, Manifest.permission.CAMERA);
            if (cameraDenied) {
                manualOpen = true;
                show();
            } else launchScanner();
        }
        if (requestCode == SIM) {
            getPreferences(MODE_PRIVATE).edit().putLong(REQUESTED_SIM, installTime()).apply();
            if (allowedToRelay()) SmsRelay.status(this, "Подключаемся к BeChat…");
            show();
            if (allowedToRelay() && SmsRelay.session(this) != null && SmsRelay.active(this)) startRelay();
        }
    }
}
