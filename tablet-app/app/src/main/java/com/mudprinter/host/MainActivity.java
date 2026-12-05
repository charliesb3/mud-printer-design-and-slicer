package com.mudprinter.host;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

/**
 * The tablet's screen: a thin native bar (ESP32 address, the address the Mac
 * opens) over the controller's own web UI, the same page the Mac shows.
 */
public class MainActivity extends AppCompatActivity {
    private static final String URL = "http://127.0.0.1:8000/";
    private WebView web;
    private TextView bar;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean loaded = false;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setBackgroundColor(Color.rgb(40, 40, 40));
        top.setPadding(16, 4, 8, 4);
        bar = new TextView(this);
        bar.setTextColor(Color.WHITE);
        bar.setTextSize(13);
        top.addView(bar, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        Button change = new Button(this);
        change.setText("ESP32 address");
        change.setAllCaps(false);
        change.setOnClickListener(v -> askEsp32Host(false));
        top.addView(change);
        root.addView(top);

        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.setWebViewClient(new WebViewClient() {
            private boolean pageError = false;
            @Override
            public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                pageError = false;
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) { pageError = true; loaded = false; }
            }
            @Override
            public void onPageFinished(WebView v, String url) {
                // only the real controller page counts, not the "Starting…"
                // placeholder or an error page; until then retrySoon() keeps trying
                if (url.startsWith("http://127.0.0.1") && !pageError) loaded = true;
            }
        });
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);

        startHost();
        updateBar();
        web.loadData("<h2 style='font-family:sans-serif'>Starting the printer controller…</h2>", "text/html", "utf-8");
        retrySoon();
        if (!Settings.hasEsp32Host(this)) askEsp32Host(true);
    }

    private void startHost() {
        Intent i = new Intent(this, HostService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
    }

    private void updateBar() {
        String err = HostService.error;
        bar.setText("ESP32: " + Settings.esp32Host(this)
                + "    Mac / laptop: http://" + Settings.tabletIp(this) + ":8000"
                + (err != null ? "    Controller error: " + err : ""));
        handler.postDelayed(this::updateBar, 3000);
    }

    private void retrySoon() {
        handler.postDelayed(() -> { if (!loaded) { web.loadUrl(URL); retrySoon(); } }, 1500);
    }

    private void askEsp32Host(boolean firstRun) {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setText(Settings.esp32Host(this));
        new AlertDialog.Builder(this)
                .setTitle("ESP32 (FluidNC) address")
                .setMessage("192.168.0.1 when the tablet is on the ESP32's own \"FluidNC\" Wi-Fi. "
                        + "On a shared Wi-Fi, use the address FluidNC shows for that network.")
                .setView(input)
                .setPositiveButton("Save", (d, w) -> {
                    String before = Settings.esp32Host(this);
                    Settings.setEsp32Host(this, input.getText().toString());
                    if (!before.equals(Settings.esp32Host(this)) || firstRun) restartApp();
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    /** The controller reads the address at start-up, so restart the whole app. */
    private void restartApp() {
        Intent i = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_CANCEL_CURRENT);
        AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        am.set(AlarmManager.RTC, System.currentTimeMillis() + 500, pi);
        stopService(new Intent(this, HostService.class));
        finishAffinity();
        Runtime.getRuntime().exit(0);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);   // keep running
    }
}
