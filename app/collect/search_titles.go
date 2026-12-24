package collect

import (
	"cczjVideo/app/model"
	"cczjVideo/app/textvariant"
	"slices"
	"strings"
	"unicode"
)

func alternateSearchTerms(keyword string) []string {
	if simplified := textvariant.Simplified(keyword); simplified != keyword {
		return []string{simplified}
	}
	if compact := textvariant.CompactLatin(keyword); compact != "" && compact != keyword {
		return []string{compact}
	}
	return nil
}

func rankSearchTitles(videos []*model.Video, keyword string) {
	if len(videos) < 2 {
		return
	}
	key, phonetic := textvariant.TitleKey(keyword), textvariant.CompactLatin(keyword)
	scores := make(map[*model.Video]int, len(videos))
	for _, video := range videos {
		if video != nil {
			scores[video] = textvariant.TitleScore(key, phonetic, video.VodName, video.VodSub, video.VodEn)
		}
	}
	slices.SortStableFunc(videos, func(a, b *model.Video) int { return scores[b] - scores[a] })
}

func aliasLookupPrefix(keyword string) string {
	chars := []rune(strings.TrimSpace(keyword))
	if len(chars) < 4 {
		return ""
	}
	for _, r := range chars {
		if !unicode.Is(unicode.Han, r) {
			return ""
		}
	}
	return string(chars[:min(len(chars)/2, 4)])
}

// Discover aliases from returned work metadata. A shared title suffix can
// identify the primary series name when the alias belongs to a sequel.
func verifiedAliasMatches(keyword string, videos []*model.Video) ([]*model.Video, string) {
	key := textvariant.TitleKey(keyword)
	var matches []*model.Video
	canonical := make(map[string]bool)
	for _, video := range videos {
		if textvariant.TitleScore(key, "", video.VodName, video.VodSub, "") == 0 {
			continue
		}
		matches = append(matches, video)
		title := textvariant.TitleKey(video.VodName)
		for _, alias := range textvariant.TitleAliases(video.VodSub) {
			suffix, ok := strings.CutPrefix(textvariant.TitleKey(alias), key)
			if !ok {
				continue
			}
			stem, shared := strings.CutSuffix(title, suffix)
			if shared && stem != "" && stem != key {
				canonical[stem] = true
			}
		}
	}
	if len(canonical) == 1 {
		for term := range canonical {
			return matches, term
		}
	}
	return matches, ""
}
