package ru.onbequick.bechat.sms;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.IBinder;
import android.telephony.SubscriptionInfo;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public final class RelayService extends Service {
    private static final String CHANNEL = "sms-device";
    private static final int NOTICE = 1;
    private ScheduledExecutorService worker;

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(NOTICE, notification("Подключаемся к BeChat"));
        if (worker == null) {
            worker = Executors.newSingleThreadScheduledExecutor();
            worker.scheduleWithFixedDelay(this::sync, 0, 5, TimeUnit.SECONDS);
        }
        return START_STICKY;
    }

    private Notification notification(String status) {
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel(CHANNEL, "Работа SMS на телефоне", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("BeChat SMS").setContentText(status).setContentIntent(open).setOngoing(true)
            .setVisibility(Notification.VISIBILITY_SECRET).setOnlyAlertOnce(true).build();
    }

    private void updateStatus(String status) {
        if (status.equals(SmsRelay.status(this))) return;
        SmsRelay.status(this, status);
        getSystemService(NotificationManager.class).notify(NOTICE, notification(status));
    }

    private void sync() {
        JSONObject session = SmsRelay.session(this);
        if (session == null || !SmsRelay.active(this)) { stopSelf(); return; }
        try {
            JSONArray slots = new JSONArray();
            JSONArray sims = session.getJSONArray("sims");
            if (SmsRelay.smsAllowed(this)) {
                for (SubscriptionInfo sim : SmsRelay.subscriptions(this)) {
                    for (int i = 0; i < sims.length(); i++) {
                        JSONObject linked = sims.getJSONObject(i);
                        if (linked.getInt("slot") != sim.getSubscriptionId()) continue;
                        String current = SmsRelay.knownNumber(this, sim);
                        if (current.isEmpty() || current.equals(linked.getString("number"))) slots.put(sim.getSubscriptionId());
                    }
                }
            }
            SmsRelay.Store store = SmsRelay.store(this);
            JSONObject reply = SmsRelay.request("sync", session.getString("credential"),
                new JSONObject().put("slots", slots).put("events", store.pending()));
            store.acknowledge(reply.getJSONArray("acknowledged"));
            if (!SmsRelay.active(this)) { stopSelf(); return; }
            JSONArray jobs = reply.getJSONArray("jobs");
            for (int i = 0; i < jobs.length(); i++) SmsRelay.dispatch(this, jobs.getJSONObject(i));
            updateStatus(slots.length() == 0 ? "Проверьте SIM-карту и разрешения SMS" : "На связи с BeChat");
        } catch (SmsRelay.HttpError error) {
            if (error.status == 401) {
                SmsRelay.revoked(this);
                updateStatus("Телефон отключён в BeQuick");
                stopSelf();
            } else updateStatus("Нет связи с BeChat. Повторяем подключение");
        } catch (Exception error) {
            updateStatus("Нет связи с BeChat. Повторяем подключение");
        }
    }

    @Override public void onDestroy() {
        if (worker != null) worker.shutdownNow();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    public static final class AfterBoot extends BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            if (Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) && SmsRelay.active(context) && SmsRelay.session(context) != null) {
                try { context.startForegroundService(new Intent(context, RelayService.class)); }
                catch (RuntimeException error) { SmsRelay.status(context, "Откройте BeChat SMS, чтобы возобновить связь"); }
            }
        }
    }
}
