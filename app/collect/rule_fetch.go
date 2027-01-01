package collect

import (
	"cczjVideo/app/apperror"
	"cczjVideo/app/db"
	"cczjVideo/app/model"
	"cczjVideo/app/netbudget"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
)

type RulePreview struct {
	Status   int      `json:"status"`
	Elapsed  int64    `json:"elapsed"`
	Request  string   `json:"request"`
	Response string   `json:"response"`
	Count    int      `json:"count"`
	Pages    int      `json:"pages"`
	Videos   []string `json:"videos"`
	Problem  string   `json:"problem"`
}
type ruleCall struct {
	strategy *ruleStrategy
	name     string
	in       ruleInput
	preview  *RulePreview
}

func (c *ruleCall) decode(ctx context.Context, raw []byte, base *url.URL) (*FetchResult, error) {
	if c.preview != nil && len(raw) <= 1<<20 {
		if v, e := decodeJSONDocument(raw); e == nil {
			left := 128
			data, _ := json.MarshalIndent(shapePreview(v, 0, &left), "", "  ")
			c.preview.Response = truncate(string(data), 4096)
		}
	}
	result, err := c.strategy.decode(ctx, c.name, c.in, base, raw)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var path *PathError
		if errors.As(err, &path) {
			return nil, apperror.Newf(apperror.Corrupt, "路径无效 (%s)", path.Path)
		}
		var known *apperror.Error
		if errors.As(err, &known) {
			return nil, known
		}
		return nil, apperror.Newf(apperror.Corrupt, "字段无效 (%s)", truncate(err.Error(), 160))
	}
	return result, nil
}

// Only return the response structure. Unknown scalar values can contain tokens.
func shapePreview(v any, depth int, left *int) any {
	*left--
	if depth > 6 || *left < 0 {
		return "…"
	}
	switch n := v.(type) {
	case []any:
		if len(n) > 0 {
			return []any{shapePreview(n[0], depth+1, left)}
		}
		return []any{}
	case map[string]any:
		m := map[string]any{}
		for k, x := range n {
			if len(m) >= 30 || *left <= 0 {
				break
			}
			if !privateParam.MatchString(k) {
				m[truncate(k, 64)] = shapePreview(x, depth+1, left)
			}
		}
		return m
	default:
		return jsonKindName(n)
	}
}

type budgetKey struct{}

func WithRuleBudget(ctx context.Context, b *netbudget.Budget) context.Context {
	if b == nil {
		return ctx
	}
	return context.WithValue(ctx, budgetKey{}, b)
}
func (r *ruleStrategy) fetch(ctx context.Context, name string, in ruleInput, preview *RulePreview) (*FetchResult, error) {
	req, err := r.request(ctx, name, in)
	if err != nil {
		return nil, err
	}
	b, _ := ctx.Value(budgetKey{}).(*netbudget.Budget)
	return fetchResponse(req, ruleClient(b), nil, nil, &ruleCall{r, name, in, preview})
}

// Category metadata is written only for a committed source. Previews and
// health probes decode the supplied operation in isolation.
func (r *ruleStrategy) syncCategories(ctx context.Context) error {
	if _, ok := r.ops["categories"]; !ok || r.sourceKey == "" {
		return nil
	}
	result, err := FetchCategories(ctx, r)
	if err != nil {
		return err
	}
	rows := make([]db.SourceTypeExport, 0, len(result.Classes))
	for _, v := range result.Classes {
		rows = append(rows, db.SourceTypeExport{SourceTypeID: v.ID.String(), ParentTypeID: v.Parent.String(), TypeName: v.Name})
	}
	return db.MergeSourceCategoriesContext(ctx, r.sourceKey, rows)
}
func pageIdentity(p *FetchResult) string {
	h := sha256.New()
	for _, v := range p.List {
		fmt.Fprintf(h, "%q", v.VodId.String())
	}
	return string(h.Sum(nil))
}
func (r *ruleStrategy) page(ctx context.Context, name string, in ruleInput) (*FetchResult, error) {
	if r.ops[name].Cursor == "" {
		return r.fetch(ctx, name, in, nil)
	}
	// Existing search bindings address pages. Replay only a bounded
	// prefix for random access, never share cursor tokens across users or queries.
	in.Page = max(1, in.Page)
	if in.Page > 12 {
		return nil, apperror.New(apperror.Unsupported, "游标搜索最多浏览 12 页，请缩小范围")
	}
	last := in.Page
	seen := map[string]bool{}
	for i := 1; i <= last; i++ {
		in.Page = i
		p, err := r.fetch(ctx, name, in, nil)
		if err != nil {
			return nil, err
		}
		key := pageIdentity(p)
		if seen[key] {
			return nil, apperror.New(apperror.Corrupt, "接口重复返回同一页")
		}
		seen[key] = true
		if i == last {
			p.Pagecount = min(p.Pagecount, 12)
			return p, nil
		}
		if p.NextCursor == "" {
			return nil, apperror.New(apperror.NotFound, "没有更多结果")
		}
		in.Cursor = p.NextCursor
	}
	return nil, apperror.New(apperror.NotFound, "没有更多结果")
}

func FetchCatalog(ctx context.Context, s SourceStrategy, page int, opts FetchOptions) (*FetchResult, error) {
	if r, ok := s.(*ruleStrategy); ok {
		name := "list"
		if opts.Keyword != "" {
			name = "search"
		}
		return r.fetch(ctx, name, ruleInput{Page: page, Keyword: opts.Keyword, Category: opts.TypeID, Hours: opts.Hours, Limit: opts.Limit, Cursor: opts.Cursor}, nil)
	}
	target := s.BuildListUrl(page, opts)
	if opts.Keyword != "" {
		search, ok := s.(interface {
			BuildCategorySearchURL(string, string, int, int) string
		})
		if !ok {
			return nil, apperror.New(apperror.Unsupported, "该源不支持分类搜索")
		}
		target = search.BuildCategorySearchURL(opts.Keyword, opts.TypeID, page, opts.Hours)
		if target == "" {
			return nil, apperror.New(apperror.Unsupported, "该源不支持分类搜索")
		}
	}
	return FetchWithStrategy(ctx, s, target)
}
func FetchCategories(ctx context.Context, s SourceStrategy) (*FetchResult, error) {
	if r, ok := s.(*ruleStrategy); ok {
		if r.invalid != nil {
			return nil, r.invalid
		}
		if _, ok := r.ops["categories"]; !ok {
			return &FetchResult{OK: true}, nil
		}
		return r.fetch(ctx, "categories", ruleInput{}, nil)
	}
	target := s.BuildListUrl(1, FetchOptions{Limit: 1})
	if categories, ok := s.(interface{ BuildCategoriesURL() string }); ok {
		target = categories.BuildCategoriesURL()
	}
	return FetchWithStrategy(ctx, s, target)
}
func RuleOperations(src *model.Source) map[string]string {
	r, err := parseRules(src.ApiUrl, src.StrategyConfig)
	if err != nil || r == nil {
		return nil
	}
	result := map[string]string{}
	for name, o := range r.ops {
		method := o.Method
		if method == "" {
			method = "GET"
		}
		result[name] = method + " " + o.Path
	}
	return result
}
func PreviewRules(ctx context.Context, base, raw, name, input, sample string, online bool) (*RulePreview, error) {
	start := time.Now()
	if !online && strings.TrimSpace(base) == "" {
		base = "https://example.invalid/"
	}
	if len(sample) > 1<<20 || len(input) > 8192 {
		return nil, apperror.New(apperror.Validation, "样本或参数过长")
	}
	r, err := parseRules(base, raw)
	if r == nil && err == nil {
		return nil, apperror.New(apperror.Validation, "需要 v3 自定义接口规则")
	}
	if err != nil {
		return nil, apperror.Newf(apperror.Validation, "规则无效 (%v)", err)
	}
	var in ruleInput
	if json.Unmarshal([]byte(input), &in) != nil || in.Page < 0 || in.Limit < 0 || in.Hours < 0 {
		return nil, apperror.New(apperror.Validation, "请求变量无效")
	}
	req, err := r.request(ctx, name, in)
	if err != nil {
		return nil, err
	}
	p := &RulePreview{Request: req.Method + " " + req.URL.Scheme + "://" + req.URL.Host + " " + r.ops[name].Path, Videos: []string{}}
	var result *FetchResult
	if online {
		if name == "search" && in.Keyword == "" || (name == "detail" || name == "play") && in.ID == "" {
			return nil, apperror.New(apperror.Validation, "请先填写试运行关键词或影片 ID")
		}
		if name == "play" && r.ops[name].uses("episode") {
			return nil, apperror.New(apperror.Unsupported, "媒体直链仅支持本地地址检查")
		}
		result, err = r.fetch(ctx, name, in, p)
	} else if strings.TrimSpace(sample) != "" {
		call := ruleCall{r, name, in, p}
		result, err = call.decode(ctx, []byte(sample), req.URL)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	p.Elapsed = time.Since(start).Milliseconds()
	if err != nil {
		p.Problem = apperror.Public(err).Message
		var status *HTTPError
		if errors.As(err, &status) {
			p.Problem = fmt.Sprintf("HTTP %d", status.StatusCode)
		}
		return p, nil
	}
	if result != nil {
		p.Count = len(result.List) + len(result.Classes)
		p.Pages = result.Pagecount.Int()
		for _, v := range result.List {
			if len(p.Videos) >= 5 {
				break
			}
			lines := ParsePlayLines(v.VodPlayUrl, v.VodPlayFrom, v.VodId)
			episodes := 0
			for _, line := range lines {
				episodes += len(line.Episodes)
			}
			p.Videos = append(p.Videos, fmt.Sprintf("%s · %s · %d × %d", truncate(v.VodId.String(), 48), truncate(v.VodName, 80), len(lines), episodes))
		}
		for _, v := range result.Classes {
			if len(p.Videos) >= 5 {
				break
			}
			p.Videos = append(p.Videos, truncate(v.Name, 80))
		}
	}
	return p, nil
}
