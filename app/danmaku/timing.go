package danmaku

import (
	"cczjVideo/app/apperror"
	"context"
)

// Retain at most one manually adjusted pool per provider when a different
// provider wins a later probe. Keys belong to this local episode only.
type poolCorrection struct {
	EpisodeID string `json:"episodeId"`
	SeriesID  string `json:"seriesId,omitempty"`
	AID       string `json:"aid,omitempty"`
	OffsetMS  int64  `json:"offsetMs"`
}

func (b *Binding) restoreTiming(prior *Binding) {
	if prior == nil {
		return
	}
	if samePool(prior.Episode, b.Episode) && prior.manualTiming() {
		b.TimingMode, b.OffsetMS = "manual", prior.OffsetMS
		return
	}
	name := b.Episode.Provider
	if c, ok := prior.corrections[name]; ok && samePool(b.Episode, Episode{Provider: name, EpisodeID: c.EpisodeID, AID: c.AID, SeriesID: c.SeriesID}) {
		b.TimingMode, b.OffsetMS = "manual", c.OffsetMS
	}
}

func samePool(a, b Episode) bool {
	return a.Provider == b.Provider && a.EpisodeID == b.EpisodeID && a.AID == b.AID &&
		(!seriesScopedProvider(a.Provider) || a.SeriesID == b.SeriesID)
}

func (b Binding) manualTiming() bool {
	// Legacy nonzero offsets were always user supplied. Manual zero also
	// matters: it explicitly disables an incorrect automatic correction.
	return b.TimingMode == "manual" || (b.TimingMode == "" && b.OffsetMS != 0)
}

func distanceMS(a, b int64) int64 { return max(a, b) - min(a, b) }

// A duration gap alone cannot distinguish an intro from different end credits.
// Require either a corroborating HLS boundary or consistent manual corrections
// from other episodes of this exact local work and remote series.
func (s *Service) estimateOffset(ctx context.Context, r MatchRequest, e Episode) int64 {
	gap := r.DurationMS - e.DurationMS
	if min(r.DurationMS, e.DurationMS) < 300000 || distanceMS(gap, 0) > 180000 {
		return 0
	}
	if r.IntroMS >= 10000 && distanceMS(gap, r.IntroMS) <= 2000 {
		return r.IntroMS
	}
	prefix := playbackWorkPrefix(r.LocalKey)
	if prefix == "" || e.SeriesID == "" {
		return 0
	}
	anchors, err := s.store.catalogAnchors(ctx, prefix, e.Provider)
	if err != nil {
		return 0
	}
	identity := workIdentity(r)
	var first *Binding
	for i := range anchors {
		a := &anchors[i]
		if a.LocalKey == r.LocalKey || a.Episode.EpisodeID == e.EpisodeID || a.Episode.SeriesID != e.SeriesID ||
			!a.manualTiming() || a.work == nil || a.work.Identity != identity ||
			min(a.LocalDurationMS, a.Episode.DurationMS) < 300000 ||
			distanceMS(a.LocalDurationMS-a.Episode.DurationMS, gap) > 3000 {
			continue
		}
		if a.OffsetMS == 0 || distanceMS(a.OffsetMS, 0) > 180000 {
			return 0
		}
		if first == nil {
			first = a
			continue
		}
		if first.Episode.EpisodeID == a.Episode.EpisodeID {
			continue
		}
		if distanceMS(first.OffsetMS, a.OffsetMS) > 2000 {
			return 0
		}
		return (first.OffsetMS + a.OffsetMS) / 2
	}
	return 0
}

// Prefer a much closer playable cut among completed probes only. Do not
// increase fan-out, delay startup or displace a manually aligned pool.
func preferAlignedPool(rows []*providerMatch, selected int, duration int64) int {
	b := rows[selected].binding
	if b.manualTiming() || b.AutoOffsetMS != 0 || duration <= 0 || b.Episode.DurationMS <= 0 ||
		distanceMS(duration, b.Episode.DurationMS) < 30000 {
		return selected
	}
	best := int64(10001)
	for i, row := range rows {
		if row == nil || row.binding == nil || row.window == nil || len(row.window.Items) == 0 || row.binding.Episode.DurationMS <= 0 {
			continue
		}
		if diff := distanceMS(duration, row.binding.Episode.DurationMS); diff < best {
			selected, best = i, diff
		}
	}
	return selected
}

func sameTiming(a, b *Binding) bool {
	if a == nil || b == nil {
		return a == b
	}
	return samePool(a.Episode, b.Episode) && a.TimingMode == b.TimingMode && a.OffsetMS == b.OffsetMS
}

func (s *Store) saveMatch(ctx context.Context, b Binding, prior *Binding) error {
	s.bindingMu.Lock()
	defer s.bindingMu.Unlock()
	current, err := s.Binding(ctx, b.LocalKey)
	if err != nil {
		return err
	}
	if !sameTiming(current, prior) && !sameTiming(current, &b) {
		return apperror.New(apperror.Conflict, "弹幕绑定已变化，请重新匹配")
	}
	if current != nil {
		b.corrections = current.corrections
		if current.manualTiming() && !samePool(current.Episode, b.Episode) {
			if b.corrections == nil {
				b.corrections = make(map[string]poolCorrection)
			}
			e := current.Episode
			b.corrections[e.Provider] = poolCorrection{EpisodeID: e.EpisodeID, SeriesID: e.SeriesID, AID: e.AID, OffsetMS: current.OffsetMS}
		}
		if b.manualTiming() {
			delete(b.corrections, b.Episode.Provider)
		}
	}
	return s.writeBinding(ctx, b)
}

// Timing edits never trust client-supplied catalogue, duration or auto offsets.
// Keep the original verified work metadata, even when offline.
func (s *Store) adjustTiming(ctx context.Context, edit Binding) error {
	s.bindingMu.Lock()
	defer s.bindingMu.Unlock()
	b, err := s.Binding(ctx, edit.LocalKey)
	if err != nil {
		return apperror.Wrap(apperror.Storage, err, "读取弹幕绑定失败")
	}
	if b == nil || !samePool(b.Episode, edit.Episode) || edit.AutoOffsetMS != b.AutoOffsetMS || edit.LocalDurationMS != b.LocalDurationMS {
		return apperror.New(apperror.Conflict, "弹幕绑定已变化，请重新匹配")
	}
	delete(b.corrections, b.Episode.Provider)
	b.TimingMode, b.OffsetMS = edit.TimingMode, edit.OffsetMS
	if b.TimingMode == "auto" {
		b.OffsetMS = b.AutoOffsetMS
	}
	if err := s.writeBinding(ctx, *b); err != nil {
		return apperror.Wrap(apperror.Storage, err, "保存弹幕校准失败，请重试")
	}
	return nil
}
