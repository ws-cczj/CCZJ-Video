package collect

import (
	"cczjVideo/app/apperror"
	"cczjVideo/app/applog"
	"cczjVideo/app/model"
	"cczjVideo/app/operation"
	"cczjVideo/app/textvariant"
	"context"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// Some legacy collection APIs resolve the keyword with `vod_name LIKE '<wd>%'`, so a
// literal keyword only ever matches title prefixes: "大臣" misses "是，大臣" even
// though the source website finds it. Wrapping the keyword in LIKE wildcards
// turns that clause into a substring match; a server that already substring
// matches collapses `%%kw%%` back to `%kw%` and is unaffected.
const likeWildcard = "%"

// FetchSearchPage fetches one remote search page, retrying it as a substring
// match when the source's own keyword matching returns nothing. Sources that
// answer the literal keyword, and keywords carrying LIKE metacharacters, cost a
// single request.
func FetchSearchPage(strategy SourceStrategy, keyword string, page int) (*FetchResult, error) {
	return FetchSearchPageContext(context.Background(), strategy, keyword, page)
}

func FetchSearchPageContext(ctx context.Context, strategy SourceStrategy, keyword string, page int) (*FetchResult, error) {
	return fetchSearch(ctx, strategy, keyword, page, searchOptions{})
}

// SearchPagination resolves the source's page size before category filtering.
// On later pages the caller supplies the size observed on the first page.
func (r *FetchResult) SearchPagination(page, fallbackSize int) (pageCount, pageSize int) {
	if r.SearchLimited {
		return 1, fallbackSize
	}
	pageSize = r.Limit.Int()
	if pageSize <= 0 {
		pageSize = fallbackSize
		if page == 1 {
			if raw := max(r.RawCount, len(r.List)); raw > 0 {
				pageSize = raw
			}
		}
	}
	pageCount = r.Pagecount.Int()
	if pageCount <= 0 && r.Total.Int() > 0 {
		pageCount = 1 + (r.Total.Int()-1)/max(pageSize, 1)
	}
	return pageCount, pageSize
}

// SearchProgress reports completed detail batches and the active search step.
type SearchProgress func(stage string, current, total int)

type searchOptions struct {
	preview  bool
	pageSize int
	progress SearchProgress
}

func (o searchOptions) report(stage string, current, total int) {
	if o.progress != nil {
		o.progress(stage, current, total)
	}
}

// FetchSearchPreview adds interactive title matching and a larger candidate
// window while preserving the page contract for non-preview callers.
func FetchSearchPreview(ctx context.Context, strategy SourceStrategy, keyword string, page, pageSize int, progress SearchProgress) (*FetchResult, error) {
	result, err := fetchSearch(ctx, strategy, keyword, page, searchOptions{preview: true, pageSize: pageSize, progress: progress})
	if err == nil && result != nil {
		rankSearchTitles(result.List, keyword)
	}
	return result, err
}

func fetchSearch(ctx context.Context, strategy SourceStrategy, keyword string, page int, options searchOptions) (*FetchResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	options.report("fetching_list", 0, 0)
	if r, ok := strategy.(*ruleStrategy); ok {
		result, err := r.page(ctx, "search", ruleInput{Page: page, Keyword: keyword, Limit: options.pageSize})
		if err == nil {
			for _, v := range result.List {
				if v.TypeName == "" && v.TypeId.String() != "" {
					if err = r.syncCategories(ctx); err != nil {
						return nil, err
					}
					break
				}
			}
		}
		return result, err
	}
	remote, err := fetchSearchPage(ctx, strategy, keyword, page, options.pageSize)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		if !IsSearchUnsupported(err) {
			return nil, err
		}
		operation.Stage(ctx, "suggestion_fallback", applog.Fields{"reason": apperror.Diagnostic(err)})
		found, fallbackErr := fetchCMSSuggestions(ctx, strategy, keyword, page, err, options)
		if fallbackErr != nil && options.preview {
			return nil, errors.Join(err, fallbackErr)
		}
		return found, fallbackErr
	}
	if len(remote.List) > 0 || !flatCMSStrategy(strategy) {
		return remote, nil
	}
	if options.preview {
		options.report("matching_titles", 0, 0)
		alternates := alternateSearchTerms(keyword)
		for _, alternate := range alternates {
			found, err := fetchSearchPage(ctx, strategy, alternate, page, options.pageSize)
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if err == nil && len(found.List) > 0 {
				return found, nil
			}
		}
		if page == 1 && (textvariant.CompactLatin(keyword) != "" || len(alternates) > 0 || aliasLookupPrefix(keyword) != "") {
			found, err := fetchCMSSuggestions(ctx, strategy, keyword, page, errSearchUnsupported, options)
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if err == nil && found != nil && len(found.List) > 0 {
				return found, nil
			}
		}
	}
	if !substringRewritable(keyword) {
		return remote, nil
	}
	// The retry is best-effort: a source that treats the keyword verbatim answers
	// the wildcard form with nothing, and the literal result stays authoritative.
	operation.Stage(ctx, "substring_retry", nil)
	wrapped, err := fetchSearchPage(ctx, strategy, likeWildcard+strings.TrimSpace(keyword)+likeWildcard, page, options.pageSize)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil || len(wrapped.List) == 0 {
		operation.Stage(ctx, "substring_retry_unused", applog.Fields{"error": err})
		return remote, nil
	}
	return wrapped, nil
}

// IsSearchUnsupported recognises the protocol refusals shared by ordinary and
// category searches. Transport failures remain retryable transport failures.
func IsSearchUnsupported(err error) bool {
	var apiErr *APIError
	return errors.Is(err, errSearchUnsupported) || (errors.As(err, &apiErr) && apiErr.Code == 1002)
}

func fetchSearchPage(ctx context.Context, strategy SourceStrategy, keyword string, page, pageSize int) (*FetchResult, error) {
	// FetchWithStrategy decodes through the strategy's own envelope, so a
	// declarative source searches out of data.list while a CMS source keeps
	// reading the flat top-level list.
	if configured, ok := strategy.(*configuredStrategy); ok {
		return FetchWithStrategy(ctx, strategy, configured.buildSearchPageURL(keyword, page, pageSize))
	}
	return FetchWithStrategy(ctx, strategy, strategy.BuildSearchUrl(keyword, page))
}

// substringRewritable reports whether a keyword can be wrapped without letting
// user text steer the match pattern itself.
func substringRewritable(keyword string) bool {
	trimmed := strings.TrimSpace(keyword)
	return trimmed != "" && !strings.ContainsAny(trimmed, `%_\`)
}

func flatCMSStrategy(strategy SourceStrategy) bool {
	name := strategy.GetStrategyName()
	return (name == "standard_cms" || name == "cms_videolist") && shapeOfStrategy(strategy) == nil
}

// Use the same installation's suggestion endpoint when the collection API
// explicitly rejects keywords or returns no matches for a preview query.
func fetchCMSSuggestions(ctx context.Context, strategy SourceStrategy, keyword string, page int, refused error, options searchOptions) (*FetchResult, error) {
	if !flatCMSStrategy(strategy) || page > 1 {
		return nil, refused
	}
	base, err := url.Parse(strategy.BuildSearchUrl(keyword, 1))
	if err != nil {
		return nil, refused
	}
	at := strings.Index(base.Path, "/api.php/")
	if at < 0 {
		return nil, refused
	}
	base.Path = base.Path[:at] + "/index.php/ajax/suggest"
	base.RawPath = ""
	base.Fragment = ""
	limit := 20
	terms := []string{strings.TrimSpace(keyword)}
	if options.preview {
		limit = 50
		terms = append(terms, alternateSearchTerms(keyword)...)
		options.report("matching_titles", 0, 0)
	}
	var result *FetchResult
	for _, term := range terms {
		base.RawQuery = url.Values{"mid": {"1"}, "wd": {term}, "limit": {strconv.Itoa(limit)}}.Encode()
		result, err = doFetchContext(ctx, base.String(), nil)
		if err != nil || len(result.List) > 0 {
			break
		}
	}
	if err != nil {
		return nil, err
	}
	candidates := result.List
	maxCandidates := limit
	if options.preview && len(candidates) < limit && strings.ContainsFunc(keyword, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
		if phonetic := textvariant.TitlePinyin(keyword); len(phonetic) >= 4 {
			base.RawQuery = url.Values{"mid": {"1"}, "wd": {phonetic}, "limit": {strconv.Itoa(limit)}}.Encode()
			pinyinResults, fetchErr := doFetchContext(ctx, base.String(), nil)
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if fetchErr == nil {
				key := textvariant.TitleKey(keyword)
				for _, candidate := range pinyinResults.List {
					if candidate != nil && textvariant.TitleScore(key, "", candidate.VodName, "", "") > 0 {
						candidates = append(candidates, candidate)
					}
				}
				maxCandidates = limit * 2
			}
		}
	}
	result.List, err = resolveSuggestionDetails(ctx, strategy, base, candidates, maxCandidates, options)
	if err != nil {
		return nil, err
	}
	if options.preview && len(result.List) == 0 {
		result.List, err = findSuggestionAliases(ctx, strategy, base, keyword, limit, options)
		if err != nil {
			return nil, err
		}
	}
	result.Page = 1
	result.SearchLimited = true
	result.Pagecount = 1
	result.Total = FlexInt(len(result.List))
	operation.Stage(ctx, "suggestions_resolved", applog.Fields{"result_count": len(result.List), "limited": true})
	return result, nil
}

func findSuggestionAliases(ctx context.Context, strategy SourceStrategy, base *url.URL, keyword string, limit int, options searchOptions) ([]*model.Video, error) {
	prefix := aliasLookupPrefix(keyword)
	if prefix == "" {
		return nil, nil
	}
	find := func(term string) ([]*model.Video, error) {
		options.report("matching_titles", 0, 0)
		base.RawQuery = url.Values{"mid": {"1"}, "wd": {term}, "limit": {strconv.Itoa(limit)}}.Encode()
		candidates, err := doFetchContext(ctx, base.String(), nil)
		if err != nil {
			return nil, err
		}
		return resolveSuggestionDetails(ctx, strategy, base, candidates.List, limit, options)
	}
	videos, err := find(prefix)
	if err != nil {
		return nil, err
	}
	matches, canonical := verifiedAliasMatches(keyword, videos)
	if canonical == "" {
		return matches, nil
	}
	more, err := find(canonical)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return matches, nil
	}
	seen := make(map[string]bool, len(matches))
	for _, match := range matches {
		seen[match.VodId.String()] = true
	}
	for _, video := range more {
		if !seen[video.VodId.String()] && strings.HasPrefix(textvariant.TitleKey(video.VodName), canonical) {
			matches = append(matches, video)
		}
	}
	return matches, nil
}

func resolveSuggestionDetails(ctx context.Context, strategy SourceStrategy, base *url.URL, candidates []*model.Video, limit int, options searchOptions) ([]*model.Video, error) {
	const detailBatchSize = 20
	ids := make([]string, 0, min(len(candidates), limit))
	seen := make(map[string]bool, cap(ids))
	for _, video := range candidates {
		if len(ids) == limit {
			break
		}
		if video == nil || strings.TrimSpace(video.VodId.String()) == "" || strings.TrimSpace(video.VodName) == "" {
			return nil, apperror.New(apperror.Corrupt, "网页搜索返回了无效的作品身份")
		}
		id := video.VodId.String()
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	// Suggestions omit categories. Resolve IDs in batches because some CMS
	// servers cap detail responses at twenty rows even with explicit IDs.
	videos := make([]*model.Video, 0, len(ids))
	for batch := range slices.Chunk(ids, detailBatchSize) {
		options.report("fetching_details", len(videos), len(ids))
		details, err := FetchWithStrategy(ctx, strategy, strategy.BuildDetailUrl(strings.Join(batch, ",")))
		if err != nil {
			return nil, err
		}
		byID := make(map[string]*model.Video, len(details.List))
		for _, video := range details.List {
			if video != nil {
				byID[video.VodId.String()] = video
			}
		}
		for _, id := range batch {
			if video := byID[id]; video != nil {
				if image, parseErr := url.Parse(video.VodPic); parseErr == nil && video.VodPic != "" {
					video.VodPic = base.ResolveReference(image).String()
				}
				videos = append(videos, video)
			} else {
				return nil, apperror.New(apperror.Corrupt, "网页搜索候选的批量详情返回不完整")
			}
		}
	}
	if len(ids) > 0 {
		options.report("fetching_details", len(videos), len(ids))
	}
	return videos, nil
}
