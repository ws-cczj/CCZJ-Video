package db

import (
	"cczjVideo/app/danmaku"
	"cczjVideo/app/netpolicy"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
)

// 顺序迁移取代过去"generation 不符就归档删库"的做法：用户本地库原地演进，
// 升级不再清空收藏、历史和已采集的视频。
//
// schema 版本存在 SQLite 自带的 PRAGMA user_version 里。每条迁移在自己的事务
// 里执行并在同一事务落章，因此失败会整体回滚、下次启动重放同一条，不会留下
// 半迁移的库继续跑。
type migration struct {
	version int
	note    string
	apply   func(tx *sqlx.Tx) error
}

// migrations 必须按 version 升序手工排列（见 TestMigrationsAreOrdered）：
// 迁移一旦发布就不要再改动它的语句，需要新的修正时往后追加一条。
var migrations = []migration{
	{version: 1, note: "采集游标表：per-source 增量水位线", apply: migrateCollectCursor},
	{version: 2, note: "global_video 归一化列 name_norm：按 Go 侧唯一实现回填", apply: migrateGlobalVideoNameNorm},
	{version: 3, note: "合并归一化后重复的 global_video，并改指收藏/历史/目录", apply: migrateDedupeGlobalVideo},
	{version: 4, note: "作废旧索引，交给 createDatabaseIndexes 按 EXPLAIN 结果重建", apply: migrateRebuildIndexes},
	{version: 5, note: "global_video 补 douban_last_attempt_at：豆瓣队列改为轮转", apply: migrateDoubanAttemptClock},
	{version: 6, note: "源健康度样本表：采集与巡检结果从此有历史", apply: migrateSourceHealth},
	{version: 7, note: "地区写法归一：中国大陆/内地→大陆、中国香港→香港、美国网络→美国", apply: migrateNormalizeAreaValues},
	{version: 8, note: "标题归一化去掉画质尾巴，重算 name_norm 并合并因此撞车的身份", apply: migrateRetitleGlobalVideo},
	{version: 9, note: "同一个豆瓣条目被拆成两条身份时按 douban_id 合并（跨类型）", apply: migrateMergeSameDoubanIdentity},
	{version: 10, note: "sources 补 auto_disabled_at：区分自动停用与手动关闭，到期后允许重试", apply: migrateSourceAutoDisable},
	{version: 11, note: "sources 补 kind，并建 library_items / library_chapters：小说与漫画源同表分模式", apply: migrateLibraryDomain},
	{version: 12, note: "下载任务 SQLite 检查点与旧 JSON 导入标记", apply: migrateDownloadTasks},
	{version: 13, note: "阅读书架、进度与偏好的逐身份持久化", apply: migrateReadingState},
	{version: 14, note: "书库分页的模式/编号与标题索引", apply: migrateLibraryPaging},
	{version: 15, note: "视频弹幕单集绑定与分段缓存", apply: migrateDanmaku},
	{version: 16, note: "应用网络请求频率冷却记录，重启后继续生效", apply: migrateNetworkRequestLimits},
	{version: 17, note: "逐视频逐弹幕源的匹配失败冷却", apply: migrateDanmakuMatchFailures},
	{version: 18, note: "小说与漫画分别保留源检测、作品覆盖与章节证据", apply: migrateReadingRouting},
	{version: 19, note: "阅读搜索实测反馈与源质量抽检分开保存", apply: migrateReadingSearchHealth},
	{version: 20, note: "目录彻底删除的退役坐标：保留用户记录并继续隐藏", apply: migrateCatalogRetirements},
	{version: 21, note: "福利与简繁伦理分类默认禁用，不删除已有内容", apply: migrateDefaultTypePolicy},
	{version: 22, note: "保存每集总时长以恢复真实观看进度", apply: func(tx *sqlx.Tx) error {
		return addColumnIfMissing(tx, "watch_history", "duration", "REAL NOT NULL DEFAULT 0")
	}},
	{version: 23, note: "预建福利与简繁伦理片默认禁用条目，保留已保存的分类开关", apply: seedDefaultBlockedTypes},
	{version: 24, note: "小说逐章读取与来源检测观测历史，当前状态沿用阅读证据表", apply: migrateNovelChapterObservations},
	{version: 25, note: "小说逐作品来源缓存、静默复核冷却与实际失败即时失效", apply: migrateNovelSourceCache},
	{version: 26, note: "保存来源分类父级并供短剧分类与本地目录共同查询", apply: func(tx *sqlx.Tx) error {
		exists, err := tableExists(tx, "source_types")
		if err != nil || !exists {
			return err
		}
		if err := addColumnIfMissing(tx, "source_types", "parent_type_id", "TEXT NOT NULL DEFAULT ''"); err != nil {
			return err
		}
		if err := addColumnIfMissing(tx, "source_types", "manual_short_drama", "INTEGER NOT NULL DEFAULT 0"); err != nil {
			return err
		}
		_, err = tx.Exec(`CREATE INDEX IF NOT EXISTS idx_source_types_parent ON source_types(source_key,parent_type_id)`)
		return err
	}},
	{version: 27, note: "同一作品各集共享弹幕搜索冷却与连续失败次数", apply: migrateDanmakuSearchFailures},
	{version: 28, note: "保存巡检结果和重试期限，分离豆瓣评分与搜索等待", apply: func(tx *sqlx.Tx) error {
		if err := addColumnIfMissing(tx, "reading_search_health", "attempt_ns", "INTEGER NOT NULL DEFAULT 0"); err != nil {
			return err
		}
		for _, col := range []struct{ name, def string }{
			{"failure_kind", "TEXT NOT NULL DEFAULT ''"}, {"http_status", "INTEGER NOT NULL DEFAULT 0"}, {"retry_at", "INTEGER NOT NULL DEFAULT 0"}, {"sample_kb", "INTEGER NOT NULL DEFAULT 0"},
		} {
			if err := addColumnIfMissing(tx, "source_health", col.name, col.def); err != nil {
				return err
			}
		}
		exists, err := tableExists(tx, "global_video")
		if err != nil || !exists {
			return err
		}
		// Older catalogs can predate the subject and search cooldown columns.
		for _, col := range []struct{ name, def string }{
			{"douban_id", "TEXT DEFAULT ''"},
			{"douban_search_failures", "INTEGER DEFAULT 0"},
			{"douban_cooldown_until", "DATETIME DEFAULT NULL"},
			{"douban_rating_until", "DATETIME DEFAULT NULL"},
		} {
			if err := addColumnIfMissing(tx, "global_video", col.name, col.def); err != nil {
				return err
			}
		}
		_, err = tx.Exec(`UPDATE global_video SET douban_rating_until=douban_cooldown_until,douban_cooldown_until=NULL WHERE douban_cooldown_until IS NOT NULL AND COALESCE(douban_id,'')<>'' AND COALESCE(douban_search_failures,0)=0`)
		return err
	}},
	{version: 29, note: "补齐未登记的敏感分类", apply: func(tx *sqlx.Tx) error {
		exists, err := tableExists(tx, "global_types")
		if err != nil || !exists {
			return err
		}
		var names []string
		query := "SELECT type_name FROM global_types"
		for _, table := range []string{"source_types", "source_videos"} {
			var ok bool
			// Early catalogs may contain only the source and video identities.
			err := tx.Get(&ok, "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name='type_name')", table)
			if err != nil {
				return err
			}
			if ok {
				query += " UNION SELECT DISTINCT type_name FROM " + table + " WHERE type_name IS NOT NULL AND type_name<>''"
			}
		}
		if err := tx.Select(&names, query); err != nil {
			return err
		}
		for _, name := range names {
			if !lockedCategory(name) {
				continue
			}
			if _, err := tx.Exec("INSERT OR IGNORE INTO global_types(type_name,collect_enabled) VALUES (?,0)", name); err != nil {
				return err
			}
		}
		return nil
	}},
	{version: 30, note: "本机视频隐藏模式与分类可见性", apply: func(tx *sqlx.Tx) error {
		if _, err := tx.Exec(`CREATE TABLE IF NOT EXISTS hidden_video_types (type_key TEXT PRIMARY KEY NOT NULL);`); err != nil {
			return err
		}
		return nil
	}},
}

func migrateDefaultTypePolicy(tx *sqlx.Tx) error {
	exists, err := tableExists(tx, "global_types")
	if err != nil || !exists {
		return err
	}
	for _, key := range defaultBlockedTypeKeys {
		if _, err := tx.Exec(`UPDATE global_types SET collect_enabled=0 WHERE cczj_type_key(type_name)=?`, key); err != nil {
			return err
		}
	}
	return nil
}

// migrateDoubanAttemptClock 给豆瓣补全队列加一个「最近一次尝试」时钟。
//
// 两条队列原先按 id / updated_at 取前 N 条：只要队头那几条持续失败（片名在豆瓣
// 根本查不到），每一轮选中的都是同一批行，后面的记录永远排不进来。空跑还什么都不
// 写，于是这个队头会一直卡住。有了逐行的尝试时间，队列才能按「谁等得最久谁先来」轮转。
//
// 顺手作废给它建过的轮转索引：EXPLAIN 显示两条队列都不选 (douban_last_attempt_at, id)
// ——筛选那半边一个走 NOT EXISTS 子查询、一个走 MULTI-INDEX OR——临时排序照旧，
// 白留一次写入。v5 尚未发布，但跑过 dev 的库可能已经建过它。
func migrateDoubanAttemptClock(tx *sqlx.Tx) error {
	exists, err := tableExists(tx, "global_video")
	if err != nil || !exists {
		return err
	}
	if _, err := tx.Exec("DROP INDEX IF EXISTS " + quoteIdentifier("idx_gv_douban_attempt")); err != nil {
		return fmt.Errorf("drop obsolete douban rotation index: %w", err)
	}
	return addColumnIfMissing(tx, "global_video", doubanAttemptColumn, "DATETIME DEFAULT NULL")
}

// migrateRebuildIndexes 只删索引，随后的 createDatabaseIndexes 负责重建。两条都有实测依据：
// idx_fav_global 与 favorites 的 UNIQUE(global_id, source_key, vod_id) 自动索引左前缀
// 完全重复，白付一次写入；idx_gv_douban_id 建成了局部索引 (WHERE douban_id != ”)，
// 而按豆瓣 ID 查是 `douban_id = ?`，SQLite 证明不了占位符非空，于是全程扫表。
func migrateRebuildIndexes(tx *sqlx.Tx) error {
	for _, name := range []string{"idx_fav_global", "idx_gv_douban_id"} {
		if _, err := tx.Exec("DROP INDEX IF EXISTS " + quoteIdentifier(name)); err != nil {
			return fmt.Errorf("drop index %s: %w", name, err)
		}
	}
	return nil
}

// schemaVersion 读取当前库已应用的迁移版本。
func schemaVersion(database *sqlx.DB) (int, error) {
	var version int
	if err := database.Get(&version, "PRAGMA user_version"); err != nil {
		return 0, fmt.Errorf("read schema version: %w", err)
	}
	return version, nil
}

// SchemaVersion 暴露给诊断页：真机上看到它等于最新迁移号，才能确认升级
// 走的是迁移而不是过去的删库重建。
func SchemaVersion() (int, error) {
	return schemaVersion(instance)
}

// LatestSchemaVersion 是 migrations 列表里的最高版本。
func LatestSchemaVersion() int {
	latest := 0
	for _, m := range migrations {
		if m.version > latest {
			latest = m.version
		}
	}
	return latest
}

// schemaAheadOfBuild 记下「库结构比这个构建能认的最高版本还新」这件事。走到这一步只有
// 两条路：拿旧 exe 开新库，或者「退回上一版」把老程序换回原位——两条落下的是同一个状态。
var schemaAheadOfBuild struct {
	dbVersion    int
	buildVersion int
}

// applySchemaAhead 在库比构建新时换成忽略未知列的那份连接，并记下两个版本号。
//
// 为什么非得换：库里多出来的那一列会让旧结构体的 SELECT * 当场报错（sqlx 默认严格映射），
// 界面看到的就是「加载源站列表失败」加一整页空数据——库好好的，看着却像数据没了。
// 2026-10-06 用官方 v2.1.0 开 v10 库实测过，见 reports/history/architecture.md 第 10 条。
//
// 只认这一种情形，平时仍由严格映射兜住写错的 db tag。
func applySchemaAhead(database *sqlx.DB, current int) (*sqlx.DB, bool) {
	latest := LatestSchemaVersion()
	if current <= latest {
		return database, false
	}
	schemaAheadOfBuild.dbVersion = current
	schemaAheadOfBuild.buildVersion = latest
	return database.Unsafe(), true
}

// DataNewerThanBuild 报告这份库是不是被更新的版本写过的，以及两边的版本号。
func DataNewerThanBuild() (dbVersion int, buildVersion int, newer bool) {
	if schemaAheadOfBuild.dbVersion == 0 {
		return 0, LatestSchemaVersion(), false
	}
	return schemaAheadOfBuild.dbVersion, schemaAheadOfBuild.buildVersion, true
}

// migrateToLatest 补齐落后的版本，返回实际执行的迁移。
func migrateToLatest(database *sqlx.DB) ([]migration, error) {
	current, err := schemaVersion(database)
	if err != nil {
		return nil, err
	}
	applied := make([]migration, 0, len(migrations))
	for _, m := range migrations {
		if m.version <= current {
			continue
		}
		tx, err := database.Beginx()
		if err != nil {
			return applied, fmt.Errorf("begin migration %d: %w", m.version, err)
		}
		if err := m.apply(tx); err != nil {
			_ = tx.Rollback()
			return applied, fmt.Errorf("migration %d (%s) failed: %w", m.version, m.note, err)
		}
		if _, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", m.version)); err != nil {
			_ = tx.Rollback()
			return applied, fmt.Errorf("record schema version %d: %w", m.version, err)
		}
		if err := tx.Commit(); err != nil {
			_ = tx.Rollback()
			return applied, fmt.Errorf("commit migration %d: %w", m.version, err)
		}
		applied = append(applied, m)
		logInfo(fmt.Sprintf("已应用迁移 v%d: %s", m.version, m.note))
	}
	return applied, nil
}

// backupBeforeMigrations creates a recoverable snapshot before schema migration.
// A failed backup stops migration; retries must not collide with prior snapshots.
func backupBeforeMigrations(database *sqlx.DB, dir string, pending int) (string, error) {
	if pending == 0 {
		return "", nil
	}
	backupDir := filepath.Join(dir, "schema-backups")
	if err := os.MkdirAll(backupDir, 0755); err != nil {
		return "", fmt.Errorf("create schema backup dir: %w", err)
	}
	pattern := fmt.Sprintf("cczj_video_pre_migration_%s-*.db", time.Now().Format("20060102_150405.000000000"))
	reserved, err := os.CreateTemp(backupDir, pattern)
	if err != nil {
		return "", fmt.Errorf("reserve schema backup: %w", err)
	}
	destination := reserved.Name()
	if err := reserved.Close(); err != nil {
		_ = os.Remove(destination)
		return "", err
	}
	if err := vacuumInto(database, destination); err != nil {
		_ = os.Remove(destination)
		return "", fmt.Errorf("backup database before migration: %w", err)
	}
	pruneSchemaBackups(backupDir)
	return destination, nil
}

// keepSchemaBackups 是滚动保留的备份份数。更早的备份属于本次启动自动产生的
// 中间产物，删掉它们才不会把用户目录越堆越大。
const keepSchemaBackups = 5

func pruneSchemaBackups(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	backups := make([]os.DirEntry, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() && strings.HasPrefix(e.Name(), "cczj_video_pre_migration_") && strings.HasSuffix(e.Name(), ".db") {
			backups = append(backups, e)
		}
	}
	if len(backups) <= keepSchemaBackups {
		return
	}
	sort.Slice(backups, func(i, j int) bool { return backups[i].Name() > backups[j].Name() })
	for _, e := range backups[keepSchemaBackups:] {
		if err := os.Remove(filepath.Join(dir, e.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
			logWarn(fmt.Sprintf("清理旧的结构备份失败(%s): %v", e.Name(), err))
		}
	}
}

// addColumnIfMissing 给已存在的表补列。旧做法是靠删库让新列"出现"，现在按
// 声明补齐，缺什么补什么，历史行保留。
func addColumnIfMissing(tx *sqlx.Tx, table, column, definition string) error {
	exists, err := tableExists(tx, table)
	if err != nil || !exists {
		return err
	}
	rows, err := tx.Query("PRAGMA table_info(" + quoteIdentifier(table) + ")")
	if err != nil {
		return fmt.Errorf("inspect table %s: %w", table, err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			cid     int
			name    string
			ctype   string
			notNull int
			dflt    any
			pk      int
		)
		if err := rows.Scan(&cid, &name, &ctype, &notNull, &dflt, &pk); err != nil {
			return fmt.Errorf("read column of %s: %w", table, err)
		}
		if name == column {
			return nil
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read columns of %s: %w", table, err)
	}
	stmt := fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", quoteIdentifier(table), quoteIdentifier(column), definition)
	if _, err := tx.Exec(stmt); err != nil {
		return fmt.Errorf("add column %s.%s: %w", table, column, err)
	}
	logInfo(fmt.Sprintf("补列 %s.%s", table, column))
	return nil
}

func tableExists(tx *sqlx.Tx, table string) (bool, error) {
	var count int
	err := tx.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?", table).Scan(&count)
	if err != nil {
		return false, fmt.Errorf("check table %s: %w", table, err)
	}
	return count > 0, nil
}

// quoteIdentifier 只用于代码里写死的表名/列名，不接受用户输入。
func quoteIdentifier(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func migrateDanmaku(tx *sqlx.Tx) error {
	for _, query := range danmaku.Schema {
		if _, err := tx.Exec(query); err != nil {
			return err
		}
	}
	return nil
}

func migrateNetworkRequestLimits(tx *sqlx.Tx) error {
	for _, query := range netpolicy.Schema {
		if _, err := tx.Exec(query); err != nil {
			return err
		}
	}
	return nil
}

func migrateDanmakuMatchFailures(tx *sqlx.Tx) error {
	for _, query := range danmaku.EpisodeMatchSchema {
		if _, err := tx.Exec(query); err != nil {
			return err
		}
	}
	return nil
}

func migrateDanmakuSearchFailures(tx *sqlx.Tx) error {
	for _, query := range danmaku.SearchMatchSchema {
		if _, err := tx.Exec(query); err != nil {
			return err
		}
	}
	return nil
}
