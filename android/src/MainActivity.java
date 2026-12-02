package ru.onbequick.bechat.sms;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.telephony.SubscriptionInfo;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

@SuppressWarnings("deprecation")
public final class MainActivity extends Activity {
    private static final int CAPTURE=5, CAMERA=6, SIM=7, NOTICES=8;
    private static final int NIGHT=0xFF0C142B, INK=0xFFECF1FF, MUTED=0xFFB2BEDD, ACCENT=0xFFB9C9FF;
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private LinearLayout layout;
    private TextView status;
    private String code = "";
    private String deviceKey = "";
    private boolean pairing;
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (status != null) {
                if (SmsRelay.session(MainActivity.this) == null) show();
                else status.setText(SmsRelay.active(MainActivity.this) ? SmsRelay.status(MainActivity.this) : "На паузе");
            }
            ui.postDelayed(this, 2500);
        }
    };

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (saved != null) {
            code = saved.getString("code", "");
            deviceKey = saved.getString("deviceKey", "");
        }
        show();
    }

    @Override public void onResume() {
        super.onResume();
        if (SmsRelay.session(this) != null && SmsRelay.active(this)) startRelay();
        ui.post(tick);
    }
    @Override public void onPause() { ui.removeCallbacks(tick); super.onPause(); }
    @Override public void onDestroy() { network.shutdown(); super.onDestroy(); }
    @Override public void onSaveInstanceState(Bundle bundle) {
        bundle.putString("code", code);
        bundle.putString("deviceKey", deviceKey);
        super.onSaveInstanceState(bundle);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void spaced(android.view.View view, int margin) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2); p.topMargin = dp(margin);
        layout.addView(view,p);
    }
    private TextView title(String text, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(text); view.setTextColor(color); view.setTextSize(size); view.setLineSpacing(dp(2), 1f);
        if (bold) view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return view;
    }
    private Button action(String text, boolean primary, Runnable fn) {
        Button button = new Button(this);
        button.setAllCaps(false); button.setText(text); button.setTextSize(16); button.setMinHeight(dp(52));
        button.setTextColor(primary ? NIGHT : ACCENT);
        GradientDrawable shade = new GradientDrawable();
        shade.setColor(primary ? ACCENT : 0xFF182750); shade.setCornerRadius(dp(12));
        button.setBackground(new android.graphics.drawable.RippleDrawable(ColorStateList.valueOf(0x2F6287FF),shade,null));
        button.setOnClickListener(v -> fn.run());
        spaced(button, 12);
        return button;
    }
    private EditText field(String hint, int inputType) {
        EditText view = new EditText(this);
        view.setTextColor(INK); view.setHintTextColor(MUTED); view.setHint(hint); view.setTextSize(16);
        view.setSingleLine(true); view.setInputType(inputType); view.setMinHeight(dp(50));
        view.setBackgroundTintList(ColorStateList.valueOf(0xFF526792));
        return view;
    }

    private void show() {
        status = null;
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true); scroll.setBackgroundColor(NIGHT);
        layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL); layout.setGravity(Gravity.CENTER_VERTICAL);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            layout.setPadding(dp(26) + insets.getSystemWindowInsetLeft(), dp(28) + insets.getSystemWindowInsetTop(),
                dp(26) + insets.getSystemWindowInsetRight(), dp(28) + insets.getSystemWindowInsetBottom());
            return insets;
        });
        scroll.addView(layout, new ScrollView.LayoutParams(-1,-2));
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.ic_bechat);
        layout.addView(mark, new LinearLayout.LayoutParams(dp(54), dp(54)));
        JSONObject session = SmsRelay.session(this);
        if (session != null) connected(session);
        else if (!code.isEmpty()) chooseSim();
        else scan();
        setContentView(scroll);
    }

    private void scan() {
        spaced(title("BeChat SMS", 35, INK, true), 18);
        spaced(title("Подключите телефон с рабочей SIM-картой. SMS из сделок будут уходить с её номера.", 17, MUTED, false), 12);
        spaced(title("В BeQuick откройте «Настройки → Корпоративные каналы BeChat → SMS» и нажмите «Подключить телефон».", 15, MUTED, false), 17);
        action("Отсканировать QR-код", true, () -> {
            if (SmsRelay.permitted(this, Manifest.permission.CAMERA)) launchScanner();
            else requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
        });
        EditText entered = field("Одноразовый код", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        spaced(entered, 18);
        action("Подключиться по коду", false, () -> {
            String value = entered.getText().toString().trim().replaceFirst("^bechat-sms:", "");
            if (!value.matches("[A-Za-z0-9_-]{43}")) entered.setError("Скопируйте код из BeQuick целиком.");
            else accept(value);
        });
    }

    private void launchScanner() { startActivityForResult(new Intent(this, ScanActivity.class), CAPTURE); }
    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode,resultCode,data);
        if (requestCode == CAPTURE && resultCode == RESULT_OK && data != null) accept(data.getStringExtra("code"));
    }
    private void accept(String value) {
        if (value == null) return;
        if (!value.equals(code)) deviceKey = "";
        code = value; show();
        if (!SmsRelay.smsAllowed(this) || !SmsRelay.permitted(this, Manifest.permission.READ_PHONE_STATE))
            requestPermissions(SmsRelay.SIM_PERMISSIONS, SIM);
    }

    private static final class SimField {
        final SubscriptionInfo sim;
        final CheckBox use;
        final EditText number, name;
        SimField(SubscriptionInfo sim, CheckBox use, EditText number, EditText name) {
            this.sim=sim; this.use=use; this.number=number; this.name=name;
        }
    }

    private void chooseSim() {
        spaced(title("Рабочие SIM-карты", 30, INK, true), 18);
        spaced(title("Отметьте SIM для BeChat. Проверьте номер: его увидят в настройках сотрудники.", 16, MUTED, false), 10);
        java.util.List<SubscriptionInfo> subscriptions = SmsRelay.subscriptions(this);
        if (!SmsRelay.smsAllowed(this) || !SmsRelay.permitted(this, Manifest.permission.READ_PHONE_STATE)) {
            spaced(title("Разрешите приложению видеть SIM-карты, отправлять и получать SMS.", 15, ACCENT, false), 18);
            action("Разрешить доступ к SIM и SMS", true, () -> requestPermissions(SmsRelay.SIM_PERMISSIONS,SIM));
        } else if (subscriptions.isEmpty()) {
            spaced(title("Активных SIM-карт нет. Проверьте SIM в настройках Android.", 15, ACCENT, false), 15);
            action("Обновить список", false, this::show);
        } else {
            ArrayList<SimField> fields = new ArrayList<>();
            for (SubscriptionInfo sim : subscriptions) {
                CheckBox use = new CheckBox(this);
                use.setText("SIM " + (sim.getSimSlotIndex()+1) + " · " + sim.getDisplayName()); use.setTextColor(INK); use.setTextSize(16);
                use.setChecked(subscriptions.size() == 1); spaced(use,14);
                EditText number = field("Номер, например +7 999 …", InputType.TYPE_CLASS_PHONE);
                number.setText(SmsRelay.knownNumber(this,sim));
                EditText name = field("Название для сотрудников", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
                number.setEnabled(use.isChecked()); name.setEnabled(use.isChecked());
                use.setOnCheckedChangeListener((control, value) -> { number.setEnabled(value); name.setEnabled(value); });
                spaced(number,0); spaced(name,0);
                fields.add(new SimField(sim,use,number,name));
            }
            TextView result = title("",15,ACCENT,false);
            action("Подтвердить подключение", true, () -> pair(fields,result));
            spaced(result,6);
        }
        action("Вернуться к QR-коду", false, () -> { if (!pairing) { code = ""; show(); } });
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
                    runOnUiThread(() -> {
                        if (isDestroyed()) return;
                        pairing = false; code = ""; deviceKey = ""; show(); startRelay();
                        if (Build.VERSION.SDK_INT >= 33 && !SmsRelay.permitted(this,Manifest.permission.POST_NOTIFICATIONS))
                            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},NOTICES);
                    });
                } catch (Exception error) {
                    runOnUiThread(() -> {
                        pairing=false;
                        result.setText(error instanceof SmsRelay.HttpError ? error.getMessage() : "Проверьте интернет на телефоне и попробуйте ещё раз.");
                    });
                }
            });
        } catch (Exception error) { pairing = false; result.setText("Проверьте выбранные SIM."); }
    }

    private void connected(JSONObject session) {
        spaced(title("Телефон подключён", 32, INK, true),18);
        status = title(SmsRelay.active(this) ? SmsRelay.status(this) : "На паузе", 16, ACCENT, true);
        spaced(status,10);
        JSONArray sims = session.optJSONArray("sims");
        if (sims != null) for (int i = 0; i < sims.length(); i++) {
            JSONObject sim = sims.optJSONObject(i);
            if (sim != null) spaced(title(sim.optString("number"),20,INK,true),15);
        }
        spaced(title("Оставьте телефон включённым и подключённым к интернету. Доступ к номеру выдаётся в настройках BeQuick.",15,MUTED,false),18);
        action(SmsRelay.active(this) ? "Поставить на паузу" : "Возобновить", true, () -> {
            boolean active = !SmsRelay.active(this);
            SmsRelay.active(this,active);
            if (active) startRelay();
            else stopService(new Intent(this,RelayService.class));
            show();
        });
        if (!SmsRelay.smsAllowed(this)) action("Разрешить работу с SMS", false, () -> requestPermissions(SmsRelay.SIM_PERMISSIONS,SIM));
    }

    private void startRelay() {
        try { startForegroundService(new Intent(this,RelayService.class)); }
        catch (RuntimeException error) { SmsRelay.status(this,"Откройте приложение, чтобы возобновить связь"); }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] result) {
        super.onRequestPermissionsResult(requestCode,permissions,result);
        if (requestCode == CAMERA && SmsRelay.permitted(this,Manifest.permission.CAMERA)) launchScanner();
        if (requestCode == SIM) show();
    }
}
