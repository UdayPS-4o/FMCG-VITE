package com.ekta.enterprises;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Downloads a newer version of this app and hands it to Android's installer. */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void getVersion(PluginCall call) {
        try {
            JSObject result = new JSObject();
            result.put("versionCode", installedVersion());
            call.resolve(result);
        } catch (PackageManager.NameNotFoundException e) {
            call.reject("Could not read the app version", e);
        }
    }

    /** Options: url (https), sha256. Sends "progress" events with percent. */
    @PluginMethod
    public void update(PluginCall call) {
        String url = call.getString("url");
        String sha256 = call.getString("sha256");
        if (url == null || !url.startsWith("https://") || sha256 == null) {
            call.reject("An https url and sha256 are required");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName()));
            startActivityForResult(call, settings, "installAllowed");
        } else {
            download(call);
        }
    }

    @ActivityCallback
    private void installAllowed(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (getContext().getPackageManager().canRequestPackageInstalls()) {
            download(call);
        } else {
            call.reject("Installing updates is not allowed", "NOT_ALLOWED");
        }
    }

    private void download(PluginCall call) {
        String url = call.getString("url");
        String sha256 = call.getString("sha256");
        executor.execute(() -> {
            File apk = new File(getContext().getCacheDir(), "update.apk");
            try {
                // Some phones restart the app when installs are first allowed; don't download twice
                if (!apk.exists() || !sha256.equalsIgnoreCase(sha256Of(apk))) {
                    fetch(url, apk);
                    if (!sha256.equalsIgnoreCase(sha256Of(apk))) throw new IOException("Downloaded file is damaged");
                }
                checkIsNewerVersionOfThisApp(apk);
                install(apk);
                call.resolve();
            } catch (Exception e) {
                apk.delete();
                call.reject(e.getMessage(), "FAILED", e);
            }
        });
    }

    private void fetch(String url, File target) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15_000);
        c.setReadTimeout(30_000);
        try {
            if (c.getResponseCode() != 200) throw new IOException("Server answered " + c.getResponseCode());
            long total = c.getContentLengthLong();
            long done = 0;
            int lastPercent = -1;
            byte[] buffer = new byte[64 * 1024];
            try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(target)) {
                for (int n; (n = in.read(buffer)) != -1; ) {
                    out.write(buffer, 0, n);
                    done += n;
                    int percent = total > 0 ? (int) (done * 100 / total) : 0;
                    if (percent != lastPercent) {
                        lastPercent = percent;
                        JSObject event = new JSObject();
                        event.put("percent", percent);
                        notifyListeners("progress", event);
                    }
                }
            }
        } finally {
            c.disconnect();
        }
    }

    /** Android itself also refuses an update that isn't signed with the same key. */
    private void checkIsNewerVersionOfThisApp(File apk) throws Exception {
        PackageInfo info = getContext().getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
        if (info == null || !getContext().getPackageName().equals(info.packageName)) {
            throw new IOException("Not an update for this app");
        }
        if (PackageInfoCompat.getLongVersionCode(info) <= installedVersion()) {
            throw new IOException("This version is already installed");
        }
    }

    private void install(File apk) {
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Activity activity = getActivity();
        activity.startActivity(intent);
    }

    private long installedVersion() throws PackageManager.NameNotFoundException {
        return PackageInfoCompat.getLongVersionCode(
            getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0));
    }

    private static String sha256Of(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[64 * 1024];
        try (InputStream in = new FileInputStream(file)) {
            for (int n; (n = in.read(buffer)) != -1; ) digest.update(buffer, 0, n);
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : digest.digest()) hex.append(String.format("%02x", b));
        return hex.toString();
    }
}
