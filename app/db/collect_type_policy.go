package db

import (
	"cczjVideo/app/model"
	"context"
	"github.com/jmoiron/sqlx"
	"golang.org/x/text/unicode/norm"
	"regexp"
	"strings"
)

// Titles are free text. Use narrower signals than for provider labels.
var explicitTitle = regexp.MustCompile(`(?i)成人影片|成人视频|成人色情|色情片|色情视频|无码流出|无码破解|无码性爱|强奸乱伦|巨乳美乳|\b(porn(hub)?|hentai|nsfw|r18x)\b|[【\[](18禁|成人|无码|av|r18)[】\]]`)

func restrictedTitle(title string) bool {
	return explicitTitle.MatchString(categoryVariants.Replace(norm.NFKC.String(title)))
}

func RestrictedVideo(v *model.Video) bool {
	if v == nil || privacy.unlocked.Load() {
		return false
	}
	if initialTypeCollectEnabled(v.TypeName) == 0 || restrictedTitle(v.VodName) {
		return true
	}
	for _, labels := range []string{v.VodClass, v.VodTag} {
		for _, label := range strings.FieldsFunc(labels, func(r rune) bool { return strings.ContainsRune(",，、/|#;；", r) }) {
			if lockedCategory(label) {
				return true
			}
		}
	}
	return false
}

// Source IDs are scoped to a source, never global type IDs. Search list APIs
// sometimes omit type_name, so checking the display field alone is insufficient.
func FilterSourceCollectVideos(sourceKey string, videos []*model.Video) ([]*model.Video, error) {
	selection, err := SelectSourceCollectVideos(sourceKey, videos)
	return selection.Videos, err
}

type SourceVideoSelection struct {
	Videos       []*model.Video
	Disabled     int
	Unclassified int
	newBlocked   []string
}

// FilterCollectionPage records newly rejected labels so the user can see
// a category even when the provider has no standalone category endpoint.
// Search and recommendation previews remain read-only.
func FilterCollectionPage(ctx context.Context, sourceKey string, videos []*model.Video) ([]*model.Video, error) {
	selection, err := SelectSourceCollectVideosContext(ctx, sourceKey, videos)
	if err != nil || len(selection.newBlocked) == 0 {
		return selection.Videos, err
	}
	tx, err := instance.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for _, name := range selection.newBlocked {
		if err := ensureCategoryDefault(ctx, tx, name); err != nil {
			return nil, err
		}
	}
	return selection.Videos, tx.Commit()
}

// SelectSourceCollectVideos retains rejection counts for search presentation.
// Collection callers only need the accepted rows through FilterSourceCollectVideos.
func SelectSourceCollectVideos(sourceKey string, videos []*model.Video) (SourceVideoSelection, error) {
	return selectSourceCollectVideos(context.Background(), instance, sourceKey, videos)
}
func SelectSourceCollectVideosContext(ctx context.Context, sourceKey string, videos []*model.Video) (SourceVideoSelection, error) {
	return selectSourceCollectVideos(ctx, instance, sourceKey, videos)
}
func selectSourceCollectVideos(ctx context.Context, executor sqlx.ExtContext, sourceKey string, videos []*model.Video) (SourceVideoSelection, error) {
	selection := SourceVideoSelection{Videos: make([]*model.Video, 0, len(videos))}
	if len(videos) == 0 {
		return selection, nil
	}
	var types []*GlobalTypeRow
	if err := sqlx.SelectContext(ctx, executor, &types, `SELECT id,type_name,collect_enabled,sort,created_at FROM global_types`); err != nil {
		return selection, err
	}
	denied := map[string]bool{}
	unlocked := privacy.unlocked.Load()
	if !unlocked {
		hidden, err := hiddenTypeKeys(ctx, executor)
		if err != nil {
			return selection, err
		}
		denied = hidden
	}
	knownTypes := map[string]bool{}
	globalNames := map[int64]string{}
	for _, row := range types {
		globalNames[int64(row.Id)] = row.TypeName
		knownTypes[normalizeTypeName(row.TypeName)] = true
		if row.CollectEnabled == 0 || (!unlocked && initialTypeCollectEnabled(row.TypeName) == 0) {
			denied[normalizeTypeName(row.TypeName)] = true
		}
	}
	blockedName := func(name string) bool {
		key := normalizeTypeName(name)
		if !knownTypes[key] {
			knownTypes[key] = true
			denied[key] = denied[key] || initialTypeCollectEnabled(name) == 0
			if denied[key] {
				selection.newBlocked = append(selection.newBlocked, name)
			}
		}
		return denied[key]
	}
	sourceTypes := []SourceTypeExport{}
	err := sqlx.SelectContext(ctx, executor, &sourceTypes, `SELECT source_type_id,parent_type_id,COALESCE(global_type_id,0) global_type_id,type_name FROM source_types WHERE source_key=?`, sourceKey)
	if err != nil {
		return selection, err
	}
	byID := map[string]SourceTypeExport{}
	for _, row := range sourceTypes {
		byID[row.SourceTypeID] = row
	}
	blockedByID := map[string]bool{}
	for id := range byID {
		if _, resolved := blockedByID[id]; resolved {
			continue
		}
		path := []string{}
		seen := map[string]bool{}
		blocked := false
		for current, exists := byID[id], true; exists && !seen[current.SourceTypeID]; current, exists = byID[current.ParentTypeID] {
			if known, resolved := blockedByID[current.SourceTypeID]; resolved {
				blocked = known
				break
			}
			seen[current.SourceTypeID] = true
			path = append(path, current.SourceTypeID)
			if blockedName(current.TypeName) || blockedName(globalNames[current.GlobalTypeID]) {
				blocked = true
				break
			}
			if current.ParentTypeID == "" || current.ParentTypeID == "0" {
				break
			}
		}
		for _, key := range path {
			blockedByID[key] = blocked
		}
	}
	for _, video := range videos {
		if video == nil {
			selection.Unclassified++
			continue
		}
		if blockedName(video.TypeName) || RestrictedVideo(video) {
			selection.Disabled++
			continue
		}
		mapped, ok := byID[strings.TrimSpace(video.TypeId.String())]
		if ok {
			if blockedByID[mapped.SourceTypeID] {
				selection.Disabled++
				continue
			}
			if strings.TrimSpace(video.TypeName) == "" {
				copy := *video
				copy.TypeName = mapped.TypeName
				video = &copy
			}
		}
		// An unclassified remote hit cannot be checked against the user's bans.
		// It must not become a visible card or a durable catalog item.
		if strings.TrimSpace(video.TypeName) == "" {
			selection.Unclassified++
			continue
		}
		selection.Videos = append(selection.Videos, video)
	}
	return selection, nil
}
