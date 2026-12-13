package com.mudprinter.host;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Updates the app from the fixed GitHub pre-release "tablet-latest", which CI
 * replaces on every build. CI also puts version.txt there: the build's version
 * code (the Actions run number), so the app can tell whether it is behind
 * without downloading the APK.
 *
 * Android always shows its own "Install" screen; the app cannot skip it.
 * Network calls block: call everything here off the main thread.
 */
final class Updater {
    static final String BASE =
            "https://github.com/charliesb3/mud-printer-design-and-slicer/releases/download/tablet-latest/";
    static final String VERSION_URL = BASE + "version.txt";
    static final String APK_URL = BASE + "MudPrinter.apk";
    static final String ACTION_INSTALL_STATUS = "com.mudprinter.host.INSTALL_STATUS";

    /** Last result of an install, shown on the bar; set by InstallReceiver. */
    static volatile String installMessage = null;

    interface Progress { void percent(int p); }

    static long installedVersion(Context c) {
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return versionOf(pi);
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    static String installedName(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "?";
        }
    }

    @SuppressWarnings("deprecation")
    private static long versionOf(PackageInfo pi) {
        return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
    }

    /** The newest published version code. Throws when offline or GitHub doesn't answer. */
    static long latestVersion() throws IOException {
        HttpURLConnection c = open(VERSION_URL + "?t=" + System.currentTimeMillis());
        try (InputStream in = c.getInputStream()) {
            String s = new String(readAll(in, 64), StandardCharsets.UTF_8).trim();
            try {
                return Long.parseLong(s);
            } catch (NumberFormatException e) {
                throw new IOException("version.txt is not a number: " + s);
            }
        } finally {
            c.disconnect();
        }
    }

    /**
     * Why an update must wait, or null when it may go ahead. Installing kills
     * the app, and with it the controller, so never during a job.
     */
    static String busyReason() {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://127.0.0.1:8000/api/state").openConnection();
            c.setConnectTimeout(3000);
            c.setReadTimeout(3000);
            JSONObject st;
            try (InputStream in = c.getInputStream()) {
                st = new JSONObject(new String(readAll(in, 4 << 20), StandardCharsets.UTF_8));
            }
            JSONObject job = st.optJSONObject("job");
            String js = job != null ? job.optString("state", "") : "";
            if (js.equals("running") || js.equals("held") || js.equals("awaiting_reposition"))
                return "a job is " + js.replace('_', ' ') + ". Stop or finish it first";
            String g = st.optString("grbl_state", "");
            if (g.startsWith("Run") || g.startsWith("Jog") || g.startsWith("Home"))
                return "the machine is moving (" + g + ")";
            return null;
        } catch (Exception e) {
            return null;   // controller not answering: nothing is running through it
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** Downloads the APK into the app's cache and checks it is a newer build of this app. */
    static File download(Context ctx, Progress progress) throws IOException {
        File dir = new File(ctx.getCacheDir(), "update");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("cannot create " + dir);
        File apk = new File(dir, "MudPrinter.apk");
        File part = new File(dir, "MudPrinter.apk.part");
        HttpURLConnection c = open(APK_URL + "?t=" + System.currentTimeMillis());
        c.setReadTimeout(30000);
        long total = c.getContentLengthLong();
        long got = 0;
        int lastPct = -1;
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                got += n;
                if (total > 0) {
                    int pct = (int) (got * 100 / total);
                    if (pct != lastPct) { lastPct = pct; progress.percent(pct); }
                }
            }
        } finally {
            c.disconnect();
        }
        if (total > 0 && got != total) throw new IOException("download cut short (" + got + " of " + total + " bytes)");
        if (apk.exists() && !apk.delete()) throw new IOException("cannot replace " + apk);
        if (!part.renameTo(apk)) throw new IOException("cannot rename " + part);

        PackageInfo pi = ctx.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
        if (pi == null) throw new IOException("the downloaded file is not a valid app");
        if (!ctx.getPackageName().equals(pi.packageName))
            throw new IOException("the downloaded app is " + pi.packageName + ", not this app");
        if (versionOf(pi) <= installedVersion(ctx))
            throw new IOException("the download is not newer than the installed app");
        return apk;
    }

    /** Hands the APK to Android; InstallReceiver gets the result and shows the Install screen. */
    static void install(Context ctx, File apk) throws IOException {
        PackageInstaller pi = ctx.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params =
                new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(ctx.getPackageName());
        params.setSize(apk.length());
        int id = pi.createSession(params);
        PackageInstaller.Session s = pi.openSession(id);
        try {
            try (InputStream in = new FileInputStream(apk);
                 OutputStream out = s.openWrite("MudPrinter.apk", 0, apk.length())) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                s.fsync(out);
            }
            Intent i = new Intent(ctx, InstallReceiver.class).setAction(ACTION_INSTALL_STATUS);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT
                    | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent pending = PendingIntent.getBroadcast(ctx, id, i, flags);
            s.commit(pending.getIntentSender());
        } catch (IOException | RuntimeException e) {
            s.abandon();
            throw e;
        } finally {
            s.close();
        }
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10000);
        c.setReadTimeout(15000);
        c.setInstanceFollowRedirects(true);   // github.com -> its download host, both https
        c.setRequestProperty("User-Agent", "MudPrinterTablet");
        int code = c.getResponseCode();
        if (code != 200) {
            c.disconnect();
            throw new IOException(code == 404 ? "no published build found on GitHub" : "GitHub answered " + code);
        }
        return c;
    }

    private static byte[] readAll(InputStream in, int max) throws IOException {
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            b.write(buf, 0, n);
            if (b.size() > max) throw new IOException("answer too large");
        }
        return b.toByteArray();
    }

    private Updater() {}
}
