package textvariant

import (
	"strings"
	"unicode"

	"github.com/mozillazg/go-pinyin"
	"golang.org/x/text/unicode/norm"
)

// CompactLatin normalizes Latin search input without reinterpreting non-Latin
// text. It accepts both joined pinyin and pinyin separated by syllables.
func CompactLatin(text string) string {
	var key strings.Builder
	hasLetter := false
	for _, r := range strings.ReplaceAll(norm.NFKD.String(strings.ToLower(text)), "u\u0308", "v") {
		switch {
		case r >= 'a' && r <= 'z':
			hasLetter = true
			key.WriteRune(r)
		case r >= '0' && r <= '9':
			key.WriteRune(r)
		case unicode.IsMark(r), unicode.IsSpace(r), r == '-', r == '\'', r == '’':
		default:
			return ""
		}
	}
	if !hasLetter {
		return ""
	}
	return key.String()
}

// TitleKey folds character variants, punctuation and casing for comparison.
func TitleKey(text string) string {
	if latin := CompactLatin(text); latin != "" {
		return latin
	}
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, Simplified(norm.NFKC.String(text)))
}

// TitleAliases separates display aliases provided by catalog metadata.
func TitleAliases(text string) []string {
	return strings.FieldsFunc(text, func(r rune) bool {
		return strings.ContainsRune(",，、/;；|\n", r)
	})
}

// PhoneticKey is shared by the video and reading catalogs.
func PhoneticKey(value string) string {
	var out strings.Builder
	for _, r := range strings.ToLower(value) {
		if r >= 'a' && r <= 'z' || unicode.IsDigit(r) {
			out.WriteRune(r)
		}
	}
	return out.String()
}

// TitlePinyin transliterates a known title and preserves any Latin text in it.
func TitlePinyin(title string) string {
	args := pinyin.NewArgs()
	args.Fallback = func(r rune, _ pinyin.Args) []string { return []string{string(r)} }
	return PhoneticKey(strings.Join(pinyin.LazyPinyin(title, args), ""))
}

// TitleScore ranks exact, prefix and substring matches across title metadata.
// key and phonetic are normalized once by the caller for the entire search.
func TitleScore(key, phonetic, title, aliases, sourcePinyin string) int {
	if key == "" {
		return 0
	}
	score := matchTitleKey(key, TitleKey(title))
	if score == 3 {
		return score
	}
	if phonetic != "" {
		score = max(score, matchTitleKey(phonetic, TitleKey(sourcePinyin)))
	}
	titles := append([]string{title}, TitleAliases(aliases)...)
	for _, variant := range titles {
		score = max(score, matchTitleKey(key, TitleKey(variant)))
		if phonetic != "" && score < 3 && strings.ContainsFunc(variant, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
			score = max(score, matchTitleKey(phonetic, TitlePinyin(variant)))
		}
		if score == 3 {
			break
		}
	}
	return score
}

func matchTitleKey(query, candidate string) int {
	switch {
	case candidate == query:
		return 3
	case strings.HasPrefix(candidate, query):
		return 2
	case strings.Contains(candidate, query):
		return 1
	default:
		return 0
	}
}
