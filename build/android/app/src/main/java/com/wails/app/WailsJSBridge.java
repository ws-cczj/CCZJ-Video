package com.wails.app;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import com.wails.app.BuildConfig;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/**
 * WailsJSBridge provides the JavaScript interface that allows the web frontend
 * to communicate with the Go backend. This is exposed to JavaScript as the
 * `window.wails` object.
 *
 * Similar to iOS's WKScriptMessageHandler but using Android's addJavascriptInterface.
 */
public class WailsJSBridge {
    private static final String TAG = "WailsJSBridge";
    private static final boolean DEBUG = BuildConfig.DEBUG;

    private final WailsBridge bridge;
    private volatile WebView webView;
    private final CczjPlayerDevice player;
    private final CczjDiagnosticFiles diagnosticFiles;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean closed = new AtomicBoolean(false);
    private final CczjRuntimeDispatcher dispatcher;
    private final CczjMemoryDiagnostics memory;

    public WailsJSBridge(WailsBridge bridge, WebView webView, CczjPlayerDevice player, CczjDiagnosticFiles diagnosticFiles) {
        this.bridge = bridge;
        this.webView = webView;
        this.player = player;
        this.diagnosticFiles = diagnosticFiles;
        this.dispatcher = new CczjRuntimeDispatcher(bridge::handleRuntimeCall, this::sendCallback);
        this.memory = new CczjMemoryDiagnostics(webView.getContext().getApplicationContext());
    }

    /**
     * Stop accepting calls before the Activity releases its WebView. The
     * native call itself is not interruptible, so in-flight work may finish,
     * but it can no longer enqueue JavaScript against the destroyed page.
     */
    public void shutdown() {
        if (!closed.compareAndSet(false, true)) return;
        mainHandler.removeCallbacksAndMessages(this);
        webView = null;
        dispatcher.close();
        memory.close();
    }

    @JavascriptInterface public void dramaCommand(String message) {
        WebView v=webView;
        if (!closed.get() && v!=null && v.getContext() instanceof MainActivity)
            ((MainActivity)v.getContext()).dramaCommand(message);
    }
    @JavascriptInterface public void dramaMove(String owner,float fraction,int duration) {
        WebView v=webView;
        if (!closed.get() && v!=null && v.getContext() instanceof MainActivity)
            ((MainActivity)v.getContext()).dramaMove(owner,fraction,duration);
    }
    @JavascriptInterface public String playerState() { return player.state(); }
    @JavascriptInterface public String memoryState() { return memory.state(); }
    @JavascriptInterface public String memoryAccessSettings() {
        WebView view = webView;
        if (view == null || closed.get()) return "HOST_UNAVAILABLE";
        try {
            view.getContext().startActivity(new android.content.Intent(android.provider.Settings.ACTION_USAGE_ACCESS_SETTINGS,
                    android.net.Uri.parse("package:" + view.getContext().getPackageName())));
            return "";
        } catch (Exception failure) { return "SETTINGS_UNAVAILABLE"; }
    }
    @JavascriptInterface public void startupPhase(String phase) {
        WebView view=webView;
        if(!closed.get()&&view!=null&&view.getContext() instanceof MainActivity)
            ((MainActivity)view.getContext()).recordStartupPhase("frontend_"+phase);
    }
    @JavascriptInterface public String startupState() {
        WebView view = webView;
        if (view == null) return "{}";
        android.content.Context context = view.getContext();
        return context instanceof MainActivity ? ((MainActivity) context).startupState() : "{}";
    }
    @JavascriptInterface public void setSpringIcon(boolean enabled) {
        WebView view = webView;
        if (view == null) return;
        view.post(() -> {
            if (webView == view && view.getContext() instanceof MainActivity) {
                ((MainActivity) view.getContext()).setSpringIcon(enabled);
            }
        });
    }
    @JavascriptInterface public void cacheLaunchBackground(String color) {
        WebView view = webView;
        if (view == null) return;
        android.content.Context context = view.getContext();
        if (context instanceof MainActivity) ((MainActivity) context).cacheLaunchBackground(color);
    }
    @JavascriptInterface public void setSystemBarColor(String color) {
        WebView view = webView;
        if (view != null && view.getContext() instanceof MainActivity)
            ((MainActivity) view.getContext()).setSystemBarColor(color);
    }
    @JavascriptInterface public boolean readerSystemBars(String owner, boolean reading) {
        WebView view = webView;
        if (view == null || closed.get() || owner == null || owner.isEmpty() || owner.length() > 80) return false;
        if (!(view.getContext() instanceof MainActivity)) return false;
        ((MainActivity) view.getContext()).readerSystemBars(owner, reading);
        return true;
    }
    @JavascriptInterface public void setSystemBarColors(String status, String navigation) {
        WebView view = webView;
        if (view != null && view.getContext() instanceof MainActivity)
            ((MainActivity) view.getContext()).setSystemBarColors(status, navigation);
    }
    @JavascriptInterface public void animateSystemBarColors(String status, String navigation, int duration, String easing) {
        WebView view = webView;
        if (view != null && view.getContext() instanceof MainActivity)
            ((MainActivity) view.getContext()).animateSystemBarColors(status, navigation, duration, easing);
    }
    @JavascriptInterface public boolean themeRevealPrepare(String id,double x,double y,double radius,double left,double top,double width,double height) {
        WebView view=webView;
        if(closed.get() || view==null || !(view.getContext() instanceof MainActivity) || id==null || !id.matches("[0-9-]{1,64}"))return false;
        for(double value:new double[]{x,y,radius,left,top,width,height})if(Double.isNaN(value)||Double.isInfinite(value)||value<0||value>2)return false;
        if(width<=0||height<=0||left+width>1.01||top+height>1.01)return false;
        ((MainActivity)view.getContext()).prepareThemeReveal(id,x,y,radius,left,top,width,height);return true;
    }
    @JavascriptInterface public void themeRevealPlay(String id,int duration) {
        WebView view=webView;
        if(!closed.get()&&view!=null&&view.getContext() instanceof MainActivity)((MainActivity)view.getContext()).playThemeReveal(id,duration);
    }
    @JavascriptInterface public void themeRevealCancel(String id) {
        WebView view=webView;
        if(!closed.get()&&view!=null&&view.getContext() instanceof MainActivity)((MainActivity)view.getContext()).cancelThemeReveal(id);
    }
    @JavascriptInterface public void playerVolume(double value) { player.volume(value); }
    @JavascriptInterface public void playerBrightness(double value) { player.brightness(value); }
    @JavascriptInterface public void playerRestoreBrightness() { player.restoreBrightness(); }
    @JavascriptInterface public void playerEnterPip(int width, int height) { player.pip(width, height); }
    @JavascriptInterface public void playerMulticast(boolean enabled) { player.multicast(enabled); }
    @JavascriptInterface public String playerCastInterfaces() { return player.castInterfaces(); }
    @JavascriptInterface public String playerOpenCastSettings() { return player.openCastSettings(); }
    @JavascriptInterface public String playerPrepareFullscreen(String id, String orientation) {
        WebView view = webView;
        if (view == null || closed.get() || !(view.getContext() instanceof MainActivity)) return "UNAVAILABLE";
        return ((MainActivity) view.getContext()).preparePlayerFullscreen(id, orientation);
    }
    @JavascriptInterface public void playerFinishFullscreen(String id) {
        WebView view = webView;
        if (view != null && !closed.get() && view.getContext() instanceof MainActivity)
            ((MainActivity) view.getContext()).finishPlayerFullscreen(id);
    }
    @JavascriptInterface public void playerFullscreenPolicy(String id, String orientation, boolean locked) {
        WebView view = webView;
        if (view != null && !closed.get() && view.getContext() instanceof MainActivity)
            ((MainActivity) view.getContext()).updatePlayerFullscreenPolicy(id, orientation, locked);
    }
    @JavascriptInterface public String diagnosticShare(String path) { return diagnosticFiles.share(path); }
    @JavascriptInterface public String diagnosticSave(String path, String id) {
        return closed.get() ? "UNAVAILABLE" : diagnosticFiles.save(path, id);
    }
    @JavascriptInterface public boolean diagnosticSavesToDownloads() {
        return CczjDiagnosticFiles.savesToDownloads();
    }
    @JavascriptInterface public boolean diagnosticOpenSaved(String id) {
        return !closed.get() && diagnosticFiles.openSaved(id);
    }
    @JavascriptInterface public String openExternalURL(String url) {
        WebView view = webView;
        if (view == null || closed.get() || !(view.getContext() instanceof android.app.Activity)) return "Android host unavailable";
        if (url == null || url.length() > 8192) return "Invalid web address";
        android.net.Uri target = android.net.Uri.parse(url);
        if (!("https".equalsIgnoreCase(target.getScheme()) || "http".equalsIgnoreCase(target.getScheme()))
                || target.getHost() == null || target.getHost().isEmpty()) return "Invalid web address";
        android.app.Activity activity = (android.app.Activity) view.getContext();
        FutureTask<String> launch = new FutureTask<>(() -> {
            if (closed.get() || activity.isFinishing() || activity.isDestroyed()) return "Android host unavailable";
            try {
                activity.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, target)
                    .addCategory(android.content.Intent.CATEGORY_BROWSABLE));
                return "";
            } catch (Exception error) {
                Log.w(TAG, "Unable to open system browser", error);
                return "Unable to open system browser";
            }
        });
        activity.runOnUiThread(launch);
        try { return launch.get(5, TimeUnit.SECONDS); }
        catch (InterruptedException error) { Thread.currentThread().interrupt(); return "Browser launch interrupted"; }
        catch (Exception error) { return "Unable to open system browser"; }
        finally { if (!launch.isDone()) launch.cancel(false); }
    }
    @JavascriptInterface public String installApk(String path) {
        WebView view = webView;
        if (view == null || closed.get() || !(view.getContext() instanceof android.app.Activity)) return "Android host unavailable";
        return new CczjUpdateInstaller((android.app.Activity) view.getContext()).install(path);
    }
    @JavascriptInterface public void exitApp() {
        WebView view = webView;
        if (view == null || closed.get()) return;
        view.post(() -> {
            if (closed.get()) return;
            android.content.Context context = view.getContext();
            if (context instanceof android.app.Activity) ((android.app.Activity) context).finishAndRemoveTask();
        });
    }

    /**
     * Send a message to Go and return the response synchronously.
     * Called from JavaScript: wails.invoke(message)
     *
     * @param message The message to send (JSON string)
     * @return The response from Go (JSON string)
     */
    @JavascriptInterface
    public String invoke(String message) {
        if (closed.get()) return "{\"error\":\"Bridge closed\"}";
        if (DEBUG) Log.d(TAG, "Invoke called: " + message);
        return bridge.handleMessage(message);
    }

    /**
     * Send a message to Go asynchronously.
     * The response will be sent back via a callback.
     * Called from JavaScript: wails.invokeAsync(callbackId, message)
     *
     * @param callbackId The callback ID to use for the response
     * @param message The message to send (JSON string)
     */
    @JavascriptInterface
    public void invokeAsync(final String callbackId, final String payload) {
        if (closed.get()) return;
        if (DEBUG) Log.d(TAG, "InvokeAsync called: " + payload);

        try {
            JSONObject request = new JSONObject(payload);
            int object = request.optInt("object", -1);
            JSONObject args = request.optJSONObject("args");
            String callID = args == null ? null : args.optString("call-id", null);
            if (object == 10 && callID != null) {
                dispatcher.cancel(callbackId, callID, payload);
                return;
            }
            String cancelPayload = null;
            if (object == 0 && callID != null) {
                JSONObject cancel = new JSONObject(payload);
                cancel.put("object", 10);
                cancel.put("method", 0);
                cancel.put("args", new JSONObject().put("call-id", callID));
                cancelPayload = cancel.toString();
            }
            dispatcher.submit(callbackId, payload, object == 0 ? callID : null, cancelPayload);
        } catch (Exception failure) {
            sendCallback(callbackId, null, "Invalid Android runtime request");
        }
    }

    /**
     * Log a message from JavaScript to Android's logcat
     * Called from JavaScript: wails.log(level, message)
     *
     * @param level The log level (debug, info, warn, error)
     * @param message The message to log
     */
    @JavascriptInterface
    public void log(String level, String message) {
        switch (level.toLowerCase()) {
            case "debug":
                Log.d(TAG + "/JS", message);
                break;
            case "info":
                Log.i(TAG + "/JS", message);
                break;
            case "warn":
                Log.w(TAG + "/JS", message);
                break;
            case "error":
                Log.e(TAG + "/JS", message);
                break;
            default:
                Log.v(TAG + "/JS", message);
                break;
        }
    }

    /**
     * Get the platform name
     * Called from JavaScript: wails.platform()
     *
     * @return "android"
     */
    @JavascriptInterface
    public String platform() {
        return "android";
    }

    /**
     * Check if we're running in debug mode
     * Called from JavaScript: wails.isDebug()
     *
     * @return true if debug build, false otherwise
     */
    @JavascriptInterface
    public boolean isDebug() {
        return BuildConfig.DEBUG;
    }

    /**
     * Send a callback response to JavaScript
     */
    private void sendCallback(String callbackId, String result, String error) {
        final String js;
        if (error != null) {
            js = String.format(
                    "window._wailsAndroidCallback && window._wailsAndroidCallback('%s', null, '%s');",
                    escapeJsString(callbackId),
                    escapeJsString(error)
            );
        } else {
            js = String.format(
                    "window._wailsAndroidCallback && window._wailsAndroidCallback('%s', '%s', null);",
                    escapeJsString(callbackId),
                    escapeJsString(result != null ? result : "")
            );
        }

        if (closed.get()) return;
        mainHandler.postAtTime(() -> {
            if (closed.get()) return;
            WebView view = webView;
            if (view != null) view.evaluateJavascript(js, null);
        }, this, SystemClock.uptimeMillis());
    }

    private String escapeJsString(String str) {
        if (str == null) return "";
        return str.replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                // JS line terminators (U+2028/U+2029) must be escaped too; built via
                // (char) casts so the Java lexer does not reinterpret them as newlines.
                .replace(String.valueOf((char) 0x2028), "\\u2028")
                .replace(String.valueOf((char) 0x2029), "\\u2029");
    }
}
