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
import java.util.Calendar;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

final class SmsRelay {
    private static final String KEY = "bechat-sms-pairing";
    private static Store store;

    static synchronized Store store(Context context) {
        if (store == null) store = new Store(context.getApplicationContext());
        return store;
    }

    static boolean permitted(Context context, String permission) {
        return context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    static final class Access {
        final boolean send, receive, phone;
        Access(Context context) {
            send = permitted(context, Manifest.permission.SEND_SMS);
            receive = permitted(context, Manifest.permission.RECEIVE_SMS);
            phone = permitted(context, Manifest.permission.READ_PHONE_STATE);
        }
        boolean sms() { return send && receive; }
        boolean ready() { return sms() && phone; }
        String missing() {
            if (!send && !receive) return "Нет доступа к отправке и приёму SMS";
            if (!send) return "Нет доступа к отправке SMS";
            if (!receive) return "Нет доступа к приёму SMS";
            return phone ? "" : "Нет доступа к телефону для выбора SIM";
        }
    }

    static boolean matches(Context context, SubscriptionInfo sim, JSONObject linked) {
        if (sim.getSubscriptionId() != linked.optInt("slot",-1)) return false;
        String current = knownNumber(context, sim);
        return current.isEmpty() || current.equals(linked.optString("number"));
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
    static void dispatch(Context context, JSONObject job, JSONArray linkedSims) throws JSONException {
        String id = job.getString("id"), route = job.getString("route");
        Store journal = store(context);
        String to = number(job.getString("to")), text = job.getString("text");
        int slot = job.getInt("slot");
        if (!id.matches("[A-Za-z0-9_-]{8,120}") || !route.matches("[a-f0-9-]{36}")) return;
        if (!active(context) || !new Access(context).ready()) return;
        boolean available = false;
        for (SubscriptionInfo sim : subscriptions(context)) {
            if (sim.getSubscriptionId() != slot) continue;
            for (int i = 0; i < linkedSims.length(); i++) {
                JSONObject linked = linkedSims.getJSONObject(i);
                if (route.equals(linked.optString("id")) && matches(context, sim, linked)) available = true;
            }
        }
        if (!available) return;
        if (to.isEmpty() || text.isEmpty()) {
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
        Store(Context context) { super(context, "sms-relay.db", null, 2); }
        @Override public void onCreate(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE outbox(id TEXT PRIMARY KEY, route TEXT NOT NULL, parts INTEGER NOT NULL, at INTEGER NOT NULL)");
            db.execSQL("CREATE TABLE receipts(id TEXT NOT NULL, kind TEXT NOT NULL, part INTEGER NOT NULL, ok INTEGER NOT NULL, PRIMARY KEY(id,kind,part))");
            db.execSQL("CREATE TABLE events(id TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL)");
            createActivityTable(db);
        }
        @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
            if (oldVersion < 2) {
                createActivityTable(db);
                try (Cursor pending = db.rawQuery("SELECT data,at FROM events", null)) {
                    while (pending.moveToNext()) {
                        try { countActivity(db, new JSONObject(pending.getString(0)), pending.getLong(1)); }
                        catch (JSONException ignored) {}
                    }
                }
                db.execSQL("INSERT OR IGNORE INTO sms_activity(id,route,direction,at) " +
                    "SELECT o.id,o.route,'out',o.at FROM outbox o JOIN receipts r ON r.id=o.id " +
                    "WHERE o.parts>0 AND r.kind IN ('sent','delivered') " +
                    "GROUP BY o.id,r.kind HAVING sum(r.ok)=o.parts");
            }
        }

        private void createActivityTable(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE sms_activity(id TEXT NOT NULL,route TEXT NOT NULL,direction TEXT NOT NULL," +
                "at INTEGER NOT NULL,PRIMARY KEY(id,direction))");
            db.execSQL("CREATE INDEX sms_activity_day ON sms_activity(at)");
        }

        private void countActivity(SQLiteDatabase db, JSONObject data, long at) {
            String type = data.optString("type"), route = data.optString("route"), id = data.optString("id");
            boolean incoming = type.equals("incoming");
            if (id.isEmpty() || route.isEmpty() || !(incoming || type.equals("sent") || type.equals("delivered"))) return;
            ContentValues row = new ContentValues();
            row.put("id", id); row.put("route", route); row.put("direction", incoming ? "in" : "out"); row.put("at", at);
            db.insertWithOnConflict("sms_activity", null, row, SQLiteDatabase.CONFLICT_IGNORE);
        }

        synchronized int[] today(JSONArray sims) {
            Calendar day = Calendar.getInstance();
            day.set(Calendar.HOUR_OF_DAY, 0);
            day.set(Calendar.MINUTE, 0);
            day.set(Calendar.SECOND, 0);
            day.set(Calendar.MILLISECOND, 0);
            String start = Long.toString(day.getTimeInMillis());
            day.add(Calendar.DAY_OF_MONTH, 1);
            String end = Long.toString(day.getTimeInMillis());
            int sent = 0, received = 0;
            SQLiteDatabase db = getReadableDatabase();
            for (int i = 0; i < sims.length(); i++) {
                JSONObject sim = sims.optJSONObject(i);
                if (sim == null) continue;
                try (Cursor rows = db.rawQuery(
                    "SELECT direction,count(*) FROM sms_activity WHERE route=? AND at>=? AND at<? GROUP BY direction",
                    new String[]{sim.optString("id"), start, end})) {
                    while (rows.moveToNext()) {
                        if ("out".equals(rows.getString(0))) sent += rows.getInt(1);
                        else received += rows.getInt(1);
                    }
                }
            }
            return new int[]{sent,received};
        }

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
            long at = System.currentTimeMillis();
            ContentValues row = new ContentValues();
            row.put("id", id); row.put("data", data.put("event", id).toString()); row.put("at", at);
            SQLiteDatabase db = getWritableDatabase();
            db.beginTransaction();
            try {
                db.insertOrThrow("events", null, row);
                countActivity(db, data, at);
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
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
            db.delete("sms_activity", "at<?", new String[]{Long.toString(cutoff)});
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

        synchronized void acknowledge(JSONArray ids, JSONArray batch) throws JSONException {
            SQLiteDatabase db = getWritableDatabase();
            db.beginTransaction();
            try {
                for (int i = 0; i < ids.length(); i++) db.delete("events", "id=?", new String[]{ids.optString(i)});
                // Rotate a lookup window, not the whole batch, or the same five CRM
                // misses would be retried forever. Keep original timestamps for expiry.
                int rotated = 0;
                for (int i = 0; i < batch.length() && rotated < 5; i++) {
                    JSONObject event = batch.getJSONObject(i);
                    if (!"incoming".equals(event.optString("type"))) continue;
                    try (android.database.sqlite.SQLiteStatement move = db.compileStatement(
                            "UPDATE events SET rowid=(SELECT max(rowid)+1 FROM events) WHERE id=?")) {
                        move.bindString(1, event.getString("event"));
                        rotated += move.executeUpdateDelete();
                    }
                }
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
        }

        synchronized void clearEvents() { getWritableDatabase().delete("events", null, null); }
    }
}
