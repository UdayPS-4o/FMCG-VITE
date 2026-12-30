package com.ekta.enterprises;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.location.LocationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Lets the web page start and stop {@link DutyTrackerService}. */
@CapacitorPlugin(
    name = "DutyTracker",
    permissions = {
        @Permission(
            alias = "location",
            strings = { Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION }
        ),
        @Permission(alias = "background", strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class DutyTrackerPlugin extends Plugin {

    /** Options: url, token, userId, until (ms since epoch when tracking must end). */
    @PluginMethod
    public void start(PluginCall call) {
        if (call.getString("url") == null || call.getString("token") == null
            || call.getString("userId") == null || call.getLong("until") == null) {
            call.reject("url, token, userId and until are required");
            return;
        }
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationResult");
        } else {
            askForNotifications(call);
        }
    }

    @PermissionCallback
    private void locationResult(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            call.reject("Location permission denied", "NOT_AUTHORIZED");
            return;
        }
        askForNotifications(call);
    }

    private void askForNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) {
            requestPermissionForAlias("notifications", call, "notificationsResult");
        } else {
            startTracking(call);
        }
    }

    @PermissionCallback
    private void notificationsResult(PluginCall call) {
        startTracking(call); // tracking works without the notification being visible
    }

    private void startTracking(PluginCall call) {
        TrackerPrefs.begin(
            getContext(),
            call.getString("url"),
            call.getString("token"),
            call.getString("userId"),
            call.getLong("until")
        );
        if (DutyTrackerService.start(getContext())) {
            call.resolve(status());
        } else {
            call.reject("Could not start the tracking service");
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        TrackerPrefs.end(getContext());
        getContext().stopService(new Intent(getContext(), DutyTrackerService.class));
        TrackerWatchdog.cancel(getContext());
        call.resolve();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(status());
    }

    /** "Allow all the time". From Android 11 this opens the app's location settings page. */
    @PluginMethod
    public void requestBackgroundPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || hasBackgroundPermission()) {
            call.resolve(status());
        } else {
            requestPermissionForAlias("background", call, "backgroundResult");
        }
    }

    @PermissionCallback
    private void backgroundResult(PluginCall call) {
        call.resolve(status());
    }

    /** Asks Android not to put the app to sleep. */
    @SuppressLint("BatteryLife")
    @PluginMethod
    public void requestIgnoreBattery(PluginCall call) {
        try {
            Intent intent = new Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + getContext().getPackageName())
            );
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Battery settings not available", e);
        }
    }

    private boolean hasBackgroundPermission() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            || getPermissionState("background") == PermissionState.GRANTED;
    }

    private JSObject status() {
        Context context = getContext();
        LocationManager lm = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        JSObject result = new JSObject();
        result.put("active", TrackerPrefs.isActive(context));
        result.put("locationOn", lm != null && LocationManagerCompat.isLocationEnabled(lm));
        result.put("backgroundAllowed", hasBackgroundPermission());
        result.put("batteryUnrestricted", pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName()));
        return result;
    }
}
