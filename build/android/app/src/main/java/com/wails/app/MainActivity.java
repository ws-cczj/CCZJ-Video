package com.wails.app;

import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.res.Configuration;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * MainActivity hosts the WebView and manages the Wails application lifecycle.
 * It uses WebViewAssetLoader to serve assets from the Go library without
 * requiring a network server.
 */
public class MainActivity extends AppCompatActivity {
    private static final String TAG = "WailsActivity";
    private static final boolean DEBUG = BuildConfig.DEBUG;
    private static final String WAILS_SCHEME = "https";
    private static final String WAILS_HOST = "wails.localhost";
    private static final int FILE_PICKER_REQUEST = 7001;

    private WebView webView;
    private CczjThemeReveal themeReveal;
    private volatile CczjStartupTrace startupTrace;
    public void recordStartupPhase(String phase){CczjStartupTrace trace=startupTrace;if(trace!=null)trace.mark(phase);}

    public void prepareThemeReveal(String id,double x,double y,double radius,double left,double top,double width,double height) {
        runOnUiThread(()->{if(themeReveal!=null)themeReveal.prepare(id,x,y,radius,left,top,width,height);});
    }
    public void playThemeReveal(String id,int duration) { runOnUiThread(()->{if(themeReveal!=null)themeReveal.play(id,duration);}); }
    public void cancelThemeReveal(String id) { runOnUiThread(()->{if(themeReveal!=null)themeReveal.cancel(id);}); }
    private WailsJSBridge jsBridge;
    private CczjDramaSurface drama;
    private boolean dramaStopped;

    void dramaCommand(String raw) {
        if (raw == null || raw.length() > 16384) return;
        final JSONObject command;
        try { command = new JSONObject(raw); } catch (Exception invalid) { return; }
        String owner = command.optString("owner");
        if (!owner.matches("[a-zA-Z0-9-]{1,64}")) return;
        String action = command.optString("action");
        // The bridge thread may resolve the local endpoint once. Never do Go I/O
        // while laying out a frame or dispatching a touch event on the UI thread.
        String resolved = null;
        if ("load".equals(action)) {
            try { resolved = resolveMediaEndpoint(); } catch (Exception ignored) { /* report below */ }
        }
        final String endpoint = resolved;
        runOnUiThread(() -> {
            if (webView == null || isDestroyed() || isFinishing()) return;
            String page = webView.getUrl();
            if (page == null || !page.startsWith("https://wails.localhost/")) return;
            try {
                if ("load".equals(action)) {
                    if (endpoint == null || !webView.isHardwareAccelerated()) throw new IllegalStateException();
                    if (drama == null) drama = new CczjDramaSurface(this, webView, endpoint);
                    drama.background(dramaStopped);
                }
                if (drama == null) return;
                if ("release".equals(action)) {
                    if (drama.owns(owner)) releaseDrama();
                } else drama.apply(command);
            } catch (RuntimeException failure) {
                releaseDrama();
                webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('cczj:drama',{detail:{owner:"
                        + JSONObject.quote(owner) + ",revision:" + command.optInt("revision") + ",kind:'error'}}))", null);
            }
        });
    }

    void dramaMove(String owner, float fraction, int duration) {
        runOnUiThread(() -> {
            if (drama != null && drama.owns(owner)) drama.move(fraction,duration);
        });
    }

    private void releaseDrama() {
        if (drama == null) return;
        drama.close();
        drama = null;
        if (webView != null) webView.setBackgroundColor(launchBackground());
    }

    private long activityStartedAt;
    private Integer systemBarColor;
    private Integer launchCanvas;
    private Boolean lightStatusIconsBackground;
    private Boolean lightNavigationIconsBackground;
    private Integer navigationBarColor;
    private Integer backingSurfaceColor;
    private android.animation.ValueAnimator systemBarAnimator;
    private String readerSystemBarOwner;
    private CczjInsetSurface insetSurface;
    private volatile long goReadyAt, pageStartedAt, pageCommittedAt, pageFinishedAt;

    public void readerSystemBars(String owner, boolean reading) {
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (reading) readerSystemBarOwner = owner;
            else if (owner.equals(readerSystemBarOwner)) readerSystemBarOwner = null;
            else return;
            applyReaderSystemBars();
        });
    }

    private void applyReaderSystemBars() {
        if (fullscreenView != null) return;
        androidx.core.view.WindowInsetsControllerCompat controller =
                androidx.core.view.WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (readerSystemBarOwner != null) {
            controller.setSystemBarsBehavior(androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars());
        } else controller.show(androidx.core.view.WindowInsetsCompat.Type.systemBars());
        androidx.core.view.ViewCompat.requestApplyInsets(findViewById(R.id.main_container));
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused && readerSystemBarOwner != null) applyReaderSystemBars();
    }

    public String startupState() {
        org.json.JSONObject state = new org.json.JSONObject();
        try {
            state.put("activity_started_ms", activityStartedAt);
            CczjStartupTrace trace=startupTrace;
            if(trace!=null)state.put("trace",trace.snapshot());
            state.put("go_ready_ms", goReadyAt);
            state.put("page_started_ms", pageStartedAt);
            state.put("page_committed_ms", pageCommittedAt);
            state.put("page_finished_ms", pageFinishedAt);
        } catch (org.json.JSONException ignored) { }
        return state.toString();
    }

    void setSpringIcon(boolean enabled) {
        if (isFinishing() || isDestroyed()) return;
        PackageManager pm = getPackageManager();
        android.content.ComponentName normal = new android.content.ComponentName(this, "com.wails.app.DefaultLauncher");
        android.content.ComponentName spring = new android.content.ComponentName(this, "com.wails.app.SpringLauncher");
        android.content.ComponentName next = enabled ? spring : normal, old = enabled ? normal : spring;
        int on = PackageManager.COMPONENT_ENABLED_STATE_ENABLED;
        int off = PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
        int flag = PackageManager.DONT_KILL_APP;
        try {
            int current = pm.getComponentEnabledSetting(next), previous = pm.getComponentEnabledSetting(old);
            if ((current == on && previous == off) || (!enabled && current == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
                    && previous == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT)) return;
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                pm.setComponentEnabledSettings(java.util.Arrays.asList(
                    new PackageManager.ComponentEnabledSetting(next, on, flag),
                    new PackageManager.ComponentEnabledSetting(old, off, flag)));
            } else {
                // Keep at least one launcher entry available if a host rejects the second change.
                pm.setComponentEnabledSetting(next, on, flag);
                pm.setComponentEnabledSetting(old, off, flag);
            }
        } catch (RuntimeException failure) {
            android.util.Log.w("CCZJ", "Launcher icon update failed", failure);
        }
    }

    public void cacheLaunchBackground(String color) {
        if (color == null || !color.matches("#[0-9a-fA-F]{6}")) return;
        getSharedPreferences("cczj-presentation", MODE_PRIVATE).edit()
                .putInt("launch_background", android.graphics.Color.parseColor(color)).apply();
        runOnUiThread(() -> {
            launchCanvas = android.graphics.Color.parseColor(color);
            applyLaunchBarContrast();
        });
    }

    public void setSystemBarColor(String color) {
        setSystemBarColors(color, color);
    }

    public void setSystemBarColors(String status, String navigation) {
        if (status == null || navigation == null
                || (!status.isEmpty() && !status.matches("#[0-9a-fA-F]{6}"))
                || (!navigation.isEmpty() && !navigation.matches("#[0-9a-fA-F]{6}"))) return;
        runOnUiThread(() -> {
            if (systemBarAnimator != null) { systemBarAnimator.cancel(); systemBarAnimator = null; }
            systemBarColor = status.isEmpty() ? null : android.graphics.Color.parseColor(status);
            navigationBarColor = navigation.isEmpty() ? null : android.graphics.Color.parseColor(navigation);
            applyLaunchBarContrast();
        });
    }

    public void animateSystemBarColors(String status, String navigation, int duration, String easing) {
        if (status == null || navigation == null || !status.matches("#[0-9a-fA-F]{6}") || !navigation.matches("#[0-9a-fA-F]{6}")) return;
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (systemBarAnimator != null) systemBarAnimator.cancel();
            int fromStatus = systemBarColor == null ? launchBackground() : systemBarColor;
            int fromNavigation = navigationBarColor == null ? launchBackground() : navigationBarColor;
            int toStatus = android.graphics.Color.parseColor(status), toNavigation = android.graphics.Color.parseColor(navigation);
            if (fromStatus == toStatus && fromNavigation == toNavigation) {
                systemBarColor = toStatus;
                navigationBarColor = toNavigation;
                applyLaunchBarContrast();
                return;
            }
            android.animation.ValueAnimator animator = android.animation.ValueAnimator.ofFloat(0f, 1f);
            float durationScale = android.provider.Settings.Global.getFloat(getContentResolver(), android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f);
            // CSS supplies wall-clock time; compensate the native scale so
            // both surfaces finish together. A disabled system scale stays off.
            animator.setDuration(Math.round(Math.max(1, Math.min(2000, duration)) / Math.max(.01f, durationScale)));
            android.view.animation.Interpolator curve = new android.view.animation.LinearInterpolator();
            if (easing != null && easing.startsWith("cubic-bezier(") && easing.endsWith(")")) {
                try {
                    String[] points = easing.substring(13, easing.length() - 1).split(",");
                    if (points.length == 4) curve = new android.view.animation.PathInterpolator(Float.parseFloat(points[0].trim()), Float.parseFloat(points[1].trim()), Float.parseFloat(points[2].trim()), Float.parseFloat(points[3].trim()));
                } catch (IllegalArgumentException ignored) { }
            }
            animator.setInterpolator(curve);
            android.animation.ArgbEvaluator colors = new android.animation.ArgbEvaluator();
            animator.addUpdateListener(value -> {
                float progress = (Float) value.getAnimatedValue();
                int statusFrame = (Integer) colors.evaluate(progress, fromStatus, toStatus);
                int navigationFrame = (Integer) colors.evaluate(progress, fromNavigation, toNavigation);
                if (systemBarColor != null && systemBarColor == statusFrame &&
                        navigationBarColor != null && navigationBarColor == navigationFrame) return;
                systemBarColor = statusFrame;
                navigationBarColor = navigationFrame;
                applyBarColors(false);
            });
            animator.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator value) { if (systemBarAnimator == value) systemBarAnimator = null; }
            });
            systemBarAnimator = animator;
            animator.start();
        });
    }

    private void applyLaunchBarContrast() {
        applyBarColors(true);
    }

    private void applyBarColors(boolean forceAppearance) {
        int color = launchBackground();
        int barColor = systemBarColor == null ? color : systemBarColor;
        int bottomColor = navigationBarColor == null ? color : navigationBarColor;
        boolean lightSurface = android.graphics.Color.luminance(barColor) > 0.5f;
        getWindow().setStatusBarColor(barColor);
        getWindow().setNavigationBarColor(bottomColor);
        if (fullscreenView == null) {
            android.view.View container = findViewById(R.id.main_container);
            if (container != null) {
                if (insetSurface == null) insetSurface = new CczjInsetSurface(container);
                if (container.getBackground() != insetSurface) container.setBackground(insetSurface);
                insetSurface.update(color, barColor, bottomColor);
            }
        }
        if (fullscreenView == null && (backingSurfaceColor == null || backingSurfaceColor != color)) {
            // The sampled edge colour belongs to the bars. Repainting the
            // entire backing surface with it exposes a different colour while
            // Chromium composites translucent gradients and route layers.
            getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(color));
            backingSurfaceColor = color;
        }
        boolean lightBottom = android.graphics.Color.luminance(bottomColor) > 0.5f;
        boolean changeTop = forceAppearance || lightStatusIconsBackground == null || lightStatusIconsBackground != lightSurface;
        boolean changeBottom = forceAppearance || lightNavigationIconsBackground == null || lightNavigationIconsBackground != lightBottom;
        if (changeTop || changeBottom) {
            androidx.core.view.WindowInsetsControllerCompat controller =
                    androidx.core.view.WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            if (changeTop) controller.setAppearanceLightStatusBars(lightSurface);
            if (changeBottom) controller.setAppearanceLightNavigationBars(lightBottom);
            lightStatusIconsBackground = lightSurface;
            lightNavigationIconsBackground = lightBottom;
        }
    }

    private int launchBackground() {
        if (launchCanvas == null) {
            launchCanvas = getSharedPreferences("cczj-presentation", MODE_PRIVATE)
                    .getInt("launch_background", getColor(R.color.wails_background));
        }
        return launchCanvas;
    }
    private android.view.View fullscreenView;
    private android.webkit.WebChromeClient.CustomViewCallback fullscreenCallback;
    private int orientationBeforeFullscreen;
    private int configurationBeforeFullscreen;
    private int cutoutBeforeFullscreen;
    private int rotationAnimationBeforeFullscreen;
    private boolean fitsBeforeFullscreen;
    private final int[] paddingBeforeFullscreen = new int[4];
    private android.graphics.drawable.Drawable windowBeforeFullscreen, containerBeforeFullscreen;
    private static final class FullscreenPolicy {
        final String id, orientation;
        FullscreenPolicy(String id, String orientation) { this.id = id; this.orientation = orientation; }
    }
    private volatile FullscreenPolicy pendingFullscreen;
    private volatile FullscreenPolicy activeFullscreen;
    private volatile FullscreenPolicy exitingFullscreen;
    private android.view.View.OnLayoutChangeListener fullscreenLayoutListener;
    private Runnable fullscreenDeadline;
    private android.view.View.OnLayoutChangeListener fullscreenExitLayoutListener;
    private Runnable fullscreenExitDeadline;
    private String fullscreenExitError = "";
    private boolean fullscreenReady;

    // Called from the JS bridge thread before Chromium requests its custom view.
    public synchronized String preparePlayerFullscreen(String id, String orientation) {
        if (id == null || !id.matches("[a-zA-Z0-9-]{1,64}") ||
                !("portrait".equals(orientation) || "landscape".equals(orientation) || "preserve".equals(orientation))) return "VALIDATION";
        if (activeFullscreen != null || pendingFullscreen != null || exitingFullscreen != null) return "CONFLICT";
        pendingFullscreen = new FullscreenPolicy(id, orientation);
        return "";
    }
    private synchronized FullscreenPolicy takeFullscreenPolicy() {
        FullscreenPolicy policy = pendingFullscreen;
        pendingFullscreen = null;
        activeFullscreen = policy;
        return policy;
    }
    public void finishPlayerFullscreen(String id) {
        final FullscreenPolicy cancelled;
        synchronized (this) {
            cancelled = pendingFullscreen != null && pendingFullscreen.id.equals(id) ? pendingFullscreen : null;
            if (cancelled != null) pendingFullscreen = null;
        }
        runOnUiThread(() -> {
            FullscreenPolicy policy = activeFullscreen;
            if (policy != null && policy.id.equals(id)) hideFullscreenVideo();
            else if (cancelled != null) notifyPlayerFullscreen(cancelled, "exited", "");
        });
    }
    public void updatePlayerFullscreenPolicy(String id, String orientation, boolean locked) {
        if (!("portrait".equals(orientation) || "landscape".equals(orientation) || "preserve".equals(orientation))) return;
        runOnUiThread(() -> {
            FullscreenPolicy policy = activeFullscreen;
            if (fullscreenView == null || policy == null || !policy.id.equals(id)) return;
            policy = new FullscreenPolicy(id, orientation);
            activeFullscreen = policy;
            try {
                setRequestedOrientation(locked ? android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LOCKED : fullscreenOrientation(policy));
            } catch (RuntimeException error) {
                Log.w(TAG, "Unable to apply fullscreen orientation", error);
                hideFullscreenVideo("UNAVAILABLE");
            }
        });
    }
    private int fullscreenOrientation(FullscreenPolicy policy) {
        if (policy != null && "landscape".equals(policy.orientation)) return android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
        if (policy != null && "portrait".equals(policy.orientation)) return android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        return orientationBeforeFullscreen;
    }
    private void notifyPlayerFullscreen(FullscreenPolicy policy, String state, String code) {
        if (policy == null || webView == null || isDestroyed()) return;
        String detail = "{id:" + org.json.JSONObject.quote(policy.id) + ",state:" + org.json.JSONObject.quote(state) + ",code:" + org.json.JSONObject.quote(code) + "}";
        webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('cczj:player-fullscreen',{detail:" + detail + "}))", null);
    }
    private void fullscreenLayoutReady() {
        if (fullscreenView == null || fullscreenReady || fullscreenView.getWidth() <= 0 || fullscreenView.getHeight() <= 0) return;
        FullscreenPolicy policy = activeFullscreen;
        // Large-screen/window policies may override requested orientation. Use
        // the actual viewport there instead of timing out a valid fullscreen.
        if (policy != null && getResources().getConfiguration().smallestScreenWidthDp < 600) {
            int orientation = getResources().getConfiguration().orientation;
            if ("portrait".equals(policy.orientation) && (orientation != Configuration.ORIENTATION_PORTRAIT || fullscreenView.getWidth() > fullscreenView.getHeight())) return;
            if ("landscape".equals(policy.orientation) && (orientation != Configuration.ORIENTATION_LANDSCAPE || fullscreenView.getWidth() < fullscreenView.getHeight())) return;
        }
        fullscreenReady = true;
        if (fullscreenDeadline != null) fullscreenView.removeCallbacks(fullscreenDeadline);
        fullscreenDeadline = null;
        notifyPlayerFullscreen(policy, "entered", "");
    }
    private WailsBridge bridge;
    private CczjPlayerDevice playerDevice;
    private android.window.OnBackInvokedCallback playerBackCallback;
    private void registerPlayerBack() {
        if (Build.VERSION.SDK_INT >= 33 && playerBackCallback == null) {
            playerBackCallback = this::handleAndroidBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_OVERLAY, playerBackCallback);
        }
    }
    private void unregisterPlayerBack() {
        if (Build.VERSION.SDK_INT >= 33 && playerBackCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(playerBackCallback);
            playerBackCallback = null;
        }
    }
    @Override
    public boolean dispatchKeyEvent(android.view.KeyEvent event) {
        // Chromium's custom fullscreen view otherwise consumes BACK before the
        // Activity dispatcher, bypassing the player's overlay/lock back handling.
        if (fullscreenView != null && event.getKeyCode() == android.view.KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == android.view.KeyEvent.ACTION_UP && !event.isCanceled()) handleAndroidBack();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }
    // Battery: system-event receivers are registered only while the activity is
    // in the foreground (onStart) and torn down in onStop, so background battery/
    // network/screen broadcasts don't wake the app.
    private boolean systemReceiversRegistered = false;
    private WebViewAssetLoader assetLoader;
    private String mediaEndpoint;
    private volatile int frontendDevPort;

    private void configureFrontendDev(Intent intent) {
        int port = DEBUG ? intent.getIntExtra("cczjFrontendPort", 0) : 0;
        frontendDevPort = port >= 1024 && port <= 65535 ? port : 0;
        if (webView != null) webView.getSettings().setMixedContentMode(frontendDevPort > 0
                ? WebSettings.MIXED_CONTENT_ALWAYS_ALLOW : WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean enabled, Configuration config) {
        super.onPictureInPictureModeChanged(enabled, config);
        if (playerDevice != null) playerDevice.notifyPip(enabled);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (DEBUG && intent.hasExtra("cczjFrontendPort")) {
            configureFrontendDev(intent);
            recordStartupPhase("page_load");
        loadApplication();
        }
    }

    // The Go-side dialog ID of the in-flight file picker (-1 when idle)
    private int pendingFilePickerCallbackID = -1;
    private CczjWebFileChooser webFileChooser;
    private CczjDiagnosticFiles diagnosticFiles;
    private static final int PHOTO_CAPTURE_REQUEST = 7002;
    private static final int VIDEO_CAPTURE_REQUEST = 7003;
    private static final int CAMERA_PERMISSION_REQUEST = 7010;
    private File pendingCaptureFile;
    private boolean pendingCaptureIsVideo;

    // System-event sources (battery/power, screen lock, network). Registered in
    // onCreate, torn down in onDestroy. Each forwards a "system:*" event to JS
    // via the bridge.
    private BroadcastReceiver batteryReceiver;
    private BroadcastReceiver screenReceiver;
    private BroadcastReceiver powerSaveReceiver;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        activityStartedAt = android.os.SystemClock.elapsedRealtime();
        super.onCreate(savedInstanceState);
        try { startupTrace=new CczjStartupTrace(this); } catch(RuntimeException | OutOfMemoryError error) { Log.w(TAG,"Startup trace unavailable"); }
        recordStartupPhase("activity_create");
        if (Build.VERSION.SDK_INT >= 31) {
            getSplashScreen().setOnExitAnimationListener(android.window.SplashScreenView::remove);
        }
        configureFrontendDev(getIntent());
        setContentView(R.layout.activity_main);recordStartupPhase("layout_ready");
        // One owner applies system insets. Consuming them here prevents older
        // WebViews from reserving a second status-bar strip inside the page.
        androidx.core.view.WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        android.view.View content = findViewById(R.id.main_container);
        content.setFitsSystemWindows(false);
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
            if (fullscreenView == null) {
                androidx.core.graphics.Insets bars = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars() | androidx.core.view.WindowInsetsCompat.Type.displayCutout());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            }
            return androidx.core.view.WindowInsetsCompat.CONSUMED;
        });
        androidx.core.view.ViewCompat.requestApplyInsets(content);
        getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(launchBackground()));
        findViewById(R.id.main_container).setBackgroundColor(launchBackground());
        applyLaunchBarContrast();
        // Phone browsing uses portrait; video fullscreen temporarily overrides it.
        // Tablets retain the system orientation and the wider navigation layout.
        if (getResources().getConfiguration().smallestScreenWidthDp < 600) {
            setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        }

        // Set this before WailsBridge loads Go: modernc/libc snapshots the
        // process environment. Android has no writable Unix /tmp fallback;
        // SQLite spill files otherwise fail with SQLITE_IOERR_GETTEMPPATH.
        try {
            String temporaryDirectory = getCacheDir().getAbsolutePath();
            android.system.Os.setenv("TMPDIR", temporaryDirectory, true);
            android.system.Os.setenv("SQLITE_TMPDIR", temporaryDirectory, true);
        } catch (android.system.ErrnoException error) {
            throw new IllegalStateException("Cannot configure application temporary storage", error);
        }
        // Initialize the native Go library
        recordStartupPhase("temporary_storage_ready");
        recordStartupPhase("native_library_load");
        bridge = WailsBridge.attach(this);
        recordStartupPhase("native_library_ready");
        recordStartupPhase("go_initialize");
        bridge.initialize();
        recordStartupPhase("go_init_returned");
        goReadyAt = android.os.SystemClock.elapsedRealtime() - activityStartedAt;

        // Set up WebView
        recordStartupPhase("webview_create");
        setupWebView();
        recordStartupPhase("webview_ready");

        // Load the application
        recordStartupPhase("page_load");
        loadApplication();
        getOnBackPressedDispatcher().addCallback(this, new androidx.activity.OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { handleAndroidBack(); }
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        webView = findViewById(R.id.webview);
        themeReveal = new CczjThemeReveal(webView);
        webView.setBackgroundColor(launchBackground());
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        bridge.setWebView(webView);

        // Configure WebView settings
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        configureFrontendDev(getIntent());
        webFileChooser = new CczjWebFileChooser(this);
        webView.setWebChromeClient(new android.webkit.WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, android.webkit.ValueCallback<Uri[]> callback, FileChooserParams params) {
                return webFileChooser.open(callback, params);
            }
            @Override
            public void onShowCustomView(android.view.View view, CustomViewCallback callback) {
                if (fullscreenView != null) { callback.onCustomViewHidden(); return; }
                FullscreenPolicy policy = takeFullscreenPolicy();
                fullscreenView = view;
                fullscreenCallback = callback;
                fullscreenReady = false;
                orientationBeforeFullscreen = getRequestedOrientation();
                configurationBeforeFullscreen = getResources().getConfiguration().orientation;
                rotationAnimationBeforeFullscreen = getWindow().getAttributes().rotationAnimation;
                android.view.View container = findViewById(R.id.main_container);
                fitsBeforeFullscreen = container.getFitsSystemWindows();
                paddingBeforeFullscreen[0] = container.getPaddingLeft();
                paddingBeforeFullscreen[1] = container.getPaddingTop();
                paddingBeforeFullscreen[2] = container.getPaddingRight();
                paddingBeforeFullscreen[3] = container.getPaddingBottom();
                containerBeforeFullscreen = container.getBackground();
                windowBeforeFullscreen = getWindow().getDecorView().getBackground();
                if (Build.VERSION.SDK_INT >= 28) cutoutBeforeFullscreen = getWindow().getAttributes().layoutInDisplayCutoutMode;
                try {
                registerPlayerBack();
                // The normal browsing layout avoids system bars. Fullscreen
                // must also fill a landscape cutout, rather than expose its
                // light launch background to the left of Chromium's surface.
                container.setFitsSystemWindows(false);
                container.setPadding(0, 0, 0, 0);
                container.setBackgroundColor(android.graphics.Color.BLACK);
                getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(android.graphics.Color.BLACK));
                WindowManager.LayoutParams attributes = getWindow().getAttributes();
                attributes.rotationAnimation = WindowManager.LayoutParams.ROTATION_ANIMATION_JUMPCUT;
                if (Build.VERSION.SDK_INT >= 28) {
                    attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                }
                getWindow().setAttributes(attributes);
                setRequestedOrientation(fullscreenOrientation(policy));
                ((android.widget.FrameLayout) findViewById(R.id.main_container)).addView(view,
                        new android.widget.FrameLayout.LayoutParams(-1, -1));
                androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(view, (target, insets) -> {
                    androidx.core.view.DisplayCutoutCompat cutout = insets.getDisplayCutout();
                    float density = getResources().getDisplayMetrics().density;
                    int left = cutout == null ? 0 : Math.round(cutout.getSafeInsetLeft() / density);
                    int right = cutout == null ? 0 : Math.round(cutout.getSafeInsetRight() / density);
                    // Android WebView does not consistently expose the custom
                    // fullscreen surface's cutout through CSS env() values.
                    webView.evaluateJavascript("document.documentElement.style.setProperty('--cczj-player-safe-left','" + left + "px');document.documentElement.style.setProperty('--cczj-player-safe-right','" + right + "px')", null);
                    return insets;
                });
                androidx.core.view.ViewCompat.requestApplyInsets(view);
                // Keep the inline surface attached and visible beneath the
                // opaque custom view so exit does not recreate its backing.
                webView.setVisibility(android.view.View.VISIBLE);
                androidx.core.view.WindowInsetsControllerCompat controller =
                        androidx.core.view.WindowCompat.getInsetsController(getWindow(), view);
                controller.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars());
                controller.setSystemBarsBehavior(androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                fullscreenLayoutListener = (target, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> fullscreenLayoutReady();
                view.addOnLayoutChangeListener(fullscreenLayoutListener);
                fullscreenDeadline = () -> {
                    if (fullscreenView == view && !fullscreenReady) hideFullscreenVideo("TIMEOUT");
                };
                view.postDelayed(fullscreenDeadline, 5000);
                view.post(() -> { if (fullscreenView == view) fullscreenLayoutReady(); });
                } catch (RuntimeException error) {
                    Log.w(TAG, "Unable to enter fullscreen", error);
                    hideFullscreenVideo("UNAVAILABLE");
                }
            }
            @Override
            public void onHideCustomView() { hideFullscreenVideo(); }
        });

        // Enable debugging in debug builds
        if (DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        // Set up asset loader for serving local assets
        assetLoader = new WebViewAssetLoader.Builder()
                .setDomain(WAILS_HOST)
                .addPathHandler("/", new WailsPathHandler(bridge))
                .build();

        // Set up WebView client to intercept requests
        webView.setWebViewClient(new WebViewClient() {
            @Nullable
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // Handle wails.localhost requests
                if (request.getUrl().getHost() != null &&
                        request.getUrl().getHost().equals(WAILS_HOST)) {

                    // For wails API calls (runtime, capabilities, etc.) pass the
                    // full URL including the query string, because
                    // WebViewAssetLoader.PathHandler strips query params
                    String path = request.getUrl().getPath();
                    if (path != null && path.startsWith("/wails/")) {
                        // Wails loads this optional server-only script on every
                        // document. Android already uses the JNI transport.
                        if ("/wails/custom.js".equals(path)) {
                            return new WebResourceResponse("application/javascript", "UTF-8",
                                    new java.io.ByteArrayInputStream(new byte[0]));
                        }
                        String fullPath = path;
                        String query = request.getUrl().getQuery();
                        if (query != null && !query.isEmpty()) {
                            fullPath = path + "?" + query;
                        }
                        if (DEBUG) Log.d(TAG, "Wails API call: " + fullPath);

                        byte[] data = bridge.serveAsset(fullPath, request.getMethod(), "{}");
                        if (data != null && data.length > 0) {
                            java.io.InputStream inputStream = new java.io.ByteArrayInputStream(data);
                            java.util.Map<String, String> headers = new java.util.HashMap<>();
                            headers.put("Access-Control-Allow-Origin", "*");
                            headers.put("Cache-Control", "no-cache");
                            headers.put("Content-Type", "application/json");

                            return new WebResourceResponse(
                                "application/json",
                                "UTF-8",
                                200,
                                "OK",
                                headers,
                                inputStream
                            );
                        }
                        // Return error response if data is null
                        return new WebResourceResponse(
                            "application/json",
                            "UTF-8",
                            500,
                            "Internal Error",
                            new java.util.HashMap<>(),
                            new java.io.ByteArrayInputStream("{}".getBytes())
                        );
                    }

                    // Preserve the upstream URL query for the Go-side media proxy.
                    // PathHandler removes queries and would otherwise drop `u`.
                    if ("/__cczj/hls".equals(path) || "/__cczj/img".equals(path) || "/__cczj/poster-card".equals(path)) {
                        return serveMediaProxy(request);
                    }

                    // Stream captured photos/videos from the cache with HTTP Range
                    // support so <video> can seek/stream a clip of any length.
                    if (path != null && path.startsWith("/__capture__/")) {
                        return serveCaptureFile(path.substring("/__capture__/".length()), request);
                    }

                    // For regular assets, use the asset loader
                    if (frontendDevPort > 0 && path != null && !path.startsWith("/__cczj/")) {
                        return CczjFrontendDevServer.serve(request, frontendDevPort);
                    }
                    return assetLoader.shouldInterceptRequest(request.getUrl());
                }

                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                releaseDrama();
                recordStartupPhase("page_started");
                pageStartedAt = android.os.SystemClock.elapsedRealtime() - activityStartedAt;
                pageCommittedAt = pageFinishedAt = 0;
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                recordStartupPhase("page_committed");
                pageCommittedAt = android.os.SystemClock.elapsedRealtime() - activityStartedAt;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                recordStartupPhase("page_finished");
                pageFinishedAt = android.os.SystemClock.elapsedRealtime() - activityStartedAt;
                if (DEBUG) Log.d(TAG, "Page loaded: " + url);
                bridge.onPageFinished(url);
                // Now that JS listeners are mounted, push a snapshot of the
                // current battery / network / theme so the UI starts populated.
                emitSystemSnapshot();
            }
        });

        // Add JavaScript interface for Go communication
        playerDevice = new CczjPlayerDevice(this, webView);
        diagnosticFiles = new CczjDiagnosticFiles(this, webView);
        jsBridge = new WailsJSBridge(bridge, webView, playerDevice, diagnosticFiles);
        webView.addJavascriptInterface(jsBridge, "wails");
    }

    private WebResourceResponse serveMediaProxy(WebResourceRequest request) {
        java.net.HttpURLConnection connection = null;
        try {
            String query = request.getUrl().getEncodedQuery();
            String path = request.getUrl().getPath() + (query == null ? "" : "?" + query);
            connection = (java.net.HttpURLConnection) new java.net.URL(resolveMediaEndpoint() + path).openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(45000);
            connection.setRequestMethod(request.getMethod());
            for (java.util.Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
                if ("Range".equalsIgnoreCase(header.getKey())) connection.setRequestProperty("Range", header.getValue());
            }
            int status = connection.getResponseCode();
            String mime = connection.getContentType();
            if (mime == null) mime = "application/octet-stream";
            mime = mime.split(";", 2)[0];
            java.util.Map<String, String> headers = new java.util.HashMap<>();
            for (String name : new String[]{"Content-Length", "Content-Range", "Accept-Ranges", "Cache-Control", "X-Content-Type-Options",
                    "Cross-Origin-Resource-Policy", "Content-Security-Policy"}) {
                String value = connection.getHeaderField(name);
                if (value != null) headers.put(name, value);
            }
            InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (input == null) input = new java.io.ByteArrayInputStream(new byte[0]);
            final java.net.HttpURLConnection owned = connection;
            InputStream stream = new java.io.FilterInputStream(input) {
                @Override public void close() throws java.io.IOException {
                    try { super.close(); } finally { owned.disconnect(); }
                }
            };
            String reason = connection.getResponseMessage();
            return new WebResourceResponse(mime, null, status, reason == null ? "HTTP Response" : reason, headers, stream);
        } catch (Exception error) {
            if (connection != null) connection.disconnect();
            Log.e(TAG, "Media proxy transport failed: " + error.getClass().getSimpleName());
            return new WebResourceResponse("text/plain", "UTF-8", 502, "Bad Gateway",
                    new java.util.HashMap<>(), new java.io.ByteArrayInputStream(new byte[0]));
        }
    }

    private synchronized String resolveMediaEndpoint() throws Exception {
        if (mediaEndpoint == null) {
            byte[] data = bridge.serveAsset("/__cczj/android-media", "GET", "{}");
            if (data == null) throw new java.io.IOException("Media bridge unavailable");
            mediaEndpoint = new JSONObject(new String(data, java.nio.charset.StandardCharsets.UTF_8)).getString("endpoint");
            Uri endpoint = Uri.parse(mediaEndpoint);
            if (!"http".equals(endpoint.getScheme()) || !"127.0.0.1".equals(endpoint.getHost())) {
                mediaEndpoint = null;
                throw new java.io.IOException("Invalid media endpoint");
            }
        }
        return mediaEndpoint;
    }

    private void hideFullscreenVideo() { hideFullscreenVideo(""); }
    private void hideFullscreenVideo(String errorCode) {
        if (fullscreenView == null) return;
        FullscreenPolicy policy = activeFullscreen;
        notifyPlayerFullscreen(policy, "exiting", "");
        activeFullscreen = null;
        fullscreenReady = false;
        if (fullscreenLayoutListener != null) fullscreenView.removeOnLayoutChangeListener(fullscreenLayoutListener);
        if (fullscreenDeadline != null) fullscreenView.removeCallbacks(fullscreenDeadline);
        fullscreenLayoutListener = null;
        fullscreenDeadline = null;
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(fullscreenView, null);
        ((android.widget.FrameLayout) findViewById(R.id.main_container)).removeView(fullscreenView);
        webView.evaluateJavascript("document.documentElement.style.removeProperty('--cczj-player-safe-left');document.documentElement.style.removeProperty('--cczj-player-safe-right')", null);
        fullscreenView = null;
        unregisterPlayerBack();
        android.view.View container = findViewById(R.id.main_container);
        container.setFitsSystemWindows(fitsBeforeFullscreen);
        container.setPadding(paddingBeforeFullscreen[0], paddingBeforeFullscreen[1], paddingBeforeFullscreen[2], paddingBeforeFullscreen[3]);
        container.setBackground(containerBeforeFullscreen);
        getWindow().setBackgroundDrawable(windowBeforeFullscreen);
        containerBeforeFullscreen = null;
        windowBeforeFullscreen = null;
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams attributes = getWindow().getAttributes();
            attributes.layoutInDisplayCutoutMode = cutoutBeforeFullscreen;
            getWindow().setAttributes(attributes);
        }
        try { setRequestedOrientation(orientationBeforeFullscreen); }
        catch (RuntimeException failure) { Log.w(TAG, "Unable to restore fullscreen orientation", failure); errorCode = "UNAVAILABLE"; }
        webView.setVisibility(android.view.View.VISIBLE);
        androidx.core.view.WindowCompat.getInsetsController(getWindow(), webView)
                .show(androidx.core.view.WindowInsetsCompat.Type.systemBars());
        applyLaunchBarContrast();
        androidx.core.view.ViewCompat.requestApplyInsets(container);
        android.webkit.WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreenCallback = null;
        try { if (callback != null) callback.onCustomViewHidden(); }
        catch (RuntimeException failure) { Log.w(TAG, "Unable to finish Chromium fullscreen", failure); errorCode = "UNAVAILABLE"; }
        if (policy != null) {
            exitingFullscreen = policy;
            fullscreenExitError = errorCode;
            fullscreenExitLayoutListener = (target, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> finishFullscreenExit(false);
            container.addOnLayoutChangeListener(fullscreenExitLayoutListener);
            fullscreenExitDeadline = () -> finishFullscreenExit(true);
            container.postDelayed(fullscreenExitDeadline, 3000);
            container.post(() -> finishFullscreenExit(false));
        } else {
            WindowManager.LayoutParams attributes = getWindow().getAttributes();
            attributes.rotationAnimation = rotationAnimationBeforeFullscreen;
            getWindow().setAttributes(attributes);
        }
    }

    private void finishFullscreenExit(boolean timedOut) {
        FullscreenPolicy policy = exitingFullscreen;
        if (policy == null) return;
        android.view.View container = findViewById(R.id.main_container);
        if (!timedOut) {
            if (getResources().getConfiguration().orientation != configurationBeforeFullscreen || container.getWidth() <= 0 || container.getHeight() <= 0) return;
            if (configurationBeforeFullscreen == Configuration.ORIENTATION_PORTRAIT && container.getWidth() > container.getHeight()) return;
            if (configurationBeforeFullscreen == Configuration.ORIENTATION_LANDSCAPE && container.getWidth() < container.getHeight()) return;
            if (webView.getWidth() != container.getWidth() - container.getPaddingLeft() - container.getPaddingRight()
                    || webView.getHeight() != container.getHeight() - container.getPaddingTop() - container.getPaddingBottom()) return;
        }
        container.removeOnLayoutChangeListener(fullscreenExitLayoutListener);
        container.removeCallbacks(fullscreenExitDeadline);
        fullscreenExitLayoutListener = null;
        fullscreenExitDeadline = null;
        exitingFullscreen = null;
        WindowManager.LayoutParams attributes = getWindow().getAttributes();
        attributes.rotationAnimation = rotationAnimationBeforeFullscreen;
        getWindow().setAttributes(attributes);
        String code = timedOut && fullscreenExitError.isEmpty() ? "TIMEOUT" : fullscreenExitError;
        fullscreenExitError = "";
        notifyPlayerFullscreen(policy, code.isEmpty() ? "exited" : "error", code);
    }

    private void loadApplication() {
        String url = WAILS_SCHEME + "://" + WAILS_HOST + "/";
        if (DEBUG) Log.d(TAG, "Loading URL: " + url);
        webView.loadUrl(url);
    }

    /**
     * Launch the system camera to capture a photo (video=false) or a video
     * (video=true). The capture is written to a FileProvider URI in the cache and
     * the result is delivered to JS as a "common:capture" event.
     */
    public void launchCameraCapture(boolean video) {
        if (checkSelfPermission("android.permission.CAMERA") != PackageManager.PERMISSION_GRANTED) {
            pendingCaptureIsVideo = video;
            requestPermissions(new String[]{"android.permission.CAMERA"}, CAMERA_PERMISSION_REQUEST);
            return;
        }
        try {
            File dir = new File(getCacheDir(), "captures");
            if (!dir.exists()) dir.mkdirs();
            pendingCaptureFile = new File(dir, "capture_" + System.currentTimeMillis() + (video ? ".mp4" : ".jpg"));
            pendingCaptureIsVideo = video;
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", pendingCaptureFile);
            Intent intent = new Intent(video ? MediaStore.ACTION_VIDEO_CAPTURE : MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, uri);
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            // Don't pre-check with resolveActivity(): Android 11+ package visibility
            // hides other apps' intents unless declared in <queries>, so it can
            // return null even when a camera app exists. Just launch and handle a miss.
            startActivityForResult(intent, video ? VIDEO_CAPTURE_REQUEST : PHOTO_CAPTURE_REQUEST);
        } catch (android.content.ActivityNotFoundException e) {
            bridge.emitEvent("common:capture", "{\"error\":\"no camera app available\"}");
        } catch (Exception e) {
            Log.e(TAG, "launchCameraCapture failed", e);
            bridge.emitEvent("common:capture", "{\"error\":\"capture failed\"}");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == CAMERA_PERMISSION_REQUEST) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                launchCameraCapture(pendingCaptureIsVideo);
            } else {
                bridge.emitEvent("common:capture", "{\"error\":\"camera permission denied\"}");
            }
            return;
        }
        if (bridge != null) {
            bridge.onRequestPermissionsResult(requestCode, grantResults);
        }
    }

    private void handleCaptureResult(int resultCode, @Nullable Intent data) {
        File file = pendingCaptureFile;
        final boolean video = pendingCaptureIsVideo;
        pendingCaptureFile = null;
        if (resultCode != RESULT_OK) {
            bridge.emitEvent("common:capture", "{\"cancelled\":true}");
            return;
        }
        // Some camera apps (commonly for video) ignore EXTRA_OUTPUT and instead
        // return a content URI in the result data; copy that into our cache.
        if ((file == null || !file.exists() || file.length() == 0)
                && data != null && data.getData() != null) {
            String copied = copyUriToCache(data.getData());
            if (copied != null) file = new File(copied);
        }
        final File f = file;
        if (f == null || !f.exists() || f.length() == 0) {
            bridge.emitEvent("common:capture", "{\"cancelled\":true}");
            return;
        }
        new Thread(() -> {
            try {
                JSONObject o = new JSONObject();
                o.put("type", video ? "video" : "photo");
                o.put("path", f.getAbsolutePath());
                o.put("size", f.length());
                if (!video) {
                    String thumb = makePhotoThumbnail(f);
                    if (thumb != null) o.put("thumb", thumb);
                }
                // Stream URL works for both: <video>/<img> load it from the cache
                // via shouldInterceptRequest (Range-enabled), no size limit.
                o.put("streamUrl", captureStreamUrl(f));
                bridge.emitEvent("common:capture", o.toString());
            } catch (Exception e) {
                Log.e(TAG, "handleCaptureResult failed", e);
                bridge.emitEvent("common:capture", "{\"error\":\"result processing failed\"}");
            }
        }).start();
    }

    /** Downscale a captured photo into a base64 JPEG data URL for display in the webview. */
    @Nullable
    private String makePhotoThumbnail(File file) {
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
            int sample = 1;
            while (Math.max(bounds.outWidth, bounds.outHeight) / sample > 640) sample *= 2;
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            Bitmap bmp = BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
            if (bmp == null) return null;
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 70, baos);
            bmp.recycle();
            return "data:image/jpeg;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Build a same-origin URL the webview can stream a capture from. Served by
     * serveCaptureFile (via shouldInterceptRequest); the path is relative to the
     * cache dir so both camera files (captures/) and copied content URIs
     * (wails-picker/) resolve.
     */
    private String captureStreamUrl(File file) {
        String base = getCacheDir().getAbsolutePath() + File.separator;
        String abs = file.getAbsolutePath();
        String rel = abs.startsWith(base) ? abs.substring(base.length()) : file.getName();
        return "/__capture__/" + Uri.encode(rel, "/");
    }

    /**
     * Serve a captured file (under the app cache) to the webview with HTTP Range
     * support, so &lt;video&gt; can stream and seek a clip of any length without
     * inlining it as a data URL.
     */
    private WebResourceResponse serveCaptureFile(String relPath, WebResourceRequest request) {
        try {
            File cache = getCacheDir();
            File file = new File(cache, Uri.decode(relPath));
            // Path-traversal guard: only ever serve files under the cache dir.
            if (!file.getCanonicalPath().startsWith(cache.getCanonicalPath() + File.separator)
                    || !file.exists() || !file.isFile()) {
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                        new java.util.HashMap<>(), new java.io.ByteArrayInputStream(new byte[0]));
            }
            String name = file.getName().toLowerCase();
            String mime = name.endsWith(".mp4") ? "video/mp4"
                    : name.endsWith(".mov") ? "video/quicktime"
                    : name.endsWith(".jpg") || name.endsWith(".jpeg") ? "image/jpeg"
                    : name.endsWith(".png") ? "image/png" : "application/octet-stream";
            long length = file.length();
            java.util.Map<String, String> reqHeaders = request.getRequestHeaders();
            String range = reqHeaders != null ? reqHeaders.get("Range") : null;
            if (range == null && reqHeaders != null) range = reqHeaders.get("range");

            java.util.Map<String, String> headers = new java.util.HashMap<>();
            headers.put("Accept-Ranges", "bytes");
            headers.put("Cache-Control", "no-store");

            if (range != null && range.startsWith("bytes=")) {
                long start = 0, end = length - 1;
                String spec = range.substring(6).trim();
                int dash = spec.indexOf('-');
                if (dash >= 0) {
                    try {
                        if (dash > 0) start = Long.parseLong(spec.substring(0, dash).trim());
                        String e = spec.substring(dash + 1).trim();
                        if (!e.isEmpty()) end = Long.parseLong(e);
                    } catch (NumberFormatException ignored) { }
                }
                if (start < 0) start = 0;
                if (end >= length) end = length - 1;
                if (start > end) { start = 0; end = length - 1; }
                long count = end - start + 1;
                java.io.InputStream in = new java.io.FileInputStream(file);
                long toSkip = start;
                while (toSkip > 0) {
                    long s = in.skip(toSkip);
                    if (s <= 0) break;
                    toSkip -= s;
                }
                headers.put("Content-Range", "bytes " + start + "-" + end + "/" + length);
                headers.put("Content-Length", String.valueOf(count));
                return new WebResourceResponse(mime, null, 206, "Partial Content",
                        headers, new LimitedInputStream(in, count));
            }
            headers.put("Content-Length", String.valueOf(length));
            return new WebResourceResponse(mime, null, 200, "OK", headers,
                    new java.io.FileInputStream(file));
        } catch (Exception e) {
            Log.e(TAG, "serveCaptureFile failed", e);
            return new WebResourceResponse("text/plain", "UTF-8", 500, "Error",
                    new java.util.HashMap<>(), new java.io.ByteArrayInputStream(new byte[0]));
        }
    }

    /** Wraps a stream to yield at most a fixed number of bytes (for Range responses). */
    private static final class LimitedInputStream extends java.io.FilterInputStream {
        private long remaining;
        LimitedInputStream(java.io.InputStream in, long limit) {
            super(in);
            this.remaining = limit;
        }
        @Override public int read() throws java.io.IOException {
            if (remaining <= 0) return -1;
            int b = super.read();
            if (b >= 0) remaining--;
            return b;
        }
        @Override public int read(byte[] b, int off, int len) throws java.io.IOException {
            if (remaining <= 0) return -1;
            int n = super.read(b, off, (int) Math.min(len, remaining));
            if (n > 0) remaining -= n;
            return n;
        }
    }

    /**
     * Launch the system document picker. Results are copied into the app's
     * cache directory so Go receives real filesystem paths. Called by
     * WailsBridge on the main thread.
     */
    public void launchFilePicker(int callbackID, boolean multiple) {
        synchronized (this) {
            if (pendingFilePickerCallbackID != -1) {
                // Only one picker can be in flight
                bridge.filePickerDone(callbackID);
                return;
            }
            pendingFilePickerCallbackID = callbackID;
        }

        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        try {
            startActivityForResult(intent, FILE_PICKER_REQUEST);
        } catch (Exception e) {
            Log.e(TAG, "Failed to launch file picker", e);
            pendingFilePickerCallbackID = -1;
            bridge.filePickerDone(callbackID);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, @Nullable Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == CczjDiagnosticFiles.SAVE_REQUEST) {
            if (diagnosticFiles != null) diagnosticFiles.saveResult(resultCode, data);
            return;
        }
        if (requestCode == CczjWebFileChooser.REQUEST) {
            if (webFileChooser != null) webFileChooser.result(resultCode, data);
            return;
        }
        if (requestCode == PHOTO_CAPTURE_REQUEST || requestCode == VIDEO_CAPTURE_REQUEST) {
            handleCaptureResult(resultCode, data);
            return;
        }
        if (requestCode != FILE_PICKER_REQUEST) {
            return;
        }
        final int callbackID = pendingFilePickerCallbackID;
        pendingFilePickerCallbackID = -1;
        if (callbackID == -1) {
            return;
        }

        final List<Uri> uris = new ArrayList<>();
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                    uris.add(data.getClipData().getItemAt(i).getUri());
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
        }

        // Copy the documents off the main thread, then notify Go
        new Thread(() -> {
            for (Uri uri : uris) {
                String path = copyUriToCache(uri);
                if (path != null) {
                    bridge.filePickerResult(callbackID, path);
                }
            }
            bridge.filePickerDone(callbackID);
        }).start();
    }

    /**
     * Copy a content URI into the app cache and return its filesystem path.
     */
    @Nullable
    private String copyUriToCache(Uri uri) {
        String name = "document";
        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0 && cursor.getString(idx) != null) {
                    name = new File(cursor.getString(idx)).getName();
                }
            }
        } catch (Exception ignored) {
        }

        try {
            File dir = new File(getCacheDir(), "wails-picker/" + System.nanoTime());
            if (!dir.mkdirs()) {
                return null;
            }
            File out = new File(dir, name);
            try (InputStream in = getContentResolver().openInputStream(uri);
                 OutputStream os = new FileOutputStream(out)) {
                if (in == null) {
                    return null;
                }
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                }
            }
            return out.getAbsolutePath();
        } catch (Exception e) {
            Log.e(TAG, "Failed to copy picked document", e);
            return null;
        }
    }

    /**
     * Execute JavaScript in the WebView from the Go side
     */
    public void executeJavaScript(final String js) {
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    // ---- System events ---------------------------------------------------
    // Battery/power, screen lock and network connectivity are surfaced to JS as
    // "system:*" events. The OS broadcasts used here (ACTION_BATTERY_CHANGED,
    // SCREEN_OFF, USER_PRESENT, POWER_SAVE_MODE_CHANGED) are protected system
    // broadcasts, so dynamic registration needs no RECEIVER_* export flag.

    private void registerSystemEventReceivers() {
        // Battery + charging state (sticky broadcast: the current value is
        // delivered to the receiver immediately on registration).
        batteryReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                emitBattery(intent);
            }
        };
        registerReceiver(batteryReceiver, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));

        // Low-power (battery saver) mode toggles → re-emit battery with the flag.
        powerSaveReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                emitBattery(registerSticky(Intent.ACTION_BATTERY_CHANGED));
            }
        };
        registerReceiver(powerSaveReceiver,
                new IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED));

        // Screen lock / unlock. SCREEN_OFF ≈ locked; USER_PRESENT = unlocked.
        screenReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                String action = intent.getAction();
                if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                    emitLock(true);
                } else if (Intent.ACTION_USER_PRESENT.equals(action)) {
                    emitLock(false);
                }
            }
        };
        IntentFilter screenFilter = new IntentFilter();
        screenFilter.addAction(Intent.ACTION_SCREEN_OFF);
        screenFilter.addAction(Intent.ACTION_USER_PRESENT);
        registerReceiver(screenReceiver, screenFilter);

        // Network connectivity / transport type / cellular signal strength.
        connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (connectivityManager != null) {
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) { emitNetwork(network); }
                @Override public void onLost(Network network) { emitNetworkDisconnected(); }
                @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    emitNetwork(network);
                }
            };
            try {
                connectivityManager.registerDefaultNetworkCallback(networkCallback);
            } catch (Exception e) {
                Log.e(TAG, "registerDefaultNetworkCallback failed", e);
            }
        }
    }

    private void unregisterSystemEventReceivers() {
        safeUnregister(batteryReceiver);
        batteryReceiver = null;
        safeUnregister(powerSaveReceiver);
        powerSaveReceiver = null;
        safeUnregister(screenReceiver);
        screenReceiver = null;
        if (connectivityManager != null && networkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Exception ignored) {
            }
            networkCallback = null;
        }
    }

    private void safeUnregister(BroadcastReceiver r) {
        if (r != null) {
            try {
                unregisterReceiver(r);
            } catch (Exception ignored) {
            }
        }
    }

    /** Read the current sticky value for an action without a standing receiver. */
    @Nullable
    private Intent registerSticky(String action) {
        return registerReceiver(null, new IntentFilter(action));
    }

    /** Push current battery / network / theme so a freshly-loaded UI is populated. */
    private void emitSystemSnapshot() {
        emitBattery(registerSticky(Intent.ACTION_BATTERY_CHANGED));
        if (connectivityManager != null) {
            Network active = connectivityManager.getActiveNetwork();
            if (active != null) {
                emitNetwork(active);
            } else {
                emitNetworkDisconnected();
            }
        }
        emitTheme();
    }

    private void emitBattery(@Nullable Intent batteryStatus) {
        try {
            float level = -1f;
            String state = "unknown";
            if (batteryStatus != null) {
                int lvl = batteryStatus.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = batteryStatus.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
                if (lvl >= 0 && scale > 0) {
                    level = lvl / (float) scale;
                }
                switch (batteryStatus.getIntExtra(BatteryManager.EXTRA_STATUS, -1)) {
                    case BatteryManager.BATTERY_STATUS_CHARGING: state = "charging"; break;
                    case BatteryManager.BATTERY_STATUS_FULL: state = "full"; break;
                    case BatteryManager.BATTERY_STATUS_DISCHARGING:
                    case BatteryManager.BATTERY_STATUS_NOT_CHARGING: state = "unplugged"; break;
                    default: state = "unknown"; break;
                }
            }
            boolean lowPower = false;
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                lowPower = pm.isPowerSaveMode();
            }
            JSONObject o = new JSONObject();
            o.put("level", (double) level);
            o.put("state", state);
            o.put("lowPowerMode", lowPower);
            if (bridge != null) bridge.emitSystemEvent("android:BatteryChanged", o.toString());
        } catch (Exception e) {
            Log.e(TAG, "emitBattery failed", e);
        }
    }

    private void emitNetwork(@Nullable Network network) {
        try {
            boolean connected = false;
            String type = "none";
            boolean metered = false;
            Integer signal = null;
            if (connectivityManager != null && network != null) {
                NetworkCapabilities caps = connectivityManager.getNetworkCapabilities(network);
                if (caps != null) {
                    connected = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        type = "wifi";
                    } else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
                        type = "cellular";
                    } else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
                        type = "wired";
                    } else {
                        type = "other";
                    }
                    metered = !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        int s = caps.getSignalStrength();
                        if (s != Integer.MIN_VALUE) {
                            signal = s; // dBm; closer to 0 is a stronger signal
                        }
                    }
                }
            }
            JSONObject o = new JSONObject();
            o.put("connected", connected);
            o.put("type", type);
            o.put("metered", metered);
            if (signal != null) {
                o.put("signal", (int) signal);
            }
            if (bridge != null) bridge.emitSystemEvent("android:NetworkChanged", o.toString());
        } catch (Exception e) {
            Log.e(TAG, "emitNetwork failed", e);
        }
    }

    private void emitNetworkDisconnected() {
        try {
            JSONObject o = new JSONObject();
            o.put("connected", false);
            o.put("type", "none");
            o.put("metered", false);
            if (bridge != null) bridge.emitSystemEvent("android:NetworkChanged", o.toString());
        } catch (Exception ignored) {
        }
    }

    private void emitLock(boolean locked) {
        // Lock/unlock are signals (no payload); name carries the state.
        if (bridge != null) {
            bridge.emitSystemEvent(locked ? "android:ScreenLocked" : "android:ScreenUnlocked", "{}");
        }
    }

    private void emitTheme() {
        try {
            int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
            JSONObject o = new JSONObject();
            // "isDarkMode" matches the context key the desktop platforms use.
            o.put("isDarkMode", mode == Configuration.UI_MODE_NIGHT_YES);
            if (bridge != null) bridge.emitSystemEvent("android:ThemeChanged", o.toString());
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if(themeReveal!=null)themeReveal.cancel(null);
        if (fullscreenView != null) {
            android.view.View view = fullscreenView;
            androidx.core.view.ViewCompat.requestApplyInsets(view);
            view.post(() -> { if (fullscreenView == view) fullscreenLayoutReady(); });
        }
        if (exitingFullscreen != null) findViewById(R.id.main_container).post(() -> finishFullscreenExit(false));
        // Fires for light/dark switches because the manifest lists uiMode in
        // android:configChanges (otherwise the activity would be recreated).
        emitTheme();
    }

    @Override
    protected void onStart() {
        super.onStart();
        // Battery: only monitor system events while the app is visible.
        if (!systemReceiversRegistered) {
            registerSystemEventReceivers();
            systemReceiversRegistered = true;
        }
        if (bridge != null) {
            bridge.onStart();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();recordStartupPhase("resume");
        dramaStopped=false;
        if (drama!=null) drama.background(false);
        if (playerDevice != null) playerDevice.interruption("foreground");
        if (bridge != null) {
            bridge.onResume();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();recordStartupPhase("pause");
        if(themeReveal!=null)themeReveal.cancel(null);
        if (bridge != null) {
            bridge.onPause();
        }
    }

    @Override
    protected void onStop() {
        super.onStop();recordStartupPhase("stop");
        dramaStopped=true;
        if (drama!=null) drama.background(true);
        if (playerDevice != null && !(Build.VERSION.SDK_INT >= 26 && isInPictureInPictureMode())) playerDevice.interruption("background");
        if (systemReceiversRegistered) {
            unregisterSystemEventReceivers();
            systemReceiversRegistered = false;
        }
        if (bridge != null) {
            bridge.onStop();
        }
    }

    @Override
    public void onLowMemory() {
        super.onLowMemory();
        if(themeReveal!=null)themeReveal.cancel(null);
        if (bridge != null) {
            bridge.onLowMemory();
        }
    }

    @Override
    protected void onDestroy() {
        releaseDrama();
        if(themeReveal!=null){themeReveal.cancel(null);themeReveal=null;}
        if (systemBarAnimator != null) { systemBarAnimator.cancel(); systemBarAnimator = null; }
        if (webFileChooser != null) webFileChooser.cancel();
        if (diagnosticFiles != null) diagnosticFiles.close();
        pendingFullscreen = null;
        hideFullscreenVideo();
        if (exitingFullscreen != null) {
            android.view.View container = findViewById(R.id.main_container);
            container.removeOnLayoutChangeListener(fullscreenExitLayoutListener);
            container.removeCallbacks(fullscreenExitDeadline);
            exitingFullscreen = null;
            fullscreenExitLayoutListener = null;
            fullscreenExitDeadline = null;
        }
        unregisterPlayerBack();
        unregisterSystemEventReceivers();
        if (jsBridge != null) {
            jsBridge.shutdown();
            jsBridge = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("wails");
            webView.stopLoading();
        }
        if (playerDevice != null) playerDevice.close();
        if (bridge != null) {
            bridge.detach(this);
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        if(startupTrace!=null){startupTrace.close();startupTrace=null;}
        super.onDestroy();
    }

    private void handleAndroidBack() {
        if (fullscreenView != null) {
            android.view.View target = fullscreenView;
            webView.evaluateJavascript("window.dispatchEvent(new Event('cczj:android-overlay-back', {cancelable:true}))", result -> {
                if (fullscreenView == target && !"false".equals(result)) hideFullscreenVideo();
            });
        } else if (webView != null) {
            webView.evaluateJavascript("window.dispatchEvent(new Event('cczj:android-back', {cancelable:true}))", result -> {
                if ("false".equals(result)) return;
                moveTaskToBack(true);
            });
        } else {
            moveTaskToBack(true);
        }
    }
}
