package collect

import (
	"cczjVideo/app/apperror"
	"cczjVideo/app/model"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

func ruleValue(doc any, path string) (any, error) {
	if path == "" || path == "$" {
		return doc, nil
	}
	return lookupPath(doc, strings.TrimPrefix(path, "$."))
}
func ruleText(doc any, path string) string {
	if path == "" {
		return ""
	}
	v, _ := ruleValue(doc, path)
	s, _ := scalarText(v)
	return strings.TrimSpace(s)
}
func mediaURL(base *url.URL, raw string) string {
	if raw == "" {
		return ""
	}
	u, err := base.Parse(raw)
	if err != nil || u.User != nil || model.ValidateSourceURL(u.String()) != nil {
		return ""
	}
	u.Fragment = ""
	return strings.ReplaceAll(u.String(), "$", "%24")
}
func cleanLabel(s string) string { return strings.NewReplacer("$", "＄", "#", "＃").Replace(s) }

func (o ruleOperation) playlist(ctx context.Context, r *ruleStrategy, base *url.URL, row any, v *model.Video) error {
	if o.Episodes == "" && o.Lines == "" {
		if v.VodPlayUrl == "" {
			return nil
		}
		blocks := strings.Split(v.VodPlayUrl, "$$$")
		for i, block := range blocks {
			entries := strings.Split(block, "#")
			for j, entry := range entries {
				label, raw, ok := strings.Cut(entry, "$")
				if !ok {
					raw = label
					label = ""
				}
				if raw == "" {
					continue
				}
				address := mediaURL(base, strings.TrimSpace(raw))
				if address == "" {
					return fmt.Errorf("vod_play_url[%d]", j)
				}
				entries[j] = address
				if label != "" {
					entries[j] = cleanLabel(label) + "$" + address
				}
			}
			blocks[i] = strings.Join(entries, "#")
		}
		v.VodPlayUrl = strings.Join(blocks, "$$$")
		return nil
	}
	lines := []any{row}
	if o.Lines != "" {
		n, err := ruleValue(row, o.Lines)
		if err != nil {
			return err
		}
		lines, err = videoValueItems(n)
		if err != nil {
			return err
		}
	}
	if len(lines) > 32 {
		return fmt.Errorf("lines > 32")
	}
	var blocks, names []string
	count := 0
	for i, line := range lines {
		n, err := ruleValue(line, o.Episodes)
		if err != nil {
			return err
		}
		episodes, err := videoValueItems(n)
		if err != nil {
			return err
		}
		var entries []string
		for j, ep := range episodes {
			if err := ctx.Err(); err != nil {
				return err
			}
			count++
			if count > 5000 {
				return fmt.Errorf("episodes > 5000")
			}
			label := cleanLabel(ruleText(ep, o.EpisodeName))
			if label == "" {
				label = strconv.Itoa(j + 1)
			}
			address := mediaURL(base, ruleText(ep, o.EpisodeURL))
			id := ruleText(ep, o.EpisodeID)
			if address == "" && id != "" && r.ops["play"].uses("episode") {
				// Direct templates yield media addresses without a request per episode.
				req, e := r.request(ctx, "play", ruleInput{ID: v.VodId.String(), Episode: id})
				if e != nil {
					return e
				}
				address = mediaURL(base, req.URL.String())
			}
			if address == "" {
				return fmt.Errorf("lines[%d].episodes[%d].episode_url", i, j)
			}
			entries = append(entries, label+"$"+address)
		}
		if len(entries) == 0 {
			continue
		}
		label := cleanLabel(ruleText(line, o.LineName))
		if label == "" {
			label = strconv.Itoa(i + 1)
		}
		names = append(names, label)
		blocks = append(blocks, strings.Join(entries, "#"))
	}
	v.VodPlayUrl = strings.Join(blocks, "$$$")
	v.VodPlayFrom = strings.Join(names, "$$$")
	return nil
}

func (r *ruleStrategy) decode(ctx context.Context, name string, in ruleInput, base *url.URL, raw []byte) (*FetchResult, error) {
	doc, err := decodeJSONDocument(raw)
	if err != nil {
		return nil, fmt.Errorf("JSON")
	}
	o := r.ops[name]
	shape := o.Response
	out := &FetchResult{OK: true, Code: 1, Page: FlexInt(max(1, in.Page)), List: []*model.Video{}}
	if shape.CodePath != "" {
		code := ruleText(doc, shape.CodePath)
		if code == "" || !shape.withDefaults().acceptsCode(code) {
			if shape.MsgPath != "" && ruleText(doc, shape.MsgPath) != "" {
				return nil, apperror.Newf(apperror.Unavailable, "接口返回失败，请检查响应字段 %s", shape.MsgPath)
			}
			return nil, apperror.Newf(apperror.Unavailable, "接口未返回成功状态 (%s / %s)", shape.CodePath, shape.MsgPath)
		}
	}
	for target, path := range map[*FlexInt]string{&out.Page: shape.PagePath, &out.Pagecount: shape.PagecountPath, &out.Total: shape.TotalPath} {
		if path == "" {
			continue
		}
		val, e := strconv.Atoi(ruleText(doc, path))
		if e != nil || val < 0 || val > 2147483647 {
			return nil, fmt.Errorf("%s", path)
		}
		*target = FlexInt(val)
	}
	if out.Page.Int() != max(1, in.Page) {
		return nil, fmt.Errorf("page")
	}
	if o.Cursor != "" {
		value, e := ruleValue(doc, o.Cursor)
		if e != nil && !errors.Is(e, ErrPathNotFound) {
			return nil, e
		}
		if value != nil {
			cursor, valid := scalarText(value)
			if !valid {
				return nil, fmt.Errorf("next_cursor")
			}
			out.NextCursor = cursor
		}
		if len(out.NextCursor) > 2048 || out.NextCursor != "" && out.NextCursor == in.Cursor {
			return nil, fmt.Errorf("next_cursor")
		}
	}
	n, err := ruleValue(doc, shape.ListPath)
	if err != nil {
		return nil, err
	}
	if name == "play" && (o.Episodes == "$" || o.Lines == "$") {
		n = []any{n}
	}
	if link, ok := n.(string); name == "play" && ok {
		n = []any{link}
	}
	rows, err := videoValueItems(n)
	if err != nil {
		return nil, fmt.Errorf("%s.list_path", name)
	}
	if len(rows) > 5000 {
		return nil, fmt.Errorf("list > 5000")
	}
	out.RawCount = len(rows)
	for i, row := range rows {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		item, ok := row.(map[string]any)
		if !ok && name != "play" {
			return nil, fmt.Errorf("%s[%d]", shape.ListPath, i)
		}
		fields := map[string]any{}
		for key, val := range item {
			if canonicalVideoFields[key] || key == "type_pid" {
				if text, ok := scalarText(val); ok {
					fields[key] = text
				}
			}
		}
		for key, path := range o.Fields {
			fields[key] = ruleText(row, path)
		}
		if name == "detail" && len(rows) == 1 && in.ID != "" && ruleText(fields, "vod_id") != "" && ruleText(fields, "vod_id") != in.ID {
			return nil, fmt.Errorf("detail.vod_id")
		}
		if name == "categories" {
			id, label := ruleText(fields, "type_id"), ruleText(fields, "type_name")
			if id == "" || label == "" || len(id) > 120 || len(label) > 256 || len(ruleText(fields, "type_pid")) > 120 {
				return nil, fmt.Errorf("categories[%d].type_id / type_name", i)
			}
			out.Classes = append(out.Classes, Category{ID: model.FlexibleString(id), Name: label, Parent: model.FlexibleString(ruleText(fields, "type_pid"))})
			continue
		}
		if name == "play" && fields["vod_play_url"] == nil && o.Episodes == "" && o.Lines == "" {
			if value, ok := row.(string); ok {
				fields["vod_play_url"] = value
			} else if o.EpisodeURL != "" {
				fields["vod_play_url"] = ruleText(row, o.EpisodeURL)
			}
		}
		if name == "play" {
			if in.ID == "" {
				return nil, fmt.Errorf("id")
			}
			fields["vod_id"] = in.ID
			fields["vod_name"] = "play"
		}
		if name == "detail" && len(rows) == 1 && ruleText(fields, "vod_id") == "" && o.Fields["vod_id"] == "" {
			fields["vod_id"] = in.ID
		}
		data, _ := json.Marshal(fields)
		v, err := ParseVideoWithMapping(data, nil)
		if err != nil || v.VodId.String() == "" || v.VodName == "" {
			return nil, fmt.Errorf("%s[%d].vod_id / vod_name", name, i)
		}
		if v.TypeName == "" && v.TypeId.String() == "" {
			v.TypeName = strings.TrimSpace(o.CategoryName)
		}
		if (name == "list" || name == "search") && v.TypeName == "" && v.TypeId.String() == "" {
			return nil, fmt.Errorf("%s[%d].type_name / category_name", name, i)
		}
		v.VodPic = mediaURL(base, v.VodPic)
		if name == "detail" || name == "play" {
			if err := o.playlist(ctx, r, base, row, v); err != nil {
				return nil, err
			}
		}
		out.List = append(out.List, v)
	}
	if o.Cursor != "" {
		out.Pagecount = out.Page
		if out.NextCursor != "" && len(rows) > 0 {
			out.Pagecount++
		}
	} else if out.Pagecount == 0 && out.Total > 0 && o.uses("page") {
		size := in.Limit
		if size < 1 || !o.uses("limit") {
			size = len(rows)
		}
		out.Pagecount = FlexInt(1 + (out.Total.Int()-1)/max(size, 1))
	}
	if out.Pagecount == 0 && out.Page == 1 {
		out.Pagecount = 1
	}
	if out.Pagecount > 10000 || out.Pagecount > 1 && !o.uses("page") && o.Cursor == "" {
		return nil, fmt.Errorf("pagecount")
	}
	return out, nil
}
