package collect

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"cczjVideo/app/apperror"
	"cczjVideo/app/model"
	"cczjVideo/app/netbudget"
	"cczjVideo/app/netpolicy"
	"cczjVideo/app/netstats"
	"cczjVideo/app/proxy"
)

// A template contains operation paths, never the source key or its base URL.
type ruleDocument struct {
	Version    int                      `json:"version"`
	Strategy   string                   `json:"strategy"`
	Operations map[string]ruleOperation `json:"operations"`
}
type ruleOperation struct {
	CategoryName string            `json:"category_name"`
	Path         string            `json:"path"`
	Method       string            `json:"method"`
	Query        map[string]string `json:"query"`
	Body         map[string]string `json:"body"`
	Headers      map[string]string `json:"headers"`
	Response     ResponseShape     `json:"response"`
	Fields       map[string]string `json:"fields"`
	Cursor       string            `json:"next_cursor"`
	Lines        string            `json:"lines"`
	LineName     string            `json:"line_name"`
	Episodes     string            `json:"episodes"`
	EpisodeName  string            `json:"episode_name"`
	EpisodeURL   string            `json:"episode_url"`
	EpisodeID    string            `json:"episode_id"`
}
type ruleStrategy struct {
	sourceKey string
	base      *url.URL
	ops       map[string]ruleOperation
	invalid   error
}

// URL-only consumers use these addresses for display. POST bodies are
// built at dispatch and never embedded in diagnostic URLs.
func (s *ruleStrategy) address(name string, in ruleInput) string {
	req, err := s.request(context.Background(), name, in)
	if err != nil {
		return ""
	}
	return req.URL.String()
}
func (s *ruleStrategy) BuildListUrl(page int, opts FetchOptions) string {
	return s.address("list", ruleInput{Page: page, Limit: opts.Limit, Hours: opts.Hours, Category: opts.TypeID, Cursor: opts.Cursor})
}
func (s *ruleStrategy) BuildSearchUrl(keyword string, page int) string {
	return s.address("search", ruleInput{Page: page, Keyword: keyword})
}
func (s *ruleStrategy) BuildDetailUrl(id string) string {
	return s.address("detail", ruleInput{ID: id})
}
func (s *ruleStrategy) GetFieldMapping() map[string]string { return s.ops["list"].Fields }
func (s *ruleStrategy) GetStrategyName() string            { return "custom_json" }

var ruleVariable = regexp.MustCompile(`\{(page|limit|keyword|category|hours|id|episode|cursor)\}`)
var privateParam = regexp.MustCompile(`(?i)authorization|cookie|password|passwd|secret|token|api[-_]?key|credential|signature|^key$|^sign$`)

func (o ruleOperation) uses(name string) bool {
	key := "{" + name + "}"
	if strings.Contains(o.Path, key) {
		return true
	}
	for _, m := range []map[string]string{o.Query, o.Body} {
		for _, v := range m {
			if strings.Contains(v, key) {
				return true
			}
		}
	}
	return false
}
func parseRules(base, raw string) (*ruleStrategy, error) {
	var tag struct {
		Version  int
		Strategy string
	}
	if raw == "" {
		return nil, nil
	}
	if json.Unmarshal([]byte(raw), &tag) != nil {
		if !strings.Contains(raw, "custom_json") {
			return nil, nil
		}
		return nil, fmt.Errorf("JSON")
	}
	if tag.Version != 3 && tag.Strategy != "custom_json" {
		return nil, nil
	}
	var doc ruleDocument
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if len(raw) > 65536 || dec.Decode(&doc) != nil || doc.Version != 3 || doc.Strategy != "custom_json" {
		return nil, fmt.Errorf("version / strategy / operations")
	}
	u, err := url.Parse(base)
	if err != nil || model.ValidateSourceURL(base) != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("api_url")
	}
	if _, ok := doc.Operations["list"]; !ok {
		return nil, fmt.Errorf("list")
	}
	if _, ok := doc.Operations["detail"]; !ok {
		return nil, fmt.Errorf("detail")
	}
	for name, o := range doc.Operations {
		switch name {
		case "list", "detail", "search", "categories", "play":
		default:
			return nil, fmt.Errorf("operations")
		}
		if (name == "list" || name == "search") && o.Cursor == "" && !o.uses("page") && o.Response.PagecountPath != "" {
			return nil, fmt.Errorf("%s.page", name)
		}
		if o.Method != "" && o.Method != "GET" && o.Method != "POST_JSON" && o.Method != "POST_FORM" {
			return nil, fmt.Errorf("%s.method", name)
		}
		if len(o.Body) > 0 && (o.Method == "" || o.Method == "GET") {
			return nil, fmt.Errorf("%s.body", name)
		}
		if strings.ContainsAny(o.Path, "?#\\") || strings.HasPrefix(o.Path, "//") || len(o.Path) > 2048 {
			return nil, fmt.Errorf("%s.path", name)
		}
		path, err := url.Parse(ruleVariable.ReplaceAllString(o.Path, "x"))
		if err != nil || path.IsAbs() || path.Host != "" || strings.ContainsAny(path.Path, "{}") {
			return nil, fmt.Errorf("%s.path", name)
		}
		if name == "play" && o.uses("episode") && (len(o.Headers) > 0 || len(o.Body) > 0 || o.Method != "" && o.Method != "GET") {
			return nil, fmt.Errorf("play.episode: GET")
		}
		if len(o.CategoryName) > 256 || len(o.Query)+len(o.Body)+len(o.Headers) > 96 || len(o.Fields) > 64 {
			return nil, fmt.Errorf("%s: too many fields", name)
		}
		if o.Lines != "" && o.Episodes == "" || o.Episodes != "" && o.EpisodeURL == "" && (o.EpisodeID == "" || !doc.Operations["play"].uses("episode")) {
			return nil, fmt.Errorf("%s.episodes / episode_url", name)
		}
		for k, v := range o.Headers {
			switch http.CanonicalHeaderKey(k) {
			case "Accept", "Accept-Language", "User-Agent", "X-Requested-With", "Referer", "Origin":
			default:
				return nil, fmt.Errorf("%s.headers", name)
			}
			if strings.ContainsAny(v, "\r\n{}") || len(v) > 512 {
				return nil, fmt.Errorf("%s.headers", name)
			}
			if strings.EqualFold(k, "Referer") || strings.EqualFold(k, "Origin") {
				h, e := url.Parse(v)
				if e != nil || h.User != nil || h.RawQuery != "" || h.Fragment != "" || h.Host != u.Host || h.Scheme != u.Scheme {
					return nil, fmt.Errorf("%s.headers", name)
				}
			}
		}
		for _, m := range []map[string]string{o.Query, o.Body} {
			for k, v := range m {
				if k == "" || privateParam.MatchString(k) || strings.ContainsAny(ruleVariable.ReplaceAllString(v, ""), "{}") {
					return nil, fmt.Errorf("%s.query / body", name)
				}
			}
		}
		for k, v := range o.Fields {
			if !canonicalVideoFields[k] && k != "type_pid" || v == "" {
				return nil, fmt.Errorf("%s.fields", name)
			}
			if _, err := splitResponsePath(v); err != nil {
				return nil, fmt.Errorf("%s.fields.%s", name, k)
			}
		}
		for _, v := range []string{o.Response.ListPath, o.Response.CodePath, o.Response.MsgPath, o.Response.TotalPath, o.Response.PagePath, o.Response.PagecountPath, o.Cursor, o.Lines, o.LineName, o.Episodes, o.EpisodeName, o.EpisodeURL, o.EpisodeID} {
			if v != "" {
				if _, err := splitResponsePath(v); err != nil {
					return nil, fmt.Errorf("%s.response", name)
				}
			}
		}
		if o.uses("episode") && name != "play" || o.uses("id") && name != "play" && name != "detail" || o.uses("keyword") && name != "search" {
			return nil, fmt.Errorf("%s.variables", name)
		}
		if name == "search" && !o.uses("keyword") || name == "detail" && !o.uses("id") || name == "play" && !o.uses("id") && !o.uses("episode") {
			return nil, fmt.Errorf("%s.variables", name)
		}
		if (o.Cursor != "") != o.uses("cursor") {
			return nil, fmt.Errorf("%s.next_cursor", name)
		}
	}
	return &ruleStrategy{base: u, ops: doc.Operations}, nil
}
func ValidateVideoRules(src *model.Source) error {
	if src.GetKind() != model.SourceKindVideo || src.StrategyConfig == "" {
		return nil
	}
	if _, err := parseRules(src.ApiUrl, src.StrategyConfig); err != nil {
		return apperror.Newf(apperror.Validation, "自定义接口配置无效 (%s)", err)
	}
	return nil
}
func SupportsIncremental(src *model.Source) bool {
	r, err := parseRules(src.ApiUrl, src.StrategyConfig)
	return err == nil && (r == nil || r.ops["list"].uses("hours"))
}

type ruleInput struct {
	Page     int    `json:"page"`
	Limit    int    `json:"limit"`
	Hours    int    `json:"hours"`
	Category string `json:"category"`
	Keyword  string `json:"keyword"`
	ID       string `json:"id"`
	Episode  string `json:"episode"`
	Cursor   string `json:"cursor"`
}

func (r *ruleStrategy) request(ctx context.Context, name string, in ruleInput) (*http.Request, error) {
	if r.invalid != nil {
		return nil, r.invalid
	}
	o, ok := r.ops[name]
	if !ok {
		return nil, apperror.Newf(apperror.Unsupported, "未配置接口 (%s)", name)
	}
	vals := map[string]string{"page": strconv.Itoa(max(1, in.Page)), "limit": strconv.Itoa(in.Limit), "hours": strconv.Itoa(in.Hours), "keyword": in.Keyword, "category": in.Category, "id": in.ID, "episode": in.Episode, "cursor": in.Cursor}
	expand := func(s string, path bool) string {
		return ruleVariable.ReplaceAllStringFunc(s, func(k string) string {
			v := vals[k[1:len(k)-1]]
			if path {
				if v == "." || v == ".." {
					return strings.ReplaceAll(v, ".", "%2E")
				}
				return url.PathEscape(v)
			}
			return v
		})
	}
	if len(in.Cursor) > 2048 || len(in.ID) > 2048 || len(in.Episode) > 2048 || len(in.Keyword) > 2048 || len(in.Category) > 2048 {
		return nil, apperror.New(apperror.Validation, "接口变量过长")
	}
	target, err := r.base.Parse(expand(o.Path, true))
	if err != nil || target.Host != r.base.Host || target.Scheme != r.base.Scheme || target.User != nil {
		return nil, apperror.New(apperror.Validation, "接口地址无效")
	}
	params := func(m map[string]string) url.Values {
		v := url.Values{}
		for k, t := range m {
			value := expand(t, false)
			if (t == "{hours}" || t == "{limit}") && value == "0" || value == "" && t != "" {
				continue
			}
			v.Set(k, value)
		}
		return v
	}
	target.RawQuery = params(o.Query).Encode()
	if len(target.String()) > 8192 {
		return nil, apperror.New(apperror.Validation, "接口地址过长")
	}
	var body io.Reader
	method, content := "GET", ""
	switch o.Method {
	case "POST_FORM":
		method, content = "POST", "application/x-www-form-urlencoded"
		body = strings.NewReader(params(o.Body).Encode())
	case "POST_JSON":
		method, content = "POST", "application/json"
		data := map[string]any{}
		for k, v := range params(o.Body) {
			switch o.Body[k] {
			case "{page}", "{limit}", "{hours}":
				data[k] = json.Number(v[0])
			default:
				data[k] = v[0]
			}
		}
		raw, err := json.Marshal(data)
		if err != nil {
			return nil, err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, target.String(), body)
	if err != nil {
		return nil, err
	}
	if req.ContentLength > 1<<20 {
		return nil, apperror.New(apperror.Validation, "接口请求体过长")
	}
	req.Header = headers.Clone()
	for k, v := range o.Headers {
		req.Header.Set(k, v)
	}
	if content != "" {
		req.Header.Set("Content-Type", content)
	}
	return req, nil
}

var ruleTransport = netpolicy.WrapTransport(string(netstats.CategoryCollect), netstats.WrapTransport(netstats.CategoryCollect, &http.Transport{DialContext: proxy.SafeDialContext, MaxConnsPerHost: 5, MaxIdleConns: 10, IdleConnTimeout: 30 * time.Second, DisableCompression: true}))

func ruleClient(budget *netbudget.Budget) *http.Client {
	t := ruleTransport
	if budget != nil {
		t = budget.Wrap("collect", t)
	}
	return &http.Client{Timeout: 20 * time.Second, Transport: t, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 4 || req.URL.User != nil || req.URL.Scheme != via[0].URL.Scheme || req.URL.Host != via[0].URL.Host {
			return http.ErrUseLastResponse
		}
		return nil
	}}
}
