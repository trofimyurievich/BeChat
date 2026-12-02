package ru.onbequick.bechat.sms;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import android.telephony.SubscriptionInfo;
import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;

public final class SmsReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
        JSONObject session = SmsRelay.session(context);
        if (session == null) return;
        try {
            List<SubscriptionInfo> subscriptions = SmsRelay.subscriptions(context);
            int current = intent.getIntExtra("android.telephony.extra.SUBSCRIPTION_INDEX", intent.getIntExtra("subscription", -1));
            if (current < 0 && subscriptions.size() == 1) current = subscriptions.get(0).getSubscriptionId();
            JSONArray sims = session.getJSONArray("sims");
            JSONObject linked = null;
            for (int i = 0; i < sims.length(); i++) {
                JSONObject sim = sims.getJSONObject(i);
                if (sim.getInt("slot") == current) linked = sim;
            }
            if (linked == null) return;
            boolean present = false;
            for (SubscriptionInfo sim : subscriptions) if (sim.getSubscriptionId() == current) {
                String actual = SmsRelay.knownNumber(context, sim);
                present = actual.isEmpty() || actual.equals(linked.getString("number"));
            }
            if (!present) return;
            SmsMessage[] parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
            if (parts == null || parts.length == 0 || parts[0] == null) return;
            String from = SmsRelay.number(parts[0].getOriginatingAddress());
            if (from.isEmpty()) return;
            StringBuilder body = new StringBuilder();
            for (SmsMessage part : parts) {
                if (part == null || part.getMessageBody() == null || !from.equals(SmsRelay.number(part.getOriginatingAddress()))) return;
                body.append(part.getMessageBody());
            }
            String text = body.toString();
            if (!SmsRelay.forwardable(text)) return;
            long at = parts[0].getTimestampMillis();
            String route = linked.getString("id");
            byte[] fingerprint = MessageDigest.getInstance("SHA-256").digest((route + "/" + from + "/" + at + "/" + text).getBytes(StandardCharsets.UTF_8));
            StringBuilder remote = new StringBuilder(64);
            for (byte value : fingerprint) remote.append(Character.forDigit((value >>> 4) & 15, 16)).append(Character.forDigit(value & 15, 16));
            SmsRelay.store(context).record(new JSONObject().put("type", "incoming").put("id", remote.toString()).put("route", route)
                .put("from", from).put("text", text).put("at", at));
        } catch (Exception ignored) {
            // A malformed broadcast stays in the handset's system SMS inbox.
        }
    }
}
