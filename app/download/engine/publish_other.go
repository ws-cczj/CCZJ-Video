//go:build !windows && !linux

package engine

import "os"

func publishNewDownload(partial, final string) error {
	if err := os.Link(partial, final); err != nil {
		return err
	}
	return os.Remove(partial)
}
