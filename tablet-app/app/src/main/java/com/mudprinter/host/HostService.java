package com.mudprinter.host;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import com.chaquo.python.Python;

/**
 * Keeps the printer controller (Python, port 8000) running while the app is
 * in the background or the screen is off. Only one server per app process.
 */
public class HostService extends Service {
    static final String CHANNEL = "host";
    static volatile boolean running = false;
    static volatile String error = null;

    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startAsForeground();
        if (!running) {
            running = true;
            error = null;
            final String host = Settings.esp32Host(this);
            final String dataDir = getFilesDir().getAbsolutePath() + "/printer";
            acquireLocks();
            new Thread(() -> {
                try {
                    Python.getInstance().getModule("mudhost").callAttr("run", dataDir, host, 8000);
                    error = "controller stopped";
                } catch (Throwable t) {
                    Log.e("MudHost", "controller crashed", t);
                    error = t.toString();
                }
                running = false;
            }, "mudhost").start();
        }
        return START_STICKY;
    }

    private void startAsForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Printer controller", NotificationManager.IMPORTANCE_LOW));
        }
        Notification n = new Notification.Builder(this, CHANNEL)
                .setContentTitle("Mud Printer controller running")
                .setContentText("Other screens: http://" + Settings.tabletIp(this) + ":8000")
                .setSmallIcon(android.R.drawable.ic_menu_compass)
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(1, n);
        }
    }

    private void acquireLocks() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mudprinter:host");
        wake.acquire();
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "mudprinter:host");
        wifi.acquire();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
