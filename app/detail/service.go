package detail

import (
	"cczjVideo/app/apperror"
	"cczjVideo/app/applog"
	CCZJ "cczjVideo/app/cczj"
	"cczjVideo/app/collect"
	"cczjVideo/app/db"
	"cczjVideo/app/lifecycle"
	"cczjVideo/app/model"
	"cczjVideo/app/operation"
	"cczjVideo/app/workflight"
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

type Error struct {
	cause       error
	SourceKey   string       `json:"source_key"`
	GlobalID    int64        `json:"global_id"`
	SourceVodID string       `json:"source_vod_id"`
	Attempts    int          `json:"attempts"`
	Retryable   bool         `json:"retryable"`
	Message     string       `json:"message"`
	Fallback    *model.Video `json:"-"`
}

func (e *Error) Unwrap() error { return e.cause }
func (e *Error) Error() string { return e.Message }

type Result struct {
	Video *model.Video
	// Episodes 是 Lines 首条线路的集表，保留给只认单线路的旧调用方；界面应按 Lines 选线路。
	Episodes []*model.Episode
	Lines    []*model.PlayLine
	Catalog  *db.CatalogItem
}
type cacheEntry struct {
	result  *Result
	expires time.Time
	created time.Time
	bytes   int64
}
type Service struct {
	mu         sync.Mutex
	cache      map[string]cacheEntry
	flights    *workflight.Group[*Result]
	owner      *lifecycle.Group
	refreshing map[string]bool
	revision   uint64
	ttl        time.Duration
	maxEntries int
	maxBytes   int64
	cacheBytes int64
	retryDelay func(int) time.Duration
	fetchFn    func(*db.CatalogItem) (*Result, error)
	requestFn  func(*db.CatalogItem) (*model.Video, error)
	// 读法与取数结果的计数，跟着缓存一起活在 mu 下：它们是同一段临界区里的事件，
	// 单开一组原子变量只会让「命中率」和「条目数」来自两个时刻。
	hits      int64
	staleHits int64
	misses    int64
	fetchOK   int64
	fetchFail int64
}

var Default = New(90 * time.Second)

// backgroundFetchTimeout 只加在「没人在等」的那次刷新上：后台刷新如果卡在慢源上无限期
// 占着这个 key 的单飞，后面的读就再也触发不了刷新，旧数据会一直顶着。等结果的调用方
// 不套这个期限（改造前就没有），否则慢源会被我们掐断成失败。
const backgroundFetchTimeout = 2 * time.Minute

// SettingFreshness 决定「多旧的详情还值得直接用」，也就是后台静默刷新的频率。
// 它不改变界面等待：过期条目一律先回旧数据，刷新在后台补缓存。
const SettingFreshness = CCZJ.SettingDetailFreshness

// FreshnessTTL 把设置值翻成时长。前端设置项用的就是这三个字面量，未知值归标准档。
func FreshnessTTL(raw string) time.Duration {
	switch strings.TrimSpace(raw) {
	case "fast":
		return 30 * time.Second
	case "saver":
		return 10 * time.Minute
	default:
		return 90 * time.Second
	}
}

func New(ttl time.Duration) *Service { return NewWithContext(context.Background(), ttl) }

func NewWithContext(parent context.Context, ttl time.Duration) *Service {
	owner := lifecycle.NewGroupWithContext(parent)
	return &Service{cache: map[string]cacheEntry{}, flights: workflight.New[*Result](owner.Context(), 64), owner: owner, refreshing: map[string]bool{}, ttl: ttl, maxEntries: 256, maxBytes: 32 << 20, retryDelay: func(n int) time.Duration { return time.Duration(n) * 100 * time.Millisecond }}
}

// Close rejects new work and joins shared fetches and stale refreshes before
// their catalog/settings database can be closed.
func (s *Service) Close(ctx context.Context) error {
	s.owner.Cancel()
	err := s.flights.Close(ctx)
	if !s.owner.StopContext(ctx) {
		err = errors.Join(err, ctx.Err())
	}
	return err
}

// ttlNow 每次落缓存都重新读设置，所以改档位立刻生效、不需要重启。库里读不到或值是空的
// （包括没开库的单测）就退回构造值，让 New(ttl) 仍然是测试可控的。
func (s *Service) ttlNow() time.Duration {
	raw, err := db.GetSetting(SettingFreshness)
	if err != nil || strings.TrimSpace(raw) == "" {
		return s.ttl
	}
	return FreshnessTTL(raw)
}

// InvalidateAll also prevents outstanding refreshes from repopulating a new session.
func (s *Service) InvalidateAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revision++
	clear(s.cache)
	s.cacheBytes = 0
}

// InvalidateSource is called after source configuration changes so a cached
// detail can never outlive its request strategy.
func (s *Service) InvalidateSource(sourceKey string) {
	s.mu.Lock()
	s.revision++
	defer s.mu.Unlock()
	for key, entry := range s.cache {
		if strings.HasPrefix(key, sourceKey+":") {
			delete(s.cache, key)
			s.cacheBytes -= entry.bytes
		}
	}
}

// InvalidateVideo drops the cached detail of one specific title. The key is the
// identity-normalised sourceKey:global_id, so callers that only hold a vod_id have
// to resolve it through cache.InvalidateVideo.
func (s *Service) InvalidateVideo(sourceKey string, globalID int64) {
	if globalID <= 0 {
		return
	}
	s.mu.Lock()
	s.revision++
	defer s.mu.Unlock()
	key := fmt.Sprintf("%s:%d", sourceKey, globalID)
	if entry, ok := s.cache[key]; ok {
		delete(s.cache, key)
		s.cacheBytes -= entry.bytes
	}
}

// Stats reports what the cache holds and how it has been read, for the
// diagnostics panel.
type Stats struct {
	Entries int   `json:"entries"`
	Bytes   int64 `json:"bytes"`
	// Hits 是「新鲜命中」：直接用缓存，一次网络都不发。
	Hits int64 `json:"hits"`
	// StaleHits 是过期命中：旧数据先交出去，刷新在后台跑。它按命中算，因为界面没有等。
	StaleHits int64 `json:"stale_hits"`
	// Misses 是手里没东西、调用方必须等一次取数的读。用户主动点的强制刷新也算在这里：
	// 它确实让界面等了一趟网络，诊断页不该把它读成命中。
	Misses    int64 `json:"misses"`
	FetchOK   int64 `json:"fetch_ok"`
	FetchFail int64 `json:"fetch_fail"`
}

func (s *Service) Stats() Stats {
	s.mu.Lock()
	defer s.mu.Unlock()
	return Stats{Entries: len(s.cache), Bytes: s.cacheBytes, Hits: s.hits, StaleHits: s.staleHits, Misses: s.misses, FetchOK: s.fetchOK, FetchFail: s.fetchFail}
}

// GetByGlobalContext is the canonical detail operation. The source+vod helper
// below only adapts callers that have not yet moved their route state.
//
// 没有不带 ctx 的同名包装：详情取数挂在应用生命周期上下文上才有取消语义，
// 一个偷偷用 context.Background() 的入口等于把这条约束藏起来。
func (s *Service) GetByGlobalContext(ctx context.Context, sourceKey string, globalID int64, refresh ...bool) (*Result, error) {
	if strings.TrimSpace(sourceKey) == "" || globalID <= 0 {
		return nil, apperror.New(apperror.Validation, "source_key and global_id are required")
	}
	catalog, err := db.GetCatalogItemByGlobalIDContext(ctx, sourceKey, globalID)
	if err != nil {
		return nil, apperror.Wrap(apperror.Storage, err, "catalog lookup")
	}
	return s.getCatalogContext(ctx, catalog, len(refresh) > 0 && refresh[0])
}
func (s *Service) GetContext(ctx context.Context, sourceKey, vodID string, refresh ...bool) (*Result, error) {
	catalog, err := db.GetCatalogItemContext(ctx, sourceKey, vodID)
	if err != nil {
		return nil, apperror.Wrap(apperror.Storage, err, "catalog lookup")
	}
	return s.getCatalogContext(ctx, catalog, len(refresh) > 0 && refresh[0])
}
func (s *Service) getCatalog(catalog *db.CatalogItem, refresh ...bool) (*Result, error) {
	return s.getCatalogContext(context.Background(), catalog, refresh...)
}
func (s *Service) getCatalogContext(ctx context.Context, catalog *db.CatalogItem, refresh ...bool) (*Result, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := s.owner.Context().Err(); err != nil {
		return nil, err
	}
	force := len(refresh) > 0 && refresh[0]
	key := fmt.Sprintf("%s:%d", catalog.SourceKey, catalog.GlobalID)
	s.mu.Lock()
	revision := s.revision
	cached, has := s.cache[key]
	if !force && has && time.Now().Before(cached.expires) {
		s.hits++
		s.mu.Unlock()
		return cloneResult(cached.result), nil
	}
	if !force && has && cached.result != nil {
		s.staleHits++
		flightKey := fmt.Sprintf("%s@%d", key, revision)
		if !s.refreshing[flightKey] {
			s.refreshing[flightKey] = true
			if !s.owner.Go("detail.refresh", func(owner context.Context) {
				defer func() { s.mu.Lock(); delete(s.refreshing, flightKey); s.mu.Unlock() }()
				run, cancel := context.WithTimeout(owner, backgroundFetchTimeout)
				defer cancel()
				_, _ = s.fetchShared(run, ctx, catalog, key, revision)
			}) {
				delete(s.refreshing, flightKey)
			}
		}
		s.mu.Unlock()
		return cloneResult(cached.result), nil
	}
	s.misses++
	s.mu.Unlock()
	result, err := s.fetchShared(ctx, ctx, catalog, key, revision)
	return cloneResult(result), cloneError(err)
}

func (s *Service) fetchShared(waiter, request context.Context, catalog *db.CatalogItem, key string, revision uint64) (*Result, error) {
	return s.flights.Do(waiter, fmt.Sprintf("%s@%d", key, revision), func(owner context.Context) (*Result, error) {
		run, _ := operation.OwnedContext(owner, request, "video.detail.fetch", applog.Fields{"mode": "video", "source_key": catalog.SourceKey, "global_id": catalog.GlobalID})
		result, err := s.fetchContext(run, catalog)
		if run.Err() != nil {
			return nil, run.Err()
		}
		ttl := s.ttlNow()
		var snapshot *Result
		var size int64
		if err == nil {
			size = resultSize(result) + int64(len(key))
			if size <= s.maxBytes {
				snapshot = cloneResult(result)
			}
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if err := run.Err(); err != nil {
			return nil, err
		}
		if err == nil {
			s.fetchOK++
		} else {
			s.fetchFail++
		}
		// Invalidation can race HTTP. Never publish into a newer catalog generation.
		if revision == s.revision {
			if err == nil {
				s.putCache(key, snapshot, size, ttl)
			} else if apperror.Is(err, apperror.NotFound) {
				if stale, ok := s.cache[key]; ok {
					delete(s.cache, key)
					s.cacheBytes -= stale.bytes
				}
			} else if stale, ok := s.cache[key]; ok && stale.result != nil {
				stale.expires = time.Now().Add(ttl)
				s.cache[key] = stale
			}
		}
		return result, err
	})
}

func cloneResult(value *Result) *Result {
	if value == nil {
		return nil
	}
	out := *value
	if value.Video != nil {
		copy := *value.Video
		out.Video = &copy
	}
	if value.Catalog != nil {
		copy := *value.Catalog
		out.Catalog = &copy
	}
	out.Episodes = cloneEpisodes(value.Episodes)
	out.Lines = append([]*model.PlayLine(nil), value.Lines...)
	for i, line := range out.Lines {
		if line != nil {
			copy := *line
			copy.Episodes = cloneEpisodes(line.Episodes)
			out.Lines[i] = &copy
		}
	}
	return &out
}
func cloneEpisodes(values []*model.Episode) []*model.Episode {
	out := append([]*model.Episode(nil), values...)
	for i, value := range out {
		if value != nil {
			copy := *value
			out[i] = &copy
		}
	}
	return out
}
func cloneError(err error) error {
	var failure *Error
	if errors.As(err, &failure) {
		copy := *failure
		if failure.Fallback != nil {
			v := *failure.Fallback
			copy.Fallback = &v
		}
		return &copy
	}
	return err
}

// Estimate retained strings and structures without serialising the response.
// cloneResult copies both the legacy first list and every line's episode list.
func resultSize(r *Result) int64 {
	if r == nil {
		return 0
	}
	n := int64(256)
	if v := r.Video; v != nil {
		n += int64(768 + len(v.VodId) + len(v.TypeId) + len(v.TypeName) + len(v.VodName) +
			len(v.VodClass) + len(v.VodLang) + len(v.VodActor) + len(v.VodArea) + len(v.VodContent) +
			len(v.VodPic) + len(v.VodDirector) + len(v.VodFrom) + len(v.VodRemarks) + len(v.VodTime) +
			len(v.VodYear) + len(v.VodPlayUrl) + len(v.VodDownUrl) + len(v.VodDoubanId) + len(v.VodDoubanScore) +
			len(v.VodHits) + len(v.VodHitsDay) + len(v.VodHitsWeek) + len(v.VodHitsMonth) + len(v.VodPubdate) +
			len(v.VodVersion) + len(v.VodState) + len(v.VodScore) + len(v.VodScoreAll) + len(v.VodScoreNum) +
			len(v.VodIsEnd) + len(v.VodPlayFrom) + len(v.VodPlayNote) + len(v.VodLetter) + len(v.VodTag) +
			len(v.VodSub) + len(v.VodEn))
	}
	if c := r.Catalog; c != nil {
		n += int64(224 + len(c.SourceKey) + len(c.SourceVodID) + len(c.SourceTypeID) + len(c.TypeName) +
			len(c.VodName) + len(c.VodPic) + len(c.VodRemarks) + len(c.VodYear) + len(c.VodArea) +
			len(c.VodTime) + len(c.LifecycleState))
	}
	countEpisodes := func(episodes []*model.Episode) {
		n += int64(len(episodes)) * 64
		for _, ep := range episodes {
			if ep != nil {
				n += int64(len(ep.EpName) + len(ep.EpUrl))
			}
		}
	}
	countEpisodes(r.Episodes)
	for _, line := range r.Lines {
		if line != nil {
			n += int64(56 + len(line.Name))
			countEpisodes(line.Episodes)
		}
	}
	return n
}

func (s *Service) putCache(key string, result *Result, size int64, ttl time.Duration) {
	if old, ok := s.cache[key]; ok {
		s.cacheBytes -= old.bytes
		delete(s.cache, key)
	}
	// An oversized refresh supersedes its old entry, but must not evict unrelated titles.
	if result == nil || size > s.maxBytes {
		return
	}
	now := time.Now()
	s.cache[key] = cacheEntry{result: result, expires: now.Add(ttl), created: now, bytes: size}
	s.cacheBytes += size
	for len(s.cache) > s.maxEntries || s.cacheBytes > s.maxBytes {
		var oldest string
		var at time.Time
		for k, e := range s.cache {
			if oldest == "" || e.created.Before(at) {
				oldest, at = k, e.created
			}
		}
		e := s.cache[oldest]
		delete(s.cache, oldest)
		s.cacheBytes -= e.bytes
	}
}
func (s *Service) fetch(catalog *db.CatalogItem) (*Result, error) {
	return s.fetchContext(context.Background(), catalog)
}
func (s *Service) fetchContext(ctx context.Context, catalog *db.CatalogItem) (*Result, error) {
	if s.fetchFn != nil {
		return s.fetchFn(catalog)
	}
	var request func() (*model.Video, error)
	if s.requestFn != nil {
		request = func() (*model.Video, error) { return s.requestFn(catalog) }
	} else {
		source, err := db.GetSourceByKeyContext(ctx, catalog.SourceKey)
		if err != nil {
			return nil, err
		}
		strategy := collect.CreateStrategyFromSource(source)
		if strategy == nil {
			return nil, apperror.New(apperror.Unavailable, "source strategy unavailable")
		}
		request = func() (*model.Video, error) {
			return collect.FetchVideoDetailWithStrategy(ctx, strategy, catalog.SourceVodID)
		}
	}
	var last error
	retryable := true
	attempts := 0
	for attempt := 1; attempt <= 3; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		attempts = attempt
		video, fetchErr := request()
		if fetchErr == nil && video != nil && video.VodId.String() != "" && video.VodId.String() != catalog.SourceVodID {
			fetchErr = apperror.New(apperror.Corrupt, "源站详情与请求的影片身份不一致")
		}
		if fetchErr == nil && video != nil {
			if video.VodId.String() == "" {
				video.VodId = model.FlexibleString(catalog.SourceVodID)
			}
			video.GlobalId = catalog.GlobalID
			if strings.TrimSpace(video.VodPic) == "" {
				video.VodPic = catalog.VodPic
			}
			// 源站详情不带豆瓣字段，从 global_video 回填（评论入口依赖 vod_douban_id）。
			db.EnrichVideoWithDoubanByGlobalID(video, catalog.GlobalID)
			lines := collect.ParsePlayLines(video.VodPlayUrl, video.VodPlayFrom, video.VodId)
			return &Result{Video: video, Episodes: firstLineEpisodes(lines), Lines: lines, Catalog: catalog}, nil
		}
		last = fetchErr
		retryable = isRetryable(fetchErr)
		if !retryable || attempt == 3 || apperror.Public(fetchErr).RetryAfterSeconds > 0 || apperror.Is(fetchErr, apperror.RateLimited) {
			break
		}
		delay := s.retryDelay(attempt)
		var httpErr *collect.HTTPError
		if errors.As(fetchErr, &httpErr) && httpErr.RetryAfter > 0 {
			code := apperror.Unavailable
			if httpErr.StatusCode == 429 {
				code = apperror.RateLimited
			}
			last = &apperror.Error{Code: code, Message: "源站要求稍后重试", RetryAfterSeconds: int((min(24*time.Hour, httpErr.RetryAfter) + time.Second - 1) / time.Second), Cause: fetchErr}
			break
		}
		select {
		case <-time.After(delay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	// Return a safe catalog-only degradation: no historical details or URLs.
	fallback := &model.Video{VodId: model.FlexibleString(catalog.SourceVodID), GlobalId: catalog.GlobalID, VodName: catalog.VodName, VodPic: catalog.VodPic, VodRemarks: catalog.VodRemarks, VodYear: catalog.VodYear, VodArea: catalog.VodArea, TypeName: catalog.TypeName, TypeId: model.FlexibleString(catalog.SourceTypeID)}
	db.EnrichVideoWithDoubanByGlobalID(fallback, catalog.GlobalID)
	return &Result{Video: fallback, Catalog: catalog}, &Error{cause: last, SourceKey: catalog.SourceKey, GlobalID: catalog.GlobalID, SourceVodID: catalog.SourceVodID, Attempts: attempts, Retryable: retryable, Message: fmt.Sprintf("detail request failed: %v", last), Fallback: fallback}
}

// firstLineEpisodes 取首条线路的集表，填进 Result.Episodes 兼容只认单线路的调用方。
func firstLineEpisodes(lines []*model.PlayLine) []*model.Episode {
	if len(lines) == 0 {
		return nil
	}
	return lines[0].Episodes
}

func isRetryable(err error) bool {
	if err == nil {
		return false
	}
	if apperror.Is(err, apperror.Corrupt) || apperror.Is(err, apperror.Validation) || apperror.Is(err, apperror.NotFound) {
		return false
	}
	var httpErr *collect.HTTPError
	if errors.As(err, &httpErr) {
		return httpErr.StatusCode != 400 && httpErr.StatusCode != 401 && httpErr.StatusCode != 403 && httpErr.StatusCode != 404
	}
	return true
}
