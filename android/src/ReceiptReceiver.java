package ru.onbequick.bechat.sms;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.telephony.SmsMessage;
import java.util.List;

public final class ReceiptReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        Uri key = intent.getData();
        if (key == null || !"bechat-receipt".equals(key.getScheme())) return;
        List<String> fields = key.getPathSegments();
        if (fields.size() != 3 || (!fields.get(1).equals("sent") && !fields.get(1).equals("delivered"))) return;
        try {
            boolean success = getResultCode() == Activity.RESULT_OK;
            if (success && fields.get(1).equals("delivered")) {
                byte[] pdu = intent.getByteArrayExtra("pdu");
                String format = intent.getStringExtra("format");
                // A network may report a failed or provisional delivery using the same callback.
                SmsMessage report = pdu == null ? null : SmsMessage.createFromPdu(pdu, format == null ? "3gpp" : format);
                if (report == null || !report.isStatusReportMessage() || report.getStatus() != 0) return;
            }
            SmsRelay.store(context).receipt(fields.get(0), fields.get(1), Integer.parseInt(fields.get(2)), success);
        } catch (Exception ignored) {}
    }
}
