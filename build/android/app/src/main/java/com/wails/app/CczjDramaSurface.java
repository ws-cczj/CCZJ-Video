package com.wails.app;

import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.Surface;
import android.view.TextureView;
import android.view.animation.PathInterpolator;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.ResolvingDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.common.Timeline;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.source.preload.DefaultPreloadManager;

import org.json.JSONObject;
import java.io.IOException;

/** One view, output surface and player per active short-drama scene.
 * All mutations, including player callbacks, are serialized on the UI thread. */
final class CczjDramaSurface implements TextureView.SurfaceTextureListener, Player.Listener {
    private final MainActivity activity;
    private final WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final FrameLayout clip;
    private final TextureView texture;
    private final String endpoint;
    private SurfaceTexture retained;
    private Surface output;
    private ExoPlayer player;
    private DefaultPreloadManager preloader;
    private MediaItem preparedItem, playingItem;
    private String activeMediaId="";
    private boolean advanced, nextReady, awaitingTexture;
    private final Runnable frameDeadline = this::finishFirstFrame;
    private void finishFirstFrame() {
        // A paused stream can deliver its only texture update just before
        // Media3 reports the first decoded frame.
        if (!closed && awaitingTexture && texture.isAvailable()) reveal(false);
    }
    private final Runnable expireNext = () -> {
        // Drop stalled preloads once. A completed source remains available
        // until handoff, displacement or teardown.
        if (preparedItem!=null && !nextReady) { dropNext(); queued=""; }
    };
    private String owner = "", fit = "auto", current = "", queued = "";
    private long itemNumber;
    private int revision, width, height;
    private boolean rendered, ended, stopped, resume, closed;
    private final Runnable progress = new Runnable() {
        @Override public void run() {
            if (closed || stopped || player == null || !player.isPlaying()) return;
            maybePrepareNext();
            report("progress");
            ui.postDelayed(this, 400);
        }
    };

    CczjDramaSurface(MainActivity host, WebView view, String prefix) {
        activity = host;
        web = view;
        endpoint = prefix + "/__cczj/android-hls?u=";
        clip = new FrameLayout(host);
        clip.setBackgroundColor(Color.BLACK);
        clip.setClipChildren(true);
        texture = new TextureView(host);
        texture.setOpaque(false);
        texture.setSurfaceTextureListener(this);
        clip.addView(texture, new FrameLayout.LayoutParams(-1, -1));
        texture.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob) -> layoutPicture());
        FrameLayout parent = host.findViewById(R.id.main_container);
        parent.addView(clip, 0, new FrameLayout.LayoutParams(1, 1));
        web.setBackgroundColor(Color.TRANSPARENT);
    }

    private void ensurePlayer() {
        if (player != null) return;
        // Reject any URI not rewritten by this app's capability-scoped proxy,
        // including nested playlists, initialization segments and encryption keys.
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setConnectTimeoutMs(5000).setReadTimeoutMs(12000);
        ResolvingDataSource.Factory data = new ResolvingDataSource.Factory(http, spec -> {
            if (!spec.uri.toString().startsWith(endpoint)) throw new IOException("Unexpected drama resource");
            return spec;
        });
        DefaultLoadControl load = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(5000, 18000, 650, 1700)
                .setTargetBufferBytes(24 * 1024 * 1024)
                .setPrioritizeTimeOverSizeThresholds(false).build();
        DefaultPreloadManager.Builder builder = new DefaultPreloadManager.Builder(activity, rank ->
                rank == 1 ? new DefaultPreloadManager.Status(
                        DefaultPreloadManager.Status.STAGE_LOADED_FOR_DURATION_MS, 1500) : null)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(data))
                .setLoadControl(load);
        preloader = builder.build();
        preloader.addListener(new androidx.media3.exoplayer.source.preload.BasePreloadManager.Listener() {
            @Override public void onCompleted(MediaItem mediaItem) {
                if (mediaItem.equals(preparedItem)) nextReady=true;
            }
            @Override public void onError(androidx.media3.exoplayer.source.preload.PreloadException error) {
                if (!closed && error.mediaItem.equals(preparedItem)) {
                    dropNext();
                    queued="";
                }
            }
        });
        player = builder.buildExoPlayer();
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true);
        player.setHandleAudioBecomingNoisy(true);
        player.addListener(this);
        player.addAnalyticsListener(new AnalyticsListener() {
            @Override public void onRenderedFirstFrame(EventTime event,Object surface,long renderTimeMs) {
                if (closed || rendered || surface!=output || event.timeline.isEmpty()
                        || event.windowIndex<0 || event.windowIndex>=event.timeline.getWindowCount()) return;
                MediaItem origin=event.timeline.getWindow(event.windowIndex,new Timeline.Window()).mediaItem;
                if (!origin.mediaId.equals(activeMediaId)) return;
                awaitingTexture=true;
                ui.removeCallbacks(frameDeadline);
                ui.postDelayed(frameDeadline,120);
            }
        });
        if (output != null && output.isValid()) player.setVideoSurface(output);
    }

    private MediaItem item(String encoded) {
        if (encoded.length() > 10924 || !encoded.matches("[A-Za-z0-9_-]+")) throw new IllegalArgumentException();
        return new MediaItem.Builder().setMediaId(Long.toString(++itemNumber)).setUri(Uri.parse(endpoint + encoded))
                .setMimeType(MimeTypes.APPLICATION_M3U8).build();
    }

    private void dropNext() {
        ui.removeCallbacks(expireNext);
        if (preparedItem!=null) {
            preloader.remove(preparedItem);
            preparedItem=null;
        }
    }
    private void maybePrepareNext() {
        if (closed || stopped || !rendered || !player.isPlaying() || preparedItem!=null || queued.isEmpty()) return;
        long ahead=player.getBufferedPosition()-player.getCurrentPosition();
        if (ahead<4000 && (player.getDuration()<=0 || player.getBufferedPosition()+200<player.getDuration())) return;
        try {
            nextReady=false;
            preparedItem=item(queued);
            preloader.add(preparedItem,1);
            preloader.setCurrentPlayingIndex(0);
            preloader.invalidate();
            ui.postDelayed(expireNext, 12000);
        } catch (RuntimeException failure) {
            dropNext();
            queued="";
        }
    }
    boolean owns(String token) { return !closed && owner.equals(token); }
    void apply(JSONObject command) {
        if (closed) return;
        String token = command.optString("owner");
        String action = command.optString("action");
        int serial = command.optInt("revision");
        if (action.equals("load")) {
            if (owner.equals(token) && serial <= revision) return;
            ensurePlayer();
            player.pause();
            owner = token;
            revision = serial;
            String source = command.optString("source");
            long start = Math.max(0,command.optLong("position"));
            MediaSource warm = source.equals(queued) && preparedItem!=null ? preloader.getMediaSource(preparedItem) : null;
            advanced=warm!=null && nextReady;
            MediaItem prior=playingItem;
            ui.removeCallbacks(expireNext);
            geometry(command);
            ui.removeCallbacks(frameDeadline);
            awaitingTexture=false;
            rendered = false;
            ended = false;
            current = source;
            queued = "";
            if (player.getPlaybackParameters().speed!=1f) player.setPlaybackSpeed(1f);
            if (warm!=null) {
                activeMediaId=preparedItem.mediaId;
                playingItem=preparedItem;
                preparedItem=null;
                player.setMediaSource(warm,start);
            } else {
                dropNext();
                playingItem=null;
                MediaItem incoming=item(source);
                activeMediaId=incoming.mediaId;
                player.setMediaItem(incoming,start);
            }
            if (prior!=null) preloader.remove(prior);
            player.prepare();
            resume = command.optBoolean("play",true);
            if (resume && !stopped) player.play();
            report("loading");
            return;
        }
        if (!owns(token) || serial != revision || player == null) return;
        switch (action) {
            case "next": {
                String next = command.optString("source");
                if (next.equals(current)) next = "";
                if (queued.equals(next)) return;
                dropNext();
                queued=next;
                maybePrepareNext();
                break;
            }
            case "layout": geometry(command); break;
            case "pause": resume = false; player.pause(); report("progress"); break;
            case "play":
                if (ended) { ended=false; player.seekTo(0,0); }
                resume = true;
                if (!stopped) player.play();
                break;
            case "seek":
                ended=false;
                player.seekTo(0,Math.max(0,command.optLong("position")));
                report("progress");
                break;
            case "speed": player.setPlaybackSpeed((float)Math.max(1,Math.min(4,command.optDouble("rate",1)))); break;
            case "mute": player.setVolume(command.optBoolean("muted") ? 0f : 1f); break;
        }
    }

    private void geometry(JSONObject c) {
        float scale = web.getWidth() / (float)Math.max(1,c.optInt("viewport"));
        int w = Math.min(web.getWidth(),Math.max(1,Math.round(c.optInt("width")*scale)));
        int h = Math.min(web.getHeight(),Math.max(1,Math.round(c.optInt("height")*scale)));
        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams)clip.getLayoutParams();
        params.width = w;
        params.height = h;
        params.leftMargin = Math.max(0,Math.round(c.optInt("left")*scale));
        params.topMargin = Math.max(0,Math.round(c.optInt("top")*scale));
        clip.setLayoutParams(params);
        fit = c.optString("fit","auto");
        layoutPicture();
    }

    private void layoutPicture() {
        int w=texture.getWidth(), h=texture.getHeight();
        if (closed || width<=0 || height<=0 || w<=0 || h<=0) return;
        float ratio=(float)width*h/(height*(float)w);
        boolean cover=fit.equals("cover") || (fit.equals("auto") && height>width && ratio>=1 && ratio<=1.09);
        boolean byWidth=fit.equals("width") || (!fit.equals("height") && (cover ? ratio<1 : ratio>=1));
        Matrix transform = new Matrix();
        if (!fit.equals("fill")) transform.setScale(byWidth?1:ratio,byWidth?1/ratio:1,w*.5f,h*.5f);
        texture.setTransform(transform);
    }

    void move(float fraction, int duration) {
        if (closed || !Float.isFinite(fraction)) return;
        float y=Math.max(-1f,Math.min(1f,fraction))*clip.getHeight();
        texture.animate().cancel();
        if (duration<=0) texture.setTranslationY(y);
        else texture.animate().translationY(y).setDuration(Math.min(1000,duration))
                .setInterpolator(new PathInterpolator(.2f,.8f,.2f,1)).start();
    }

    @Override public void onSurfaceTextureAvailable(SurfaceTexture incoming,int w,int h) {
        if (closed) return;
        if (retained != null && retained != incoming && output != null && output.isValid()) {
            try {
                texture.setSurfaceTexture(retained);
                layoutPicture();
                return;
            } catch (RuntimeException failure) {
                if (player!=null) player.clearVideoSurface();
                output.release();
                retained.release();
                retained=null;
                output=null;
            }
        }
        if (retained!=incoming) {
            if (player!=null && output!=null) player.clearVideoSurface();
            if (output!=null) output.release();
            if (retained!=null) retained.release();
        }
        retained=incoming;
        if (output==null || !output.isValid()) {
            if (output!=null) output.release();
            output=new Surface(incoming);
        }
        if (player!=null) player.setVideoSurface(output);
        layoutPicture();
    }
    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture value) {
        return closed || value!=retained;
    }
    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture value,int w,int h) { layoutPicture(); }
    @Override public void onSurfaceTextureUpdated(SurfaceTexture value) {
        if (!closed && awaitingTexture && value==retained) reveal(true);
    }
    private void reveal(boolean updated) {
        ui.removeCallbacks(frameDeadline);
        awaitingTexture=false;
        rendered=true;
        report(updated ? "frame" : "decoded");
    }
    @Override public void onVideoSizeChanged(VideoSize size) {
        width=Math.round(size.width*size.pixelWidthHeightRatio);
        height=size.height;
        layoutPicture();
    }
    @Override public void onIsPlayingChanged(boolean playing) {
        ui.removeCallbacks(progress);
        clip.setKeepScreenOn(playing);
        if (playing) ui.post(progress);
        else if (!nextReady && stopped) dropNext();
        report("state");
    }
    @Override public void onPlayerError(PlaybackException error) {
        awaitingTexture=false;
        ui.removeCallbacks(frameDeadline);
        report("error");
    }
    @Override public void onPlaybackStateChanged(int state) {
        if (state==Player.STATE_BUFFERING && !nextReady && rendered) dropNext();
        if (state==Player.STATE_ENDED) {
            if (awaitingTexture) reveal(false);
            finish();
        }
        else report("state");
    }
    @Override public void onPlayWhenReadyChanged(boolean play,int reason) {
        if (!play && (reason==Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS
                || reason==Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY)) {
            resume=false;
            report("interrupted");
        }
        report("state");
    }
    private void finish() {
        if (!ended && rendered) { ended=true; report("ended"); }
    }
    private void report(String kind) {
        if (closed || player==null || owner.isEmpty()) return;
        long duration=Math.max(0,player.getDuration());
        String event="{owner:"+JSONObject.quote(owner)+",revision:"+revision+",kind:"+JSONObject.quote(kind)
            +",position:"+Math.max(0,player.getCurrentPosition())+",duration:"+duration
            +",buffered:"+Math.max(0,player.getBufferedPosition())+",playing:"+player.isPlaying()
            +",warm:"+advanced+",wanted:"+player.getPlayWhenReady()+",buffering:"+(player.getPlaybackState()==Player.STATE_BUFFERING)+"}";
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('cczj:drama',{detail:"+event+"}))",null);
    }
    void background(boolean hidden) {
        if (closed || stopped==hidden) return;
        stopped=hidden;
        if (player==null) return;
        if (hidden) {
            dropNext();
            resume=player.getPlayWhenReady();
            player.pause();
            report("progress");
        } else if (resume) player.play();
    }
    void close() {
        if (closed) return;
        closed=true;
        ui.removeCallbacksAndMessages(null);
        texture.animate().cancel();
        if (preloader!=null) { preloader.release(); preloader=null; }
        if (player!=null) {
            player.removeListener(this);
            player.clearVideoSurface();
            player.release();
            player=null;
        }
        boolean attached=texture.isAvailable() && texture.getSurfaceTexture()==retained;
        if (output!=null) output.release();
        if (!attached && retained!=null) retained.release();
        retained=null;
        output=null;
        texture.setSurfaceTextureListener(null);
        ((FrameLayout)clip.getParent()).removeView(clip);
    }
}
