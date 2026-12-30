package com.ekta.enterprises;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.location.Location;

import java.util.ArrayList;
import java.util.List;

/** Points saved on the phone until the server has confirmed them. */
class PointStore extends SQLiteOpenHelper {
    private static final int MAX_POINTS = 50_000; // several full days without any signal

    static class Point {
        long id;
        String userId;
        double latitude;
        double longitude;
        float accuracy;
        long time;
    }

    PointStore(Context context) {
        super(context, "duty_points.db", null, 1);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE points (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,"
            + " latitude REAL NOT NULL, longitude REAL NOT NULL, accuracy REAL NOT NULL, time INTEGER NOT NULL)");
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {}

    synchronized void add(String userId, Location location) {
        ContentValues v = new ContentValues();
        v.put("user_id", userId);
        v.put("latitude", location.getLatitude());
        v.put("longitude", location.getLongitude());
        v.put("accuracy", location.getAccuracy());
        v.put("time", location.getTime());
        long id = getWritableDatabase().insert("points", null, v);
        if (id % 500 == 0) {
            getWritableDatabase().delete("points", "id <= ?", new String[] { String.valueOf(id - MAX_POINTS) });
        }
    }

    /** The oldest points, all belonging to one user. */
    synchronized List<Point> oldest(int limit) {
        List<Point> points = new ArrayList<>();
        try (Cursor c = getReadableDatabase().query("points",
            new String[] { "id", "user_id", "latitude", "longitude", "accuracy", "time" },
            null, null, null, null, "id", String.valueOf(limit))) {
            while (c.moveToNext()) {
                Point p = new Point();
                p.id = c.getLong(0);
                p.userId = c.getString(1);
                p.latitude = c.getDouble(2);
                p.longitude = c.getDouble(3);
                p.accuracy = c.getFloat(4);
                p.time = c.getLong(5);
                if (!points.isEmpty() && !points.get(0).userId.equals(p.userId)) break;
                points.add(p);
            }
        }
        return points;
    }

    synchronized void deleteBatch(String userId, long lastId) {
        getWritableDatabase().delete("points", "user_id = ? AND id <= ?", new String[] { userId, String.valueOf(lastId) });
    }

    synchronized void deleteUser(String userId) {
        getWritableDatabase().delete("points", "user_id = ?", new String[] { userId });
    }
}
