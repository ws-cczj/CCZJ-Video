package service

import (
	"cczjVideo/app/apperror"
	"cczjVideo/app/db"
	"cczjVideo/app/model"
	"database/sql"
	"errors"
)

// ======================== 全局类型管理 ========================

// GlobalTypeItem 全局类型项
type GlobalTypeItem struct {
	Id             int    `json:"id"`
	TypeName       string `json:"type_name"`
	CollectEnabled int    `json:"collect_enabled"`
	Sort           int    `json:"sort"`
	CreatedAt      string `json:"created_at"`
}

// GetGlobalTypes 获取所有全局类型
func (a *App) GetGlobalTypes() ([]*db.GlobalTypeRow, error) {
	return db.VisibleGlobalTypes()
}

// SetGlobalTypeCollectEnabledReq 设置全局类型采集开关请求
type SetGlobalTypeCollectEnabledReq struct {
	TypeName string `json:"type_name"`
	Enabled  bool   `json:"enabled"`
}

// SetGlobalTypeCollectEnabled 设置全局类型的采集开关
func (a *App) SetGlobalTypeCollectEnabled(req SetGlobalTypeCollectEnabledReq) (bool, error) {
	if req.TypeName == "" {
		return false, apperror.New(apperror.Validation, "type_name is empty")
	}
	if err := db.SetVisibleTypeCollectEnabled(req.TypeName, req.Enabled); err != nil {
		return false, err
	}
	return true, nil
}

// SyncGlobalTypes 从所有源同步类型到全局类型表
func (a *App) SyncGlobalTypes() (int, error) {
	return db.SyncGlobalTypesFromSources()
}

type VideoPrivacyRequest struct {
	Action   string `json:"action"`
	Password string `json:"password"`
	TypeName string `json:"type_name"`
	Hidden   bool   `json:"hidden"`
}

func (a *App) GetVideoPrivacy() db.VideoPrivacyState {
	return db.VideoPrivacy()
}

func (a *App) UpdateVideoPrivacy(req VideoPrivacyRequest) (db.VideoPrivacyState, error) {
	state, err := db.UpdateVideoPrivacy(req.Action, req.Password, req.TypeName, req.Hidden)
	if err == nil && state.Failure == "" && a.details != nil {
		a.details.InvalidateAll()
	}
	return state, err
}

type CachedVideoAccess struct {
	Source   string `json:"source"`
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"`
	Class    string `json:"class_name"`
	Tags     string `json:"tags"`
}

// Browser detail snapshots may outlive both the session and the source policy.
func (a *App) CanReadCachedVideo(req CachedVideoAccess) (bool, error) {
	if db.RestrictedVideo(&model.Video{TypeName: req.Category, VodName: req.Name, VodClass: req.Class, VodTag: req.Tags}) {
		return false, nil
	}
	_, err := db.GetCatalogItem(req.Source, req.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}
