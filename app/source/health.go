package source

import (
	"cczjVideo/app/applog"
	"cczjVideo/app/db"
	"context"
	"time"
)

// 只有连续的目录端点失效证据才触发自动停用，普通连败只用于诊断。
const SourceDeadStreak = 3

const sourceRecoverCooldown = 24 * time.Hour

// The app owns this task independently of optional collection schedules.
func (s *Service) MonitorRecovery(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for ctx.Err() == nil {
		s.RecoverDue()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) HealthChanged(keys []string) {
	for _, key := range keys {
		s.sourceChanged(key)
	}
	if len(keys) > 0 && s.publish != nil {
		s.publish("source:health-changed", map[string]any{"count": len(keys)})
	}
}

func (s *Service) RecoverDue() {
	keys, err := db.RecoverAutoDisabledSources(time.Now().Add(-sourceRecoverCooldown))
	if err != nil {
		applog.Warn("[Source] 恢复到期自动停用源失败: %v", err)
		return
	}
	for _, key := range keys {
		applog.Info("[Source] 采集源 %s 自动停用已满 %v，重新放回采集池", key, sourceRecoverCooldown)
	}
	s.HealthChanged(keys)
}

// 采集包含本地入库和多页处理，运行失败不能证明目录端点已下线。
func RecordSourceHealthSample(sourceKey, kind string, ok bool, latencyMS int64, saved int, errText string) {
	if err := db.RecordSourceHealth(sourceKey, kind, ok, latencyMS, saved, errText, time.Now()); err != nil {
		applog.Warn("[Source] 记录源健康度失败: %v", err)
	}
}
