package com.ekta.enterprises;

import android.content.Context;
import android.os.PowerManager;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** Sends saved points in the background. A point is deleted only once the server has it. */
class PointUploader {
    private static final String TAG = "DutyTracker";
    private static final int BATCH = 200;

    private final Context context;
    private final PointStore store;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean();

    PointUploader(Context context, PointStore store) {
        this.context = context.getApplicationContext();
        this.store = store;
    }

    void flush() {
        if (!busy.compareAndSet(false, true)) return;
        executor.execute(() -> {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            PowerManager.WakeLock lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ekta:location-upload");
            lock.acquire(2 * 60_000L);
            try {
                while (sendOneBatch()) { /* keep going until empty or offline */ }
            } catch (Exception e) {
                Log.w(TAG, "Upload failed, will retry", e);
            } finally {
                busy.set(false);
                if (lock.isHeld()) lock.release();
            }
        });
    }

    /** Lets a running upload finish, then ends the thread and closes the database. */
    void finish() {
        flush();
        executor.execute(store::close);
        executor.shutdown();
    }

    /** True if a batch was dealt with and there may be more. */
    private boolean sendOneBatch() throws Exception {
        List<PointStore.Point> points = store.oldest(BATCH);
        String url = TrackerPrefs.url(context);
        if (points.isEmpty() || url == null) return false;

        String userId = points.get(0).userId;
        boolean isCurrentUser = userId.equals(TrackerPrefs.userId(context));
        String token = TrackerPrefs.token(context, userId);
        if (token == null) {
            if (isCurrentUser) return false; // wait for the next login
            store.deleteUser(userId); // someone else's points that can no longer be sent
            return true;
        }

        int code = post(url, token, points);
        if (code >= 200 && code < 300) {
            store.deleteBatch(userId, points.get(points.size() - 1).id);
            return true;
        }
        Log.w(TAG, "Server answered " + code);
        if (code == 401 || code == 403) {
            TrackerPrefs.forgetToken(context, userId); // login expired
            return !isCurrentUser;
        }
        return false;
    }

    private static int post(String url, String token, List<PointStore.Point> points) throws Exception {
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        JSONArray list = new JSONArray();
        for (PointStore.Point p : points) {
            list.put(new JSONObject()
                .put("latitude", p.latitude)
                .put("longitude", p.longitude)
                .put("accuracy", p.accuracy)
                .put("timestamp", iso.format(new Date(p.time))));
        }
        byte[] body = new JSONObject().put("source", "background-app").put("points", list)
            .toString().getBytes(StandardCharsets.UTF_8);

        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod("POST");
            c.setConnectTimeout(15_000);
            c.setReadTimeout(20_000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = c.getOutputStream()) {
                out.write(body);
            }
            return c.getResponseCode();
        } finally {
            c.disconnect();
        }
    }
}
