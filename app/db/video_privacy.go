package db

import (
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"

	"sync"
	"sync/atomic"
	"time"

	"cczjVideo/app/apperror"
)

// The unlocked flag belongs to the running application, never a backup or setting.
var privacy struct {
	sync.Mutex
	unlocked atomic.Bool
	attempts int
	retryAt  time.Time
}

type VideoPrivacyState struct {
	Unlocked bool
	Failure  string
}

func VideoPrivacy() VideoPrivacyState {
	return VideoPrivacyState{Unlocked: privacy.unlocked.Load()}
}

func clearVideoSession() {
	privacy.Lock()
	defer privacy.Unlock()
	privacy.unlocked.Store(false)
	privacy.attempts = 0
	privacy.retryAt = time.Time{}
}

func UpdateVideoPrivacy(action, password, name string, hidden bool) (VideoPrivacyState, error) {
	privacy.Lock()
	defer privacy.Unlock()
	var state VideoPrivacyState
	if action == "lock" {
		privacy.unlocked.Store(false)
		return VideoPrivacy(), nil
	}
	state = VideoPrivacy()
	if action == "hide" && state.Unlocked && normalizeTypeName(name) != "" {
		q := "DELETE FROM hidden_video_types WHERE type_key=?"
		if hidden {
			q = "INSERT OR IGNORE INTO hidden_video_types(type_key) VALUES(?)"
		}
		_, err := instance.Exec(q, normalizeTypeName(name))
		return state, err
	}
	if action != "unlock" {
		return state, apperror.New(apperror.Validation, "隐藏模式状态已变化")
	}
	if time.Now().Before(privacy.retryAt) {
		state.Failure = "cooldown"
		return state, nil
	}
	salt, err := hex.DecodeString("c79d2e23c9fbc97a35e764b786d320c1")
	if err != nil {
		return state, err
	}
	stored, err := hex.DecodeString("b9c1537faf088a88d8e4bc406fa65a238769122068942f973d95f006d30068dd")
	if err != nil {
		return state, err
	}
	if len(password) > 512 {
		state.Failure = "incorrect"
		return state, nil
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, 600000, 32)
	if err != nil {
		return state, err
	}
	if subtle.ConstantTimeCompare(key, stored) != 1 {
		state.Failure = "incorrect"
		privacy.attempts++
		if privacy.attempts >= 5 {
			privacy.retryAt = time.Now().Add(30 * time.Second)
			privacy.attempts = 0
			state.Failure = "cooldown"
		}
		return state, nil
	}
	privacy.attempts = 0
	privacy.unlocked.Store(true)
	return VideoPrivacy(), nil
}
