package com.ekta.enterprises;

import android.content.Context;
import android.content.SharedPreferences;

/** What the tracker needs to carry on after the app, or the phone, restarts. */
final class TrackerPrefs {
    private static final String FILE = "duty_tracker";

    private TrackerPrefs() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static void begin(Context context, String url, String token, String userId, long until) {
        prefs(context).edit()
            .putString("url", url)
            .putString("token_" + userId, token)
            .putString("userId", userId)
            .putLong("until", until)
            .apply();
    }

    /** Points not sent yet stay on the phone, so the address and token are kept to send them. */
    static void end(Context context) {
        prefs(context).edit().putLong("until", 0).apply();
    }

    static boolean isActive(Context context) {
        return System.currentTimeMillis() < prefs(context).getLong("until", 0);
    }

    static String url(Context context) {
        return prefs(context).getString("url", null);
    }

    static String userId(Context context) {
        return prefs(context).getString("userId", null);
    }

    static String token(Context context, String userId) {
        return prefs(context).getString("token_" + userId, null);
    }

    static void forgetToken(Context context, String userId) {
        prefs(context).edit().remove("token_" + userId).apply();
    }
}
