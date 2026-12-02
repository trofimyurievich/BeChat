package ru.onbequick.bechat.sms;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.net.Uri;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

final class SmsRelay {
    static final String[] SIM_PERMISSIONS = {
        Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_PHONE_NUMBERS,
        Manifest.permission.SEND_SMS, Manifest.permission.RECEIVE_SMS
    };
    private static final String KEY = "bechat-sms-pairing";
    private static Store store;

    static synchronized Store store(Context context) {
        if (store == null) store = new Store(context.getApplicationContext());
        return store;
    }

    static boolean permitted(Context context, String permission) {
        return context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    static boolean smsAllowed(Context context) {
        return permitted(context, Manifest.permission.SEND_SMS) && permitted(context, Manifest.permission.RECEIVE_SMS);
    }

    static List<SubscriptionInfo> subscriptions(Context context) {
        if (!permitted(context, Manifest.permission.READ_PHONE_STATE)) return Collections.emptyList();
        try {
            List<SubscriptionInfo> sims = context.getSystemService(SubscriptionManager.class).getActiveSubscriptionInfoList();
            return sims == null ? Collections.emptyList() : sims;
        } catch (RuntimeException error) { return Collections.emptyList(); }
    }

    @SuppressWarnings("deprecation")
    static String knownNumber(Context context, SubscriptionInfo sim) {
        if (!permitted(context, Manifest.permission.READ_PHONE_NUMBERS)) return "";
        try {
            String number = Build.VERSION.SDK_INT >= 33
                ? context.getSystemService(SubscriptionManager.class).getPhoneNumber(sim.getSubscriptionId()) : sim.getNumber();
            return number(number);
        } catch (RuntimeException error) { return ""; }
    }

    static String number(String input) {
        String s = input == null ? "" : input.trim().replaceAll("[ ()\t-]", "");
        if (s.matches("8\\d{10}")) s = "7" + s.substring(1);
        if (s.startsWith("00")) s = s.substring(2);
        if (s.startsWith("+")) s = s.substring(1);
        return s.matches("[1-9]\\d{6,14}") ? "+" + s : "";
    }

    static boolean forwardable(String text) {
        String words = text.trim().toLowerCase(Locale.ROOT);
        return !words.isEmpty() && words.length() <= 16384 && !words.matches("[0-9 -]{4,10}") &&
            !words.matches("(?s).*(код подтверждения|код для входа|одноразовый (код|пароль)|verification code|one.time password|никому не сообщайте код).*");
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("relay", Context.MODE_PRIVATE);
    }

    private static SecretKey key() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        SecretKey existing = (SecretKey) keys.getKey(KEY, null);
        if (existing != null) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    static synchronized boolean setSession(Context context, JSONObject session) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        String data = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "." +
            Base64.encodeToString(cipher.doFinal(session.toString().getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        return prefs(context).edit().putString("session", data).putBoolean("active", true).commit();
    }

    static synchronized JSONObject session(Context context) {
        String data = prefs(context).getString("session", "");
        if (data.isEmpty()) return null;
        try {
            String[] parts = data.split("\\.", 2);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
            return new JSONObject(new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
        } catch (Exception error) { return null; }
    }

    static boolean active(Context context) { return prefs(context).getBoolean("active", false); }
    static void active(Context context, boolean active) { prefs(context).edit().putBoolean("active", active).apply(); }
    static synchronized void revoked(Context context) {
        prefs(context).edit().remove("session").putBoolean("active", false).apply();
        store(context).clearEvents();
    }
    static void status(Context context, String value) { prefs(context).edit().putString("status", value).apply(); }
    static String status(Context context) { return prefs(context).getString("status", "Подключаемся к BeChat…"); }

    static final class HttpError extends IOException {
        final int status;
        HttpError(int status, String message) { super(message); this.status = status; }
    }

    static JSONObject request(String action, String credential, JSONObject input) throws IOException, JSONException {
        HttpsURLConnection http = (HttpsURLConnection) new URL(BuildConfig.ORIGIN + "/sms-device/" + action).openConnection();
        http.setInstanceFollowRedirects(false);
        http.setConnectTimeout(12000);
        http.setReadTimeout(18000);
        http.setRequestMethod("POST");
        http.setDoOutput(true);
        http.setRequestProperty("Content-Type", "application/json");
        if (!credential.isEmpty()) http.setRequestProperty("Authorization", "Bearer " + credential);
        byte[] body = input.toString().getBytes(StandardCharsets.UTF_8);
        http.setFixedLengthStreamingMode(body.length);
        try {
            try (java.io.OutputStream stream = http.getOutputStream()) { stream.write(body); }
            int status = http.getResponseCode();
            boolean ok = status >= 200 && status < 300;
            JSONObject output;
            try (InputStream stream = ok ? http.getInputStream() : http.getErrorStream();
                 ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
                if (stream != null) {
                    byte[] chunk = new byte[4096];
                    for (int size; (size = stream.read(chunk)) != -1;) {
                        if (buffer.size() + size > 200000) throw new IOException("Слишком большой ответ BeChat.");
                        buffer.write(chunk, 0, size);
                    }
                }
                try { output = new JSONObject(buffer.toString("UTF-8")); }
                catch (JSONException error) {
                    if (ok) throw error;
                    throw new HttpError(status, "BeChat временно недоступен.");
                }
            }
            if (!ok) throw new HttpError(status, output.optString("error", "Не удалось связаться с BeChat."));
            return output;
        } finally { http.disconnect(); }
    }

    @SuppressWarnings("deprecation")
    static void dispatch(Context context, JSONObject job) throws JSONException {
        String id = job.getString("id"), route = job.getString("route");
        Store journal = store(context);
        String to = number(job.getString("to")), text = job.getString("text");
        int slot = job.getInt("slot");
        if (!id.matches("[A-Za-z0-9_-]{8,120}") || !route.matches("[a-f0-9-]{36}")) return;
        if (subscriptions(context).stream().noneMatch(sim -> sim.getSubscriptionId() == slot)) return;
        if (to.isEmpty() || text.isEmpty() || !smsAllowed(context)) {
            journal.reject(id, route);
            return;
        }
        try {
            SmsManager manager = Build.VERSION.SDK_INT >= 31 ?
                context.getSystemService(SmsManager.class).createForSubscriptionId(slot) : SmsManager.getSmsManagerForSubscriptionId(slot);
            ArrayList<String> parts = manager.divideMessage(text);
            ArrayList<PendingIntent> sent = new ArrayList<>(), delivered = new ArrayList<>();
            for (int i = 0; i < parts.size(); i++) {
                sent.add(receipt(context, id, "sent", i));
                delivered.add(receipt(context, id, "delivered", i));
            }
            // Persist first. If Android is killed during handoff, the same network job can never send twice.
            if (!journal.begin(id, route, parts.size())) return;
            try {
                if (parts.size() == 1) manager.sendTextMessage(to, null, parts.get(0), sent.get(0), delivered.get(0));
                else manager.sendMultipartTextMessage(to, null, parts, sent, delivered);
            } catch (IllegalArgumentException | SecurityException error) {
                journal.event("failed", id, route);
            } catch (RuntimeException error) {
                journal.event("unknown", id, route);
            }
        } catch (RuntimeException error) {
            journal.reject(id, route);
        }
    }

    private static PendingIntent receipt(Context context, String id, String state, int part) {
        Intent intent = new Intent(context, ReceiptReceiver.class).setData(
            Uri.parse("bechat-receipt://message/" + id + "/" + state + "/" + part));
        // Android's radio service adds delivery-report PDU only to a mutable PendingIntent.
        int flags = state.equals("delivered") ? (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0)
            : PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, 0, intent, flags);
    }

    static final class Store extends SQLiteOpenHelper {
        Store(Context context) { super(context, "sms-relay.db", null, 1); }
        @Override public void onCreate(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE outbox(id TEXT PRIMARY KEY, route TEXT NOT NULL, parts INTEGER NOT NULL, at INTEGER NOT NULL)");
            db.execSQL("CREATE TABLE receipts(id TEXT NOT NULL, kind TEXT NOT NULL, part INTEGER NOT NULL, ok INTEGER NOT NULL, PRIMARY KEY(id,kind,part))");
            db.execSQL("CREATE TABLE events(id TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL)");
        }
        @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {}

        synchronized boolean begin(String id, String route, int parts) {
            ContentValues row = new ContentValues();
            row.put("id", id); row.put("route", route); row.put("parts", parts); row.put("at", System.currentTimeMillis());
            return getWritableDatabase().insertWithOnConflict("outbox", null, row, SQLiteDatabase.CONFLICT_IGNORE) != -1;
        }

        synchronized void reject(String id, String route) throws JSONException {
            if (begin(id, route, 0)) event("failed", id, route);
        }

        synchronized void event(String type, String id, String route) throws JSONException {
            record(new JSONObject().put("type", type).put("id", id).put("route", route));
        }

        synchronized void record(JSONObject data) throws JSONException {
            String id = UUID.randomUUID().toString();
            ContentValues row = new ContentValues();
            row.put("id", id); row.put("data", data.put("event", id).toString()); row.put("at", System.currentTimeMillis());
            getWritableDatabase().insertOrThrow("events", null, row);
        }

        synchronized void receipt(String id, String kind, int part, boolean success) throws JSONException {
            SQLiteDatabase db = getWritableDatabase();
            db.beginTransaction();
            try (Cursor outgoing = db.rawQuery("SELECT route,parts FROM outbox WHERE id=?", new String[]{id})) {
                if (outgoing.moveToFirst() && part >= 0 && part < outgoing.getInt(1)) {
                    ContentValues row = new ContentValues();
                    row.put("id", id); row.put("kind", kind); row.put("part", part); row.put("ok", success ? 1 : 0);
                    if (db.insertWithOnConflict("receipts", null, row, SQLiteDatabase.CONFLICT_IGNORE) != -1) {
                        try (Cursor totals = db.rawQuery("SELECT count(*),sum(ok) FROM receipts WHERE id=? AND kind=?", new String[]{id,kind})) {
                            if (totals.moveToFirst() && totals.getInt(0) == outgoing.getInt(1)) {
                                int ok = totals.getInt(1);
                                if (ok == outgoing.getInt(1)) event(kind, id, outgoing.getString(0));
                                else if (kind.equals("sent")) event(ok == 0 ? "failed" : "unknown", id, outgoing.getString(0));
                            }
                        }
                    }
                }
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
        }

        synchronized JSONArray pending() throws JSONException {
            long cutoff = System.currentTimeMillis() - 7L * 86400000L;
            SQLiteDatabase db = getWritableDatabase();
            db.delete("events", "at<?", new String[]{Long.toString(cutoff)});
            db.execSQL("DELETE FROM receipts WHERE id IN (SELECT id FROM outbox WHERE at<?)", new Object[]{cutoff});
            db.delete("outbox", "at<?", new String[]{Long.toString(cutoff)});
            JSONArray result = new JSONArray();
            int bytes = 0;
            try (Cursor cursor = db.rawQuery("SELECT data FROM events ORDER BY rowid LIMIT 20", null)) {
                while (cursor.moveToNext()) {
                    String payload = cursor.getString(0);
                    bytes += payload.getBytes(StandardCharsets.UTF_8).length + 1;
                    if (bytes > 160000) break;
                    result.put(new JSONObject(payload));
                }
            }
            return result;
        }

        synchronized void acknowledge(JSONArray ids) {
            SQLiteDatabase db = getWritableDatabase();
            for (int i = 0; i < ids.length(); i++) db.delete("events", "id=?", new String[]{ids.optString(i)});
        }

        synchronized void clearEvents() { getWritableDatabase().delete("events", null, null); }
    }
}
