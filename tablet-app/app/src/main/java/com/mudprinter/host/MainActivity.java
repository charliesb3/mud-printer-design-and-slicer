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
        root.addView(top);

        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.clearCache(true);   // never show an older page after an app update (2026-12-11)
        // needed for the page's confirm() / alert() dialogs to appear at all
        web.setWebChromeClient(new android.webkit.WebChromeClient());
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
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                // the controller page stays here; any other link (GitHub, the
                // app update download) opens in Chrome
                String url = r.getUrl().toString();
                if (url.startsWith("http://127.0.0.1") || url.startsWith("data:")) return false;
                // Chrome first (Charlie, 2026-12-11: that is where "install unknown apps"
                // is allowed); any other browser only if Chrome is missing.
                Intent chrome = new Intent(Intent.ACTION_VIEW, r.getUrl());
                chrome.setPackage("com.android.chrome");
                try {
                    startActivity(chrome);
                } catch (Exception noChrome) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl()));
                    } catch (Exception ignored) { }
                }
                return true;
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
    }

    private void startHost() {
        Intent i = new Intent(this, HostService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
    }

    private void updateBar() {
        String err = HostService.error;
        bar.setText("Mac / laptop: http://" + Settings.tabletIp(this) + ":8000"
                + "    (ESP32 address and updates: the ESP32 panel on the page)"
                + (err != null ? "    Controller error: " + err : ""));
        handler.postDelayed(this::updateBar, 3000);
    }

    private void retrySoon() {
        handler.postDelayed(() -> { if (!loaded) { web.loadUrl(URL); retrySoon(); } }, 1500);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);   // keep running
    }
}
