package app.dropbeam;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.text.InputType;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

public class MainActivity extends Activity {
    private static final int DEFAULT_PORT = 3456;
    private static final int FILE_CHOOSER_REQUEST = 1001;

    private LocalSignalingServer localServer;
    private WebView webView;
    private TextView modeLabel;
    private ValueCallback<Uri[]> filePathCallback;
    private String currentServerUrl;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Start embedded Hotspot/Wi-Fi HTTP + WebSocket signaling server
        localServer = new LocalSignalingServer(getAssets(), DEFAULT_PORT);
        try {
            localServer.start();
        } catch (IOException e) {
            Toast.makeText(this, "Port " + DEFAULT_PORT + " busy, opening local host.", Toast.LENGTH_SHORT).show();
        }

        currentServerUrl = "http://127.0.0.1:" + DEFAULT_PORT;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#F4F6F3"));

        // Compact native bar for switching Hotspot Host vs PC/Mac/Linux URL + Share IP
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(Color.parseColor("#0F766E"));
        int padH = dp(12);
        int padV = dp(7);
        topBar.setPadding(padH, padV, padH, padV);

        modeLabel = new TextView(this);
        modeLabel.setTextColor(Color.WHITE);
        modeLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        modeLabel.setSingleLine(true);
        LinearLayout.LayoutParams labelParams = new LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
        );
        modeLabel.setLayoutParams(labelParams);
        topBar.addView(modeLabel);

        Button shareBtn = makeBarButton("Share IP");
        shareBtn.setOnClickListener(v -> shareJoinUrl());
        topBar.addView(shareBtn);

        Button switchBtn = makeBarButton("Server");
        LinearLayout.LayoutParams switchParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(30)
        );
        switchParams.setMarginStart(dp(6));
        switchBtn.setLayoutParams(switchParams);
        switchBtn.setOnClickListener(v -> showServerDialog());
        topBar.addView(switchBtn);

        root.addView(topBar, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        // Hardware-accelerated WebView supporting WebRTC DataChannel
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new DropBeamBridge(), "DropBeamBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("http".equals(scheme) || "https".equals(scheme)) {
                    String host = uri.getHost();
                    if (host != null && (host.equals("127.0.0.1") || host.equals("localhost")
                        || host.startsWith("192.168.") || host.startsWith("10.")
                        || host.startsWith("172."))) {
                        return false;
                    }
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {}
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> request.grant(request.getResources()));
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;

                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(Intent.createChooser(intent, "Select files to send"), FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "Cannot open file picker", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
        });

        root.addView(webView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ));

        setContentView(root);
        updateModeLabel();
        webView.loadUrl(currentServerUrl);
    }

    private Button makeBarButton(String text) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setTextColor(Color.WHITE);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        btn.setBackgroundColor(Color.parseColor("#115E59"));
        btn.setPadding(dp(10), 0, dp(10), 0);
        btn.setMinimumHeight(dp(30));
        btn.setMinHeight(dp(30));
        btn.setLayoutParams(new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(30)
        ));
        return btn;
    }

    private void updateModeLabel() {
        if (currentServerUrl.contains("127.0.0.1")) {
            String joinUrl = localServer != null ? localServer.getPrimaryJoinUrl() : currentServerUrl;
            modeLabel.setText("Hotspot Host • " + joinUrl.replace("http://", ""));
        } else {
            modeLabel.setText("Connected • " + currentServerUrl.replace("http://", "").replace("https://", ""));
        }
    }

    private void shareJoinUrl() {
        String url = currentServerUrl.contains("127.0.0.1") && localServer != null
            ? localServer.getPrimaryJoinUrl()
            : currentServerUrl;
        Intent sendIntent = new Intent(Intent.ACTION_SEND);
        sendIntent.setType("text/plain");
        sendIntent.putExtra(Intent.EXTRA_TEXT, "Join my DropBeam Wi-Fi / Hotspot file share: " + url);
        startActivity(Intent.createChooser(sendIntent, "Share DropBeam URL"));
    }

    private void showServerDialog() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(20), dp(12), dp(20), dp(4));

        TextView hint = new TextView(this);
        hint.setText("Enter a PC/Mac/Linux/Android DropBeam URL (e.g. http://192.168.43.1:3456), or switch back to this phone's built-in Hotspot server.");
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        box.addView(hint);

        EditText input = new EditText(this);
        input.setHint("http://192.168.x.x:3456");
        input.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        if (!currentServerUrl.contains("127.0.0.1")) {
            input.setText(currentServerUrl);
        }
        box.addView(input);

        new AlertDialog.Builder(this)
            .setTitle("DropBeam Server")
            .setView(box)
            .setPositiveButton("Connect URL", (d, w) -> {
                String raw = input.getText().toString().trim();
                if (!raw.isEmpty()) {
                    if (!raw.startsWith("http://") && !raw.startsWith("https://")) {
                        raw = "http://" + raw;
                    }
                    currentServerUrl = raw;
                    updateModeLabel();
                    webView.loadUrl(currentServerUrl);
                }
            })
            .setNeutralButton("Local Hotspot", (d, w) -> {
                currentServerUrl = "http://127.0.0.1:" + DEFAULT_PORT;
                updateModeLabel();
                webView.loadUrl(currentServerUrl);
            })
            .setNegativeButton("Cancel", null)
            .show();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER_REQUEST) return;
        if (filePathCallback == null) return;

        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                results = new Uri[clip.getItemCount()];
                for (int i = 0; i < clip.getItemCount(); i++) {
                    results[i] = clip.getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                results = new Uri[]{ data.getData() };
            }
        }
        filePathCallback.onReceiveValue(results);
        filePathCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (localServer != null) localServer.stop();
        if (webView != null) webView.destroy();
        super.onDestroy();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()
        ));
    }

    // Native JS Bridge so WebRTC Blob downloads save straight into Downloads/DropBeam/
    private class DropBeamBridge {
        @JavascriptInterface
        public void saveBase64File(final String filename, final String mimeType, final String base64Data) {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                String safeName = sanitizeFilename(filename);
                String mime = (mimeType == null || mimeType.isEmpty()) ? "application/octet-stream" : mimeType;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, mime);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/DropBeam");
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) throw new IOException("MediaStore insert returned null");
                    try (OutputStream os = resolver.openOutputStream(uri)) {
                        if (os != null) os.write(bytes);
                    }
                } else {
                    File dir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                        "DropBeam"
                    );
                    if (!dir.exists()) dir.mkdirs();
                    File outFile = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                    }
                }

                runOnUiThread(() ->
                    Toast.makeText(MainActivity.this, "Saved: Downloads/DropBeam/" + safeName, Toast.LENGTH_LONG).show()
                );
            } catch (final Exception e) {
                runOnUiThread(() ->
                    Toast.makeText(MainActivity.this, "Save failed: " + e.getMessage(), Toast.LENGTH_LONG).show()
                );
            }
        }

        private String sanitizeFilename(String name) {
            if (name == null || name.trim().isEmpty()) return "dropbeam-file";
            return name.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        }
    }
}
