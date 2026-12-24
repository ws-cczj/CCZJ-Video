package db

import (
	"context"
	"fmt"
	"time"

	"cczjVideo/app/apperror"
	"cczjVideo/app/model"
	"github.com/jmoiron/sqlx"
)

func migrateReadingSearchHealth(tx *sqlx.Tx) error {
	_, err := tx.Exec(`CREATE TABLE IF NOT EXISTS reading_search_health (
	 kind TEXT NOT NULL CHECK(kind IN ('novel','comic')), source_id TEXT NOT NULL,
	 checked_at INTEGER NOT NULL, error_code TEXT NOT NULL DEFAULT '',
	 failures INTEGER NOT NULL DEFAULT 0, retry_after INTEGER NOT NULL DEFAULT 0,
	 PRIMARY KEY(kind,source_id))`)
	return err
}

// Search observations never replace chapter/page quality scores or advance the
// maintenance clock. SourceID includes the adapter configuration revision.
type ReadingSearchHealth struct {
	SourceID   string `db:"source_id"`
	CheckedAt  int64  `db:"checked_at"`
	ErrorCode  string `db:"error_code"`
	Failures   int    `db:"failures"`
	RetryAfter int64  `db:"retry_after"`
}

func ReadReadingSearchHealth(ctx context.Context, kind model.SourceKind) (map[string]ReadingSearchHealth, error) {
	if kind != model.SourceKindNovel && kind != model.SourceKindComic {
		return nil, fmt.Errorf("invalid reading mode")
	}
	var rows []ReadingSearchHealth
	err := ReadDB().SelectContext(ctx, &rows, `SELECT source_id,checked_at,error_code,failures,retry_after FROM reading_search_health WHERE kind=?`, kind)
	out := make(map[string]ReadingSearchHealth, len(rows))
	for _, row := range rows {
		if !readingBackoff(row.ErrorCode) {
			row.RetryAfter = 0
			row.Failures = 0
		}
		out[row.SourceID] = row
	}
	return out, err
}

func readingBackoff(code string) bool {
	switch code {
	case string(apperror.Timeout), string(apperror.RateLimited), string(apperror.Unavailable), "SOURCE_GONE":
		return true
	}
	return false
}

func RecordReadingSearchHealth(ctx context.Context, kind model.SourceKind, sourceID, code string) error {
	return RecordReadingAttempt(ctx, kind, sourceID, code, time.Now().UnixNano(), 0)
}

func RecordReadingAttempt(ctx context.Context, kind model.SourceKind, sourceID, code string, started int64, wait int) error {
	if (kind != model.SourceKindNovel && kind != model.SourceKindComic) || sourceID == "" {
		return fmt.Errorf("invalid reading search observation")
	}
	if code == string(apperror.Cancelled) || code == string(apperror.Storage) || code == string(apperror.Internal) || code == string(apperror.Conflict) {
		return nil
	}
	now := time.Now().Unix()
	failed := 0
	until := int64(0)
	if readingBackoff(code) {
		failed = 1
		until = now + int64(min(86400, max(60, wait)))
	}
	_, err := instance.ExecContext(ctx, `INSERT INTO reading_search_health(kind,source_id,checked_at,error_code,failures,retry_after,attempt_ns)
 VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(kind,source_id) DO UPDATE SET checked_at=excluded.checked_at,error_code=excluded.error_code,attempt_ns=excluded.attempt_ns,
 failures=CASE WHEN excluded.failures=0 THEN 0 ELSE MIN(reading_search_health.failures+1,100) END,
 retry_after=CASE WHEN excluded.failures=0 THEN 0 ELSE MAX(excluded.retry_after,excluded.checked_at+
 CASE WHEN reading_search_health.failures=0 THEN 60 WHEN reading_search_health.failures=1 THEN 300
 WHEN reading_search_health.failures=2 THEN 1800 ELSE 7200 END) END
 WHERE excluded.attempt_ns>=reading_search_health.attempt_ns`, kind, sourceID, now, code, failed, until, started)
	return err
}

func PauseMissingReadingSource(ctx context.Context, sourceKey, document, sourceID string) error {
	_, err := instance.ExecContext(ctx, `UPDATE sources SET enabled=0,auto_disabled_at=0 WHERE source_key=? AND kind='novel' AND strategy_config=? AND EXISTS (SELECT 1 FROM reading_search_health WHERE kind='novel' AND source_id=? AND error_code='SOURCE_GONE')`, sourceKey, document, sourceID)
	return err
}

type ReadingRuleUpdate struct{ SourceKey, Previous, Document string }

func ApplyReadingRuleUpdates(ctx context.Context, updates []ReadingRuleUpdate, settings map[string]string) error {
	tx, err := instance.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, row := range updates {
		if _, err := tx.ExecContext(ctx, `UPDATE sources SET strategy_config=? WHERE source_key=? AND kind='novel' AND strategy_config=?`, row.Document, row.SourceKey, row.Previous); err != nil {
			return err
		}
	}
	for key, value := range settings {
		if _, err := tx.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value); err != nil {
			return err
		}
	}
	return tx.Commit()
}
