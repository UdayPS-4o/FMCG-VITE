package com.ekta.enterprises;

import android.Manifest;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;

import androidx.core.content.ContextCompat;

/** Brings the tracker back after a restart, an app update, or the phone killing it. */
public class TrackerWatchdog extends BroadcastReceiver {
    private static final long INTERVAL_MS = 15 * 60_000L;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (TrackerPrefs.isActive(context)) {
            schedule(context);
            // Without "Allow all the time" Android rejects a background start and would crash the app
            if (canTrackFromBackground(context)) DutyTrackerService.start(context);
        }
    }

    private static boolean canTrackFromBackground(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            || ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    static void schedule(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,
            SystemClock.elapsedRealtime() + INTERVAL_MS, pending(context));
    }

    static void cancel(Context context) {
        ((AlarmManager) context.getSystemService(Context.ALARM_SERVICE)).cancel(pending(context));
    }

    private static PendingIntent pending(Context context) {
        return PendingIntent.getBroadcast(context, 0, new Intent(context, TrackerWatchdog.class),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
