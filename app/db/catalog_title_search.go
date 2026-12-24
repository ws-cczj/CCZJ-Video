package db

import (
	"cczjVideo/app/model"
	"cczjVideo/app/textvariant"
	"context"
	"database/sql/driver"
	"encoding/json"

	"modernc.org/sqlite"
)

func init() {
	sqlite.MustRegisterDeterministicScalarFunction("cczj_title_score", 4, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		key, _ := args[0].(string)
		phonetic, _ := args[1].(string)
		title, _ := args[2].(string)
		aliases, _ := args[3].(string)
		return int64(textvariant.TitleScore(key, phonetic, title, aliases, "")), nil
	})
}

// SearchCatalogTitlePage reads same-source matches outside the current remote
// candidate batch. A zero limit reads the count without returning cards.
func SearchCatalogTitlePage(ctx context.Context, sourceKey, keyword string, excluded []string, offset, limit int) ([]*model.Video, int, error) {
	queryKey := textvariant.TitleKey(keyword)
	if queryKey == "" {
		return []*model.Video{}, 0, nil
	}
	ids, err := json.Marshal(excluded)
	if err != nil {
		return nil, 0, err
	}
	// One snapshot supplies the count and page. A left join returns the count
	// even when the caller only needs pagination metadata or the page is empty.
	query := `WITH matches AS MATERIALIZED (
		SELECT sv.id,cczj_title_score(?, ?, sv.vod_name, gv.aka) AS score
		FROM source_videos sv LEFT JOIN global_video gv ON gv.id=sv.global_id
		WHERE sv.source_key=? AND sv.lifecycle_state='active'
		AND sv.source_vod_id NOT IN (SELECT value FROM json_each(?) WHERE type='text')
		AND ` + catalogTypeVisibilityClause("sv") + `
	), page AS (
		SELECT sv.*,matches.score FROM matches JOIN source_videos sv ON sv.id=matches.id
		WHERE matches.score>0 ORDER BY matches.score DESC,sv.vod_time DESC,sv.id DESC LIMIT ? OFFSET ?
	)
	SELECT total, COALESCE(page.source_vod_id,'') AS source_vod_id,
		COALESCE(page.global_id,0) AS global_id, COALESCE(page.source_type_id,'') AS source_type_id,
		COALESCE(page.type_name,'') AS type_name, COALESCE(page.vod_name,'') AS vod_name,
		COALESCE(page.vod_pic,'') AS vod_pic, COALESCE(page.vod_remarks,'') AS vod_remarks,
		COALESCE(page.vod_year,'') AS vod_year, COALESCE(page.vod_area,'') AS vod_area,
		COALESCE(page.vod_time,'') AS vod_time
	FROM (SELECT count(*) AS total FROM matches WHERE score>0) counts LEFT JOIN page ON true
	ORDER BY page.score DESC,page.vod_time DESC,page.id DESC`
	type countedTitle struct {
		catalogTitleRow
		Total int `db:"total"`
	}
	var rows []countedTitle
	err = ReadDB().SelectContext(ctx, &rows, query, queryKey, textvariant.CompactLatin(keyword), sourceKey, string(ids), limit, offset)
	if err != nil {
		return nil, 0, err
	}
	results := make([]*model.Video, 0, len(rows))
	total := 0
	for _, row := range rows {
		total = row.Total
		if row.SourceVodID != "" {
			results = append(results, row.catalogTitleRow.video())
		}
	}
	return results, total, nil
}
