package proxy

import (
	"bufio"
	"bytes"
	"cczjVideo/app/netbudget"
	"cczjVideo/app/netpolicy"
	"cczjVideo/app/netstats"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptrace"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	maxPlaylistBytes  = 16 << 20
	hlsHeaderBudget   = 30 * time.Second
	hlsPlaylistBudget = 30 * time.Second
	hlsReadIdle       = 30 * time.Second
)

// maxRefBytes 限制调用方塞进来的引用页长度。超长直接忽略，退回按上游 URL 自己推导。
const maxRefBytes = 1024

var playlistURIAttribute = regexp.MustCompile(`URI="([^"]+)"`)

// HLSService is a loopback-only, streaming proxy for HLS playlists and media.
// It exists so the WebView never needs cross-origin access to an upstream CDN.
type HLSService struct {
	client *http.Client
}

// NewHLSService creates a handler mounted by Wails' same-origin asset server.
func NewHLSService() *HLSService { return NewHLSServiceWithBudget(nil) }

func NewHLSServiceWithBudget(budget *netbudget.Budget) *HLSService {
	// jar 让「发片段的第二跳」带上第一跳拿到的 Set-Cookie：不少 CDN 先在同一批
	// 请求里下个会话 cookie，再在后续片段上校验它。cookiejar 按标准域名作用域
	// 存取消协，不会把 A 站的 cookie 发给 B 站；而响应侧永远不把上游的 Set-Cookie
	// 转回 WebView（见 copyStreamHeaders 的白名单），避免上游把 cookie 写进本地。
	jar, _ := cookiejar.New(nil)
	s := &HLSService{}
	s.client = &http.Client{
		Jar: jar,
		// 计数层贴在真正干活的 Transport 外面：播放流量（m3u8 + 分片）是诊断页
		// 「网络吞吐」里最该被看见的一类，而分片是流式转发，只有在读路径上才数得准。
		Transport: netpolicy.WrapTransport(string(netstats.CategoryPlayback), netstats.WrapTransport(netstats.CategoryPlayback, &http.Transport{
			MaxIdleConns:          64,
			MaxIdleConnsPerHost:   12,
			IdleConnTimeout:       90 * time.Second,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 20 * time.Second,
			DialContext:           SafeDialContext,
		})),
		CheckRedirect: func(req *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	if budget != nil {
		s.client.Transport = budget.Wrap("playback", s.client.Transport)
	}
	return s
}

func (s *HLSService) Close() { s.client.CloseIdleConnections() }

// SafeDialContext validates the address at the moment it is dialled. This
// closes the DNS-rebinding gap between ValidateTarget and Transport's lookup.
//
// 它是导出的，因为出网的 transport 不止 proxy 一个：HLS 代理、图片代理、线路测速
// 与 app/provider（小说/漫画的资源载入）都用同一份。SSRF 判据是那种"两份实现
// 各自漂移、其中一份出现洞"的代码，所以这里只允许有一份。
func SafeDialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, fmt.Errorf("resolve proxy upstream: %w", err)
	}
	if len(addresses) == 0 {
		return nil, fmt.Errorf("proxy upstream has no address")
	}
	for _, address := range addresses {
		if !allowPrivateTargets.Load() && !IsPublicAddr(address) {
			return nil, fmt.Errorf("proxy upstream resolved to a non-public address")
		}
	}
	dialer := &net.Dialer{Timeout: 20 * time.Second, KeepAlive: 30 * time.Second}
	var lastErr error
	for index, address := range addresses {
		// Reserve time for other validated addresses when a route is unreachable.
		// The original hostname remains on the HTTP request for TLS and Host.
		attemptLimit := 20 * time.Second
		if len(addresses) > 1 {
			attemptLimit = 3 * time.Second
		}
		if deadline, ok := ctx.Deadline(); ok {
			attemptLimit = min(attemptLimit, time.Until(deadline)/time.Duration(len(addresses)-index))
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		attempt, cancel := context.WithTimeout(ctx, attemptLimit)
		conn, err := dialer.DialContext(attempt, network, net.JoinHostPort(address.String(), port))
		cancel()
		if err == nil {
			return conn, nil
		}
		lastErr = err
	}
	return nil, lastErr
}

// URL returns a stable same-origin proxy URL for an upstream HLS resource.
func (s *HLSService) URL(raw string) string {
	return s.urlFor(raw, "")
}

// urlFor 把引用页一起编进代理地址：改写播放列表时，列表里每个子资源都要知道
// 「是谁把我拉下来的」，否则重写成裸 URL 后只能拿子资源自己的域当 Referer，
// 而鉴权看的通常是父播放列表的域。
func (s *HLSService) urlFor(raw, referer string) string {
	out := "/__cczj/hls?u=" + base64.RawURLEncoding.EncodeToString([]byte(raw))
	if referer != "" {
		out += "&ref=" + base64.RawURLEncoding.EncodeToString([]byte(referer))
	}
	return out
}

// RefererOrigin 只保留 scheme://host/。路径、query、任何 userinfo 一律丢掉：
// 域正是 CDN 引用页校验要看的部分，而截断成 origin 让这个参数不能被用来
// 冒充任意 URL 的引用页。
func RefererOrigin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	return u.Scheme + "://" + u.Host + "/"
}

// playlistProxyTiming describes the upstream work for one WebView response.
type playlistProxyTiming struct {
	mu                    sync.Mutex
	started               time.Time
	getConn, wroteRequest time.Time
	connection, waitByte  time.Duration
	attempts              int
}

func (t *playlistProxyTiming) trace(ctx context.Context) context.Context {
	return httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		GetConn: func(string) {
			t.mu.Lock()
			t.getConn = time.Now()
			t.wroteRequest = time.Time{}
			t.attempts++
			t.mu.Unlock()
		},
		GotConn: func(httptrace.GotConnInfo) {
			t.mu.Lock()
			if !t.getConn.IsZero() {
				t.connection += time.Since(t.getConn)
				t.getConn = time.Time{}
			}
			t.mu.Unlock()
		},
		WroteRequest: func(info httptrace.WroteRequestInfo) {
			if info.Err != nil {
				return
			}
			t.mu.Lock()
			t.wroteRequest = time.Now()
			t.mu.Unlock()
		},
		GotFirstResponseByte: func() {
			t.mu.Lock()
			if !t.wroteRequest.IsZero() {
				t.waitByte += time.Since(t.wroteRequest)
				t.wroteRequest = time.Time{}
			}
			t.mu.Unlock()
		},
	})
}

func (t *playlistProxyTiming) write(h http.Header, fetch, body, rewrite time.Duration, status int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	connection, waitByte := t.connection, t.waitByte
	// Include an unfinished phase up to the upstream return, including failures.
	fetchEnded := t.started.Add(fetch)
	if !t.getConn.IsZero() {
		connection += max(0, fetchEnded.Sub(t.getConn))
	}
	if !t.wroteRequest.IsZero() {
		waitByte += max(0, fetchEnded.Sub(t.wroteRequest))
	}
	h.Set("X-CCZJ-Playlist-Timing", fmt.Sprintf("%d,%d,%d,%d,%d,%d,%d",
		fetch.Milliseconds(), body.Milliseconds(), rewrite.Milliseconds(),
		connection.Milliseconds(), waitByte.Milliseconds(), t.attempts, status))
}

// ServeHTTP serves playlists and segments through the Wails asset middleware.
func (s *HLSService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		setHLSCORS(w, r)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	setHLSCORS(w, r)
	raw, err := base64.RawURLEncoding.DecodeString(r.URL.Query().Get("u"))
	if err != nil || len(raw) == 0 || len(raw) > 8192 {
		http.Error(w, "invalid upstream URL", http.StatusBadRequest)
		return
	}
	upstream, err := parsePublicHTTPURL(string(raw))
	if err != nil {
		http.Error(w, "invalid upstream URL", http.StatusBadRequest)
		return
	}
	referer := ""
	if enc := r.URL.Query().Get("ref"); enc != "" && len(enc) <= maxRefBytes {
		if decoded, decErr := base64.RawURLEncoding.DecodeString(enc); decErr == nil {
			referer = RefererOrigin(string(decoded))
		}
	}
	if referer == "" {
		referer = RefererOrigin(upstream.String())
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	knownPlaylist := hasPlaylistExtension(upstream)
	if knownPlaylist {
		playlistCtx, cancelPlaylist := context.WithTimeout(ctx, hlsPlaylistBudget)
		defer cancelPlaylist()
		ctx = playlistCtx
	}
	var timing *playlistProxyTiming
	fetchStarted := time.Now()
	localPlaylist := r.URL.Path == "/__cczj/hls"
	if localPlaylist && knownPlaylist {
		timing = &playlistProxyTiming{started: fetchStarted}
		ctx = timing.trace(ctx)
	}
	resp, finalURL, err := s.fetch(ctx, upstream, segmentRange(r, upstream), referer)
	if err != nil {
		if timing != nil {
			timing.write(w.Header(), time.Since(fetchStarted), 0, 0, 0)
		}
		http.Error(w, "upstream request failed", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	sniff, _ := r.Context().Value(hlsSniffPlaylistKey{}).(bool)
	rewrites := responseIsPlaylist(resp, finalURL, sniff) &&
		resp.StatusCode >= 200 && resp.StatusCode < 300
	if rewrites && !knownPlaylist {
		timer := time.AfterFunc(hlsPlaylistBudget, cancel)
		defer timer.Stop()
	}
	if rewrites && resp.StatusCode != http.StatusOK {
		// 上游按 Range 回了半张播放列表。重写必须基于完整列表，否则会发布一张
		// 尾部集数被截掉的「合法」列表，用户看到的是能放但少几集——比直接报错更难查。
		// 不带 Range 重取一次；再拿不到 200 就放弃重写，走下面的原样转发。
		resp.Body.Close()
		resp, finalURL, err = s.fetch(ctx, upstream, "", referer)
		if err != nil {
			http.Error(w, "upstream request failed", http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		rewrites = resp.StatusCode == http.StatusOK &&
			responseIsPlaylist(resp, finalURL, sniff)
	}
	if rewrites {
		bodyStarted := time.Now()
		fetchDuration := bodyStarted.Sub(fetchStarted)
		body, err := io.ReadAll(io.LimitReader(resp.Body, maxPlaylistBytes+1))
		bodyDuration := time.Since(bodyStarted)
		if err != nil {
			if timing != nil {
				timing.write(w.Header(), fetchDuration, bodyDuration, 0, resp.StatusCode)
			}
			http.Error(w, "playlist read failed", http.StatusBadGateway)
			return
		}
		if len(body) > maxPlaylistBytes {
			http.Error(w, "playlist response too large", http.StatusBadGateway)
			return
		}
		if observe, ok := r.Context().Value(hlsPlaylistObserveKey{}).(func(string)); ok {
			if !bytes.HasPrefix(bytes.TrimSpace(body), []byte("#EXTM3U")) {
				http.Error(w, "invalid playlist", http.StatusBadGateway)
				return
			}
			observe(string(body))
		}
		if bytes.HasPrefix(bytes.TrimSpace(body), []byte("#EXTM3U")) {
			rewriteStarted := time.Now()
			route, _ := r.Context().Value(hlsProxyRouteKey{}).(string)
			if resourceURL, ok := r.Context().Value(hlsResourceURLKey{}).(func(string, string, string) (string, error)); ok {
				var rewriteErr error
				body = []byte(rewriteTypedPlaylistURIs(string(body), finalURL, func(target, kind string) string {
					out, err := resourceURL(target, referer, kind)
					if err != nil {
						rewriteErr = err
					}
					return out
				}))
				if rewriteErr != nil {
					http.Error(w, "playlist resource limit exceeded", http.StatusBadGateway)
					return
				}
			} else {
				body = []byte(s.rewritePlaylist(string(body), finalURL, referer, route))
			}
			if localPlaylist {
				if timing == nil {
					timing = &playlistProxyTiming{started: fetchStarted}
				}
				timing.write(w.Header(), fetchDuration, bodyDuration, time.Since(rewriteStarted), resp.StatusCode)
			}
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
			// Browser and cast clients must revalidate rewritten URLs. The local HLS
			// loader maintains a separate bounded cache that can honor upstream freshness.
			w.Header().Set("Cache-Control", "no-store")
			if r.URL.Path == "/__cczj/hls" && route == "" && resp.Header.Get("Set-Cookie") == "" && !strings.Contains(strings.ToLower(resp.Header.Get("Pragma")), "no-cache") {
				control := strings.Join(resp.Header.Values("Cache-Control"), ",")
				if control == "" {
					control = "private"
				}
				w.Header().Set("X-CCZJ-Playlist-Cache-Control", control)
				for _, key := range []string{"Age", "Expires"} {
					if value := resp.Header.Get(key); value != "" {
						w.Header().Set(key, value)
					}
				}
			}
			w.Header().Set("Content-Length", fmt.Sprint(len(body)))
			// 重写过就一定是完整体，状态必须回到 200：留着 206 而不带
			// Content-Range，是一份自相矛盾的响应。
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead {
				_, _ = w.Write(body)
			}
			return
		}
	}
	if _, castRequest := r.Context().Value(hlsResourceURLKey{}).(func(string, string, string) (string, error)); castRequest && resp.StatusCode >= 200 && resp.StatusCode < 300 {
		reader := bufio.NewReader(resp.Body)
		prefix, _ := reader.Peek(32)
		if invalidCastContent(resp.Header.Get("Content-Type"), prefix) {
			http.Error(w, "unexpected upstream content", http.StatusBadGateway)
			return
		}
		resp.Body = struct {
			io.Reader
			io.Closer
		}{reader, resp.Body}
	}
	if timing != nil {
		timing.write(w.Header(), time.Since(fetchStarted), 0, 0, resp.StatusCode)
	}
	copyStreamHeaders(w.Header(), resp.Header)
	w.WriteHeader(resp.StatusCode)
	if r.Method != http.MethodHead {
		if _, err := io.Copy(w, resp.Body); err != nil {
			if observe, ok := r.Context().Value(hlsFetchObserveKey{}).(func(int, error)); ok {
				observe(resp.StatusCode, err)
			}
		}
	}
}

// segmentRange 取出客户端要的字节区间。播放列表刻意忽略它：一张列表动辄几十 KB，
// 分段取只会换来「截断的列表」，没有收益。
func segmentRange(r *http.Request, upstream *url.URL) string {
	if hasPlaylistExtension(upstream) {
		return ""
	}
	return r.Header.Get("Range")
}

func (s *HLSService) fetch(ctx context.Context, initial *url.URL, rangeHeader, referer string) (*http.Response, *url.URL, error) {
	ctx, cancel := context.WithCancel(ctx)
	headerTimer := time.AfterFunc(hlsHeaderBudget, cancel)
	transferred := false
	defer func() {
		headerTimer.Stop()
		if !transferred {
			cancel()
		}
	}()
	current := initial
	for redirects := 0; redirects <= 5; redirects++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, current.String(), nil)
		if err != nil {
			return nil, nil, err
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36")
		req.Header.Set("Accept", "*/*")
		req.Header.Set("Accept-Encoding", "identity")
		if referer != "" {
			req.Header.Set("Referer", referer)
		}
		if rangeHeader != "" {
			req.Header.Set("Range", rangeHeader)
		}
		resp, err := s.client.Do(req)
		if err != nil {
			if observe, ok := ctx.Value(hlsFetchObserveKey{}).(func(int, error)); ok {
				observe(0, err)
			}
			return nil, nil, err
		}
		if resp.StatusCode < 300 || resp.StatusCode > 399 {
			headerTimer.Stop()
			idleTimer := time.AfterFunc(hlsReadIdle, cancel)
			idleTimer.Stop()
			resp.Body = &hlsResponseBody{ReadCloser: resp.Body, idleTimer: idleTimer, cancel: cancel}
			transferred = true
			if observe, ok := ctx.Value(hlsFetchObserveKey{}).(func(int, error)); ok {
				observe(resp.StatusCode, nil)
			}
			return resp, current, nil
		}
		location, err := resp.Location()
		resp.Body.Close()
		if err != nil {
			return nil, nil, err
		}
		next, err := parsePublicHTTPURL(location.String())
		if err != nil {
			return nil, nil, err
		}
		current = next
	}
	return nil, nil, fmt.Errorf("too many redirects")
}

// A mobile streaming bridge supplies a capability-bearing route for native
// AVPlayer. Every child playlist, key and segment must retain that route.
type hlsProxyRouteKey struct{}
type hlsResourceURLKey struct{}
type hlsFetchObserveKey struct{}
type hlsSniffPlaylistKey struct{}
type hlsPlaylistObserveKey struct{}

// The idle deadline runs only while an upstream read is blocked. A slow
// receiver can therefore apply backpressure without cancelling a healthy CDN.
type hlsResponseBody struct {
	io.ReadCloser
	idleTimer *time.Timer
	cancel    context.CancelFunc
}

func (b *hlsResponseBody) Read(p []byte) (int, error) {
	b.idleTimer.Reset(hlsReadIdle)
	defer b.idleTimer.Stop()
	return b.ReadCloser.Read(p)
}

func (b *hlsResponseBody) Close() error {
	b.idleTimer.Stop()
	b.cancel()
	return b.ReadCloser.Close()
}

// Extensionless CDN playlists sometimes carry application/octet-stream. LAN
// child URLs must still be rewritten, with the inspected bytes preserved.
func responseIsPlaylist(response *http.Response, upstream *url.URL, sniff bool) bool {
	if isPlaylist(upstream, response.Header.Get("Content-Type")) {
		return true
	}
	if !sniff || response.StatusCode < 200 || response.StatusCode >= 300 {
		return false
	}
	reader := bufio.NewReader(response.Body)
	prefix, _ := reader.Peek(7)
	response.Body = struct {
		io.Reader
		io.Closer
	}{reader, response.Body}
	return bytes.Equal(prefix, []byte("#EXTM3U"))
}

func (s *HLSService) rewritePlaylist(playlist string, base *url.URL, referer, route string) string {
	proxyURI := func(raw string) string {
		out := s.urlFor(raw, referer)
		if route != "" {
			out = route + strings.TrimPrefix(out, "/__cczj/hls")
		}
		return out
	}
	return rewritePlaylistURIs(playlist, base, proxyURI)
}

func rewritePlaylistURIs(playlist string, base *url.URL, resourceURL func(string) string) string {
	return rewriteTypedPlaylistURIs(playlist, base, func(raw, _ string) string { return resourceURL(raw) })
}

func rewriteTypedPlaylistURIs(playlist string, base *url.URL, resourceURL func(string, string) string) string {
	proxyURI := func(raw, kind string) string {
		u, err := base.Parse(strings.TrimSpace(raw))
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
			return raw
		}
		return resourceURL(u.String(), kind)
	}
	nextKind := "unknown"
	lines := strings.Split(playlist, "\n")
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			kind := "unknown"
			switch {
			case strings.HasPrefix(trimmed, "#EXT-X-KEY:"), strings.HasPrefix(trimmed, "#EXT-X-SESSION-KEY:"):
				kind = "key"
			case strings.HasPrefix(trimmed, "#EXT-X-MAP:"):
				kind = "init"
			case strings.HasPrefix(trimmed, "#EXT-X-MEDIA:"), strings.HasPrefix(trimmed, "#EXT-X-I-FRAME-STREAM-INF:"):
				kind = "playlist"
			case strings.HasPrefix(trimmed, "#EXT-X-PART:"):
				kind = "media"
			}
			if strings.HasPrefix(trimmed, "#EXTINF:") {
				nextKind = "media"
			}
			if strings.HasPrefix(trimmed, "#EXT-X-STREAM-INF:") {
				nextKind = "playlist"
			}
			lines[i] = playlistURIAttribute.ReplaceAllStringFunc(line, func(match string) string {
				parts := playlistURIAttribute.FindStringSubmatch(match)
				return `URI="` + proxyURI(parts[1], kind) + `"`
			})
			continue
		}
		lines[i] = proxyURI(trimmed, nextKind)
		nextKind = "unknown"
	}
	return strings.Join(lines, "\n")
}

func parsePublicHTTPURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil, fmt.Errorf("invalid URL")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("unsupported URL scheme")
	}
	if err := ValidateTarget(context.Background(), u); err != nil {
		return nil, err
	}
	return u, nil
}

func isPlaylist(u *url.URL, contentType string) bool {
	return hasPlaylistExtension(u) || strings.Contains(strings.ToLower(contentType), "mpegurl")
}

func hasPlaylistExtension(u *url.URL) bool {
	return strings.HasSuffix(strings.ToLower(u.Path), ".m3u8")
}

func setHLSCORS(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return
	}
	u, err := url.Parse(origin)
	if err != nil {
		return
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || host == "127.0.0.1" || strings.HasSuffix(host, ".localhost") {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Vary", "Origin")
		w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Range")
	}
}

func copyStreamHeaders(dst, src http.Header) {
	for _, key := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Cache-Control", "ETag", "Last-Modified"} {
		if value := src.Get(key); value != "" {
			dst.Set(key, value)
		}
	}
}
