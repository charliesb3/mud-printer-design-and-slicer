package com.mudprinter.host;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.wifi.WifiManager;

final class Settings {
    // FluidNC's own Wi-Fi access point answers at 192.168.0.1; on a shared
    // network (e.g. Dirtworks) enter the address the ESP32 gets there.
    static final String DEFAULT_ESP32 = "192.168.0.1";

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("mudprinter", Context.MODE_PRIVATE);
    }

    static String esp32Host(Context c) {
        return prefs(c).getString("esp32_host", DEFAULT_ESP32);
    }

    static boolean hasEsp32Host(Context c) {
        return prefs(c).contains("esp32_host");
    }

    static void setEsp32Host(Context c, String host) {
        prefs(c).edit().putString("esp32_host", host.trim()).commit();
    }

    @SuppressWarnings("deprecation")
    static String tabletIp(Context c) {
        WifiManager wm = (WifiManager) c.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        int ip = wm.getConnectionInfo().getIpAddress();
        if (ip == 0) return "(not on Wi-Fi)";
        return (ip & 0xff) + "." + ((ip >> 8) & 0xff) + "." + ((ip >> 16) & 0xff) + "." + ((ip >> 24) & 0xff);
    }

    private Settings() {}
}
