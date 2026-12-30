package com.ekta.enterprises;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;

/**
 * Records the salesman's route while on duty. Independent of the app screen, so
 * it carries on after the app is swiped away, and saves every point on the phone
 * first, so nothing is lost without signal. Always shows a notification, and
 * ends by itself at the time given by the web page.
 */
public class DutyTrackerService extends Service {
    private static final String TAG = "DutyTracker";
    private static final String CHANNEL = "duty_tracking";
    private static final int NOTIFICATION_ID = 4101;

    private static final long FIX_INTERVAL_MS = 10_000;
    private static final float MIN_MOVE_M = 8;
    private static final long MAX_SAVE_GAP_MS = 60_000; // save at least this often when standing still
    private static final float MAX_ACCURACY_M = 200;
    private static final long UPLOAD_INTERVAL_MS = 30_000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private FusedLocationProviderClient client;
    private PointStore store;
    private PointUploader uploader;
    private Location lastSaved;
    private boolean listening;

    private final LocationCallback callback = new LocationCallback() {
        @Override
        public void onLocationResult(@NonNull LocationResult result) {
            for (Location location : result.getLocations()) save(location);
        }
    };

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!TrackerPrefs.isActive(DutyTrackerService.this)) {
                TrackerWatchdog.cancel(DutyTrackerService.this);
                stopSelf();
                return;
            }
            uploader.flush();
            handler.postDelayed(this, UPLOAD_INTERVAL_MS);
        }
    };

    /** False if Android refused, for example from the background without "Allow all the time". */
    static boolean start(Context context) {
        try {
            ContextCompat.startForegroundService(context, new Intent(context, DutyTrackerService.class));
            return true;
        } catch (RuntimeException e) {
            Log.w(TAG, "Could not start tracking", e);
            return false;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        client = LocationServices.getFusedLocationProviderClient(this);
        store = new PointStore(this);
        uploader = new PointUploader(this, store);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : 0;
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type);
        } catch (RuntimeException e) {
            Log.w(TAG, "Not allowed to track from the background", e);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!TrackerPrefs.isActive(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        listen();
        TrackerWatchdog.schedule(this);
        handler.removeCallbacks(tick);
        handler.post(tick);
        return START_STICKY;
    }

    private void listen() {
        if (listening) return;
        LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, FIX_INTERVAL_MS)
            .setMinUpdateIntervalMillis(FIX_INTERVAL_MS / 2)
            .build();
        try {
            client.requestLocationUpdates(request, callback, Looper.getMainLooper());
            listening = true;
        } catch (SecurityException e) {
            Log.w(TAG, "Location permission missing", e);
            stopSelf();
        }
    }

    private void save(Location location) {
        String userId = TrackerPrefs.userId(this);
        if (userId == null || !TrackerPrefs.isActive(this)) return;
        if (!location.hasAccuracy() || location.getAccuracy() > MAX_ACCURACY_M) return;
        if (lastSaved != null
            && location.distanceTo(lastSaved) < MIN_MOVE_M
            && location.getTime() - lastSaved.getTime() < MAX_SAVE_GAP_MS) return;
        store.add(userId, location);
        lastSaved = location;
    }

    private Notification notification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL, "Duty location", NotificationManager.IMPORTANCE_LOW);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("Ekta Enterprises")
            .setContentText("Sharing your live location with the office while on duty.")
            .setContentIntent(open)
            .setOngoing(true)
            .build();
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(tick);
        client.removeLocationUpdates(callback);
        uploader.finish();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
